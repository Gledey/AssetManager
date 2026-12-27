import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { posix } from "node:path";
import ts from "typescript";
import { modules, registrySource, resolveModules, styleSources } from "../scripts/modules.mjs";
import { batchClues } from "../src/extensions/booth-picker/api.ts";
import { matchProducts } from "../src/extensions/booth-picker/worker.ts";

const sourceRoot = new URL("../src/", import.meta.url);
const read = path => readFileSync(new URL(path, sourceRoot), "utf8");

test("every valid module closure registers only its own frontend and style entries", () => {
  const ids = Object.keys(modules);
  for (let mask = 0; mask < 2 ** ids.length; mask++) {
    const selected = ids.filter((_, i) => mask & (1 << i));
    const input = selected.join(",");
    if (selected.includes("name-search") && !selected.some(id => ["booth-adopt", "booth-batch"].includes(id))) {
      assert.throws(() => resolveModules(input));
      continue;
    }
    const enabled = resolveModules(input);
    const source = registrySource(enabled);
    const css = styleSources(enabled);
    assert.doesNotMatch(css, /\*|@source "\.\/"/);
    assert.doesNotMatch(source, /import\s*\(/);
    for (const id of ids) {
      const frontend = enabled.includes(id) && id !== "archive-clues";
      assert.equal(source.includes("/extensions/" + id + "/index.ts"), frontend, input);
      assert.equal(css.includes("/extensions/" + id + '"'), frontend, input);
    }
  }
});

test("static imports follow the DAG and each command has a single API owner", () => {
  const owners = new Map();
  const files = readdirSync(sourceRoot, { recursive: true }).map(s => s.replaceAll("\\", "/"));
  for (const path of files.filter(p => /\.tsx?$/.test(p) && !p.endsWith(".d.ts"))) {
    const ast = ts.createSourceFile(path, read(path), ts.ScriptTarget.Latest, true);
    const owner = path.startsWith("extensions/") ? path.split("/")[1] : "core";
    const dependencies = modules[owner]?.requires ?? [];
    function visit(node) {
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
        const specifier = node.moduleSpecifier.text;
        if (specifier.startsWith(".")) {
          const target = posix.join(posix.dirname(path), specifier);
          if (target.startsWith("extensions/") && target !== "extensions/product") {
            const id = target.split("/")[1];
            assert.ok(id === owner || dependencies.includes(id), path + " -> " + target);
          }
          if (path.startsWith("ui/")) assert.ok(target.startsWith("ui/"), path);
        }
      }
      if (ts.isCallExpression(node) && node.expression.getText(ast) === "invoke") {
        assert.ok(path.endsWith("/api.ts"), path);
        const cmd = node.arguments[0].text;
        assert.ok(cmd && !owners.has(cmd), cmd);
        owners.set(cmd, owner);
      }
      ts.forEachChild(node, visit);
    }
    visit(ast);
  }
  assert.equal(owners.size, 34);
  assert.equal([...owners.values()].filter(id => id === "core").length, 22);
  const handler = read("../src-tauri/src/main.rs").split("generate_handler![")[1].split("])")[0];
  for (const [, feature, name] of handler.matchAll(/#\[cfg\(feature = "([\w-]+)"\)\]\s*extensions::\w+::(\w+)/g)) {
    assert.equal(owners.get(name), feature, name);
  }
  assert.doesNotMatch(read("styles.css"), /\.batch-import|\.scan-depth/);
  assert.match(read("extensions/booth-batch/batch.css"), /\.batch-import/);
});

test("batch requests preserve absolute/relative paths, cancel by ID and discard late results", async t => {
  const calls = [];
  let finish;
  globalThis.window = { __TAURI_INTERNALS__: { invoke(cmd, args) {
    calls.push({ cmd, args });
    if (cmd === "batch_clues") return new Promise(resolve => { finish = resolve; });
  } } };
  t.after(() => { delete globalThis.window; });
  const root = "\\\\?\\D:\\库";
  const first = new AbortController();
  const pending = batchClues(["分类/资源"], first.signal, root);
  assert.equal(calls[0].args.root, root);
  assert.deepEqual(calls[0].args.paths, ["分类/资源"]);
  assert.ok(calls[0].args.requestId);
  first.abort();
  assert.deepEqual(calls[1], { cmd: "plugin:event|emit", args: {
    event: "cancel-batch-clues", payload: calls[0].args.requestId,
  } });
  finish([]);
  await assert.rejects(pending, { name: "AbortError" });
  const second = new AbortController();
  const external = batchClues(["D:\\外部\\素材.zip"], second.signal);
  assert.equal(calls[2].args.root, undefined);
  assert.deepEqual(calls[2].args.paths, ["D:\\外部\\素材.zip"]);
  assert.notEqual(calls[0].args.requestId, calls[2].args.requestId);
  finish([]);
  await external;
  second.abort();
  assert.equal(calls.length, 3);
});

test("adoption without catalog sends empty detail options on start and resume", async t => {
  const hook = registerHooks({
    resolve(id, context, next) {
      if (id === "virtual:modules") return { shortCircuit: true, url: "data:text/javascript,export const catalog = undefined" };
      return next(id, context);
    },
  });
  t.after(() => { hook.deregister(); delete globalThis.window; });
  globalThis.window = { __TAURI_INTERNALS__: {
    transformCallback: () => 1,
    invoke: (cmd, args) => ({ cmd, ...args }),
  } };
  const api = await import("../src/extensions/booth-adopt/api.ts");
  const rows = [{ path: "1234567 coat", id: "1234567" }];
  for (const resume of [undefined, "123"]) {
    const { progress, ...call } = await api.adoptProducts("root", rows, () => {}, { resume });
    assert.deepEqual(call, { cmd: "adopt_products", root: "root", rows: resume ? [] : rows,
      resume, source: "", details: {}, demand: false });
  }
  assert.deepEqual(await api.stopAdoption(), { cmd: "stop_adoption" });
  assert.deepEqual(await api.undoTask("root", "123"), { cmd: "undo_task", root: "root", id: "123" });
});

test("worker lifetime ends on success, failure and cancellation", async t => {
  let worker, stopped = 0;
  globalThis.Worker = class {
    constructor() { worker = this; }
    postMessage() {}
    terminate() { stopped++; }
  };
  t.after(() => { delete globalThis.Worker; });
  const controller = new AbortController();
  const run = () => matchProducts({ products: [], learned: [], groups: [] }, controller.signal);
  const first = run();
  worker.onmessage({ data: [] });
  assert.deepEqual(await first, []);
  const failed = run();
  worker.onerror();
  await assert.rejects(failed);
  const last = run();
  controller.abort();
  await assert.rejects(last, { name: "AbortError" });
  assert.equal(stopped, 3);
});
