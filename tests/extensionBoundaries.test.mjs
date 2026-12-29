import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { posix } from "node:path";
import ts from "typescript";
import { buildPlan, modules, registrySource, resolveModules, rustModules, styleSources } from "../scripts/modules.mjs";
import { batchClues } from "../src/extensions/booth-picker/api.ts";
import { assemble, cardTitle, suggestCategory, defineExtension, importMethods, matches, menuGroups, resolveDefaultMethod, routeDrop } from "../src/core/extension.ts";
import { matchProducts } from "../src/extensions/booth-picker/worker.ts";

const sourceRoot = new URL("../src/", import.meta.url);
const read = path => readFileSync(new URL(path, sourceRoot), "utf8");

test("every valid module closure registers only its own frontend and style entries", () => {
  const ids = Object.keys(modules);
  assert.equal(2 ** ids.length, 2048);
  for (let mask = 0; mask < 2 ** ids.length; mask++) {
    const selected = ids.filter((_, i) => mask & (1 << i));
    const input = selected.join(",");
    if (selected.includes("name-search") && !selected.some(id => ["booth-adopt", "booth-batch"].includes(id))) {
      assert.throws(() => resolveModules(input));
      continue;
    }
    const enabled = resolveModules(input);
    const plan = buildPlan(input);
    const rust = rustModules(enabled);
    assert.deepEqual(plan.cargoFeatures, rust);
    assert.deepEqual(plan.cargoArgs, rust.length ? ["--no-default-features", "--features", rust.join(",")] : ["--no-default-features"]);
    const source = registrySource(enabled);
    const css = styleSources(enabled);
    assert.doesNotMatch(css, /\*|@source "\.\/"/);
    assert.doesNotMatch(source, /import\s*\(/);
    for (const id of ids) {
      const frontend = enabled.includes(id) && id !== "archive-clues";
      assert.equal(source.includes("/extensions/" + id + "/index.ts"), frontend, input);
      const service = modules[id].service;
      if (service) {
        assert.equal(source.includes("/extensions/" + id + "/service.ts"), frontend);
        assert.equal(source.includes("export const " + service + " = undefined"), !frontend);
      }
      assert.equal(css.includes("/extensions/" + id + '"'), frontend, input);
    }
  }
});

test("static imports follow the DAG and each command has a single API owner", () => {
  const owners = new Map();
  const coreImports = [];
  const files = readdirSync(sourceRoot, { recursive: true }).map(s => s.replaceAll("\\", "/"));
  for (const path of files.filter(p => /\.tsx?$/.test(p) && !p.endsWith(".d.ts"))) {
    const ast = ts.createSourceFile(path, read(path), ts.ScriptTarget.Latest, true);
    const owner = path.startsWith("extensions/") ? path.split("/")[1] : "core";
    const dependencies = modules[owner]?.requires ?? [];
    const isolated = path.startsWith("core/") || path.startsWith("ui/");
    const bindings = new Set(["cleanTitle", "cleanCardTitle", "autoCategoryEnabled", "picker", "catalog", "batchImport", "batchMatcher", "adoptMatcher", "adopt", "search", "catalogService", "searchService"]);
    if (isolated) {
      for (const id of Object.keys(modules)) assert.ok(!ast.text.includes(id), path + " -> " + id);
    }
    function visit(node) {
      if (isolated && ts.isIdentifier(node)) assert.ok(!bindings.has(node.text), path + " -> " + node.text);
      if (ts.isStringLiteralLike(node) && node.text === "virtual:modules") {
        const decl = node.parent;
        assert.ok(ts.isImportDeclaration(decl), path);
        const imports = decl.importClause?.namedBindings;
        assert.ok(imports && ts.isNamedImports(imports) && !decl.importClause.name, path);
        const names = imports.elements.map(n => (n.propertyName ?? n.name).text);
        if (owner === "core") {
          coreImports.push(path);
          assert.equal(path, "core/registry.ts");
          assert.deepEqual(names, ["extensions"]);
        } else {
          const allowed = {
            adoptMatcher: ["batch-import"],
            batchMatcher: ["batch-import"],
            catalogService: ["booth-picker", "booth-batch", "booth-adopt"],
            searchService: ["booth-batch", "booth-adopt"],
            hasExtension: ["booth-catalog"],
          };
          for (const name of names) assert.ok(allowed[name]?.includes(owner), path + " -> " + name);
        }
      }
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
        const specifier = node.moduleSpecifier.text;
        if (specifier.startsWith(".")) {
          const target = posix.join(posix.dirname(path), specifier);
          // The registry loads extensions. A reverse edge can break secondary entry points.
          if (owner !== "core") assert.doesNotMatch(target, /^core\/registry(?:\.ts)?$/, path);
          if (isolated) assert.ok(!target.startsWith("extensions/"), path + " -> " + target);
          if (target.startsWith("extensions/") && !["extensions/product", "extensions/rules.ts"].includes(target)) {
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
  assert.deepEqual(coreImports, ["core/registry.ts"]);
  assert.equal(owners.size, 44);
  for (const cmd of ["export_asset_archive", "reveal_exported_archive"]) assert.equal(owners.get(cmd), "archive-export");
  for (const cmd of ["export_batch_mapping", "import_batch_mapping"]) assert.equal(owners.get(cmd), "batch-import");
  assert.equal([...owners.values()].filter(id => id === "core").length, 27);
  for (const name of ["read_script_file", "read_meta_info", "adopt_booth_group", "check_merge_conflicts", "merge_into_asset"]) {
    assert.equal(owners.get(name), "core");
    assert.ok(read("core/api.ts").includes('"' + name + '"'));
  }
  assert.doesNotMatch(read("extensions/booth-picker/BoothSuggestions.tsx"), /库中已有该商品|duplicate/);
  const handler = read("../src-tauri/src/main.rs").split("generate_handler![")[1].split("])")[0];
  const commands = [...handler.matchAll(/(?:#\[cfg\(feature = "([\w-]+)"\)\]\s*)?(?:extensions::\w+::)?(\w+)\s*(?:,|$)/g)];
  assert.equal(commands.length, 44);
  assert.deepEqual(new Map(commands.map(([, feature, name]) => [name, feature ?? "core"])), owners);
  assert.doesNotMatch(read("styles.css"), /\.batch-import|\.scan-depth/);
  assert.match(read("extensions/batch-import/batch.css"), /\.batch-import/);
  assert.doesNotMatch(read("extensions/batch-import/batch.css"), /\.scan-depth/);
  assert.match(read("extensions/booth-batch/controls.css"), /\.scan-depth/);
});

test("Rust core owns library writes and only the handler names extension features", () => {
  const root = new URL("../src-tauri/src/", sourceRoot);
  const files = readdirSync(root, { recursive: true }).map(path => path.replaceAll("\\", "/"));
  for (const path of files.filter(p => p.endsWith(".rs") && posix.basename(p) !== "tests.rs")) {
    let source = readFileSync(new URL(path, root), "utf8");
    if (path.startsWith("extensions/")) {
      assert.doesNotMatch(source, /\bstore\s*\.\s*0\b|\bmetadata\s*::\s*write\b/, path);
      assert.doesNotMatch(source, /\.\s*index\s*\.\s*tree\b|\.\s*save\s*\(/, path);
      assert.doesNotMatch(source, /\bstate\s*::\s*<\s*Mutex\s*<\s*Store\s*>/, path);
      continue;
    }
    if (path === "main.rs") {
      source = source.replace(/tauri::generate_handler!\[[\s\S]*?\]\)/, "");
    } else {
      assert.doesNotMatch(source, /\bextensions\s*::|\bmod\s+extensions\b/, path);
    }
    assert.doesNotMatch(source, /\bfeature\s*=\s*"/, path);
    for (const id of Object.keys(modules)) assert.ok(!source.includes(id), path + " -> " + id);
  }
});

test("preview has no opinion on the library path in either language", () => {
  for (const path of ["core/api.ts", "../src-tauri/src/booth.rs"]) {
    assert.match(read(path), /booth_category/);
    assert.doesNotMatch(read(path), /category_name|suggested_category|existing_category/);
  }
});

test("titles chain by order, aliases bypass transforms and the first active recommendation wins", () => {
  const asset = { name: "Item", alias: " Alias " };
  const empty = assemble([]);
  assert.equal(cardTitle(empty.cardTitleTransforms, {}, asset, false), "Item");
  assert.equal(suggestCategory(empty.categoryResolvers, {}, {}), undefined);
  const calls = [];
  const ext = (id, order, result) => {
    const slot = { id, order, when: ({ host }) => !host.disabled };
    return defineExtension({ id,
      cardTitleTransforms: [{ ...slot, transform: (title, item) => title + id + item.name }],
      categoryResolvers: [{ ...slot, resolve: input => { calls.push([id, input.paths]); return result; } }],
    });
  };
  const { cardTitleTransforms, categoryResolvers } = assemble([
    ext("c", 30, "Other"), ext("b", 20, "Clothing"), ext("a", 10, " "),
  ]);
  assert.equal(cardTitle(cardTitleTransforms, {}, asset, true), "Alias");
  assert.equal(cardTitle(cardTitleTransforms, {}, asset, false), "ItemaItembItemcItem");
  assert.equal(cardTitle(cardTitleTransforms, { disabled: true }, asset, false), "Item");
  assert.equal(suggestCategory(categoryResolvers, { disabled: true }, {}), undefined);
  assert.equal(suggestCategory(categoryResolvers, {}, { paths: ["Clothing"] }), "Clothing");
  assert.deepEqual(calls, [["a", ["Clothing"]], ["b", ["Clothing"]]]);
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
      if (id === "virtual:modules") return { shortCircuit: true, url: "data:text/javascript,export const catalogService = undefined" };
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

test("independent toolbar actions, overlays, dialogs and settings sort stably and filter by context", () => {
  const make = (id, order) => {
    const slot = { id, order, when: ({ host }) => !host.busy, Component: () => null };
    return defineExtension({ id, toolbarActions: [slot], overlays: [slot], modals: [slot], settingsSections: [slot] });
  };
  const registry = assemble([make("first"), make("early", 5), make("last", 100)]);
  for (const slots of [registry.toolbarActions, registry.overlays, registry.modals, registry.settingsSections]) {
    assert.deepEqual(slots.map(s => s.id), ["early", "first", "last"]);
    assert.equal(slots.filter(s => matches(s, { host: { busy: true } })).length, 0);
    assert.equal(slots.find(s => s.id === "last" && matches(s, { host: {} })).id, "last");
  }
  assert.throws(() => assemble([make("same"), make("same")]), /重复/);
});

test("context menus suppress empty groups and insert extension items within the open group", () => {
  const entries = [
    { id: "remove", group: "danger", order: 1, when: ctx => ctx.empty },
    { id: "copy", group: "copy" },
    { id: "root", group: "open", order: 15, when: ctx => ctx.root },
    { id: "open", group: "open", order: 10 },
  ];
  const groups = ctx => menuGroups(entries, ctx).map(group => group.map(item => item.id));
  assert.deepEqual(groups({}), [["open"], ["copy"]]);
  assert.deepEqual(groups({ root: true, empty: true }), [["open", "root"], ["copy"], ["remove"]]);
  assert.deepEqual(menuGroups([], {}), []);
});

test("a fourth import method participates without changing the shell and can exclude adoption", () => {
  const builtins = [{ id: "manual", order: 30, supportsAdopt: true },
    { id: "booth-link", order: 20, supportsAdopt: true }];
  const { importMethods: extra } = assemble([
    defineExtension({ id: "fourth", importMethods: [{ id: "custom", order: 25, supportsAdopt: false, when: ctx => ctx.enabled }] }),
    defineExtension({ id: "booth-picker", importMethods: [{ id: "booth-picker", order: 10, supportsAdopt: true }] }),
  ]);
  const methods = ctx => importMethods([...builtins, ...extra], ctx).map(m => m.id);
  assert.deepEqual(methods({ enabled: true }), ["booth-picker", "booth-link", "custom", "manual"]);
  assert.deepEqual(methods({ enabled: true, existing: "folder" }), ["booth-picker", "booth-link", "manual"]);
  assert.deepEqual(methods({ enabled: false }), methods({ existing: "file.zip" }));
});

test("an unset preference opens the first method without marking it as the default", () => {
  const methods = [{ id: "first" }, { id: "second" }];
  const saved = null;
  const initial = resolveDefaultMethod(methods, saved);
  assert.equal(initial, methods[0]);
  assert.notEqual(initial.id, saved);
  assert.equal(resolveDefaultMethod(methods, methods[1].id), methods[1]);
});

test("a hidden import default survives filtering unless another method is explicitly saved", () => {
  const core = [{ id: "first", supportsAdopt: true }, { id: "second", supportsAdopt: true }];
  const extra = { id: "optional", supportsAdopt: false };
  const full = [...core, extra];
  let saved = extra.id;
  const open = methods => resolveDefaultMethod(methods, saved);
  for (const visible of [core, importMethods(full, { existing: "folder" })]) {
    assert.equal(open(visible), core[0]);
    assert.ok(visible.every(method => method.id !== saved));
    assert.equal(open(full), extra);
  }
  saved = core[1].id;
  assert.equal(open(core), core[1]);
  assert.equal(open(full), core[1]);
});

test("drop handlers can decline, intercept once, or fall through to the current destination", () => {
  const log = [];
  const handler = (id, order, intercept) => ({ id, order, when: ctx => ctx.destination === "main",
    handle: ctx => { log.push(id); return intercept && ctx.paths.length > 1; } });
  const { fileDropHandlers } = assemble([{ id: "test", fileDropHandlers: [
    handler("last", 30, true), handler("pass", 10, false), handler("take", 20, true),
  ] }]);
  const drop = (destination, paths) => {
    routeDrop(fileDropHandlers, { destination, paths }, () => log.push(destination));
    return log.splice(0);
  };
  assert.deepEqual(drop("main", ["a", "b"]), ["pass", "take"]);
  assert.deepEqual(drop("main", ["a"]), ["pass", "take", "last", "main"]);
  assert.deepEqual(drop("create", ["a", "b"]), ["create"]);
});

test("item usage is emitted once after a successful open only",async()=>{
  const {openAssetItem}=await import("../src/core/extension.ts");
  const calls=[],asset={rel_path:"Dress"};
  const {itemOpened}=assemble([{id:"sample",itemOpened:[
    {id:"used",record:ctx=>calls.push(ctx.asset.rel_path)},
    {id:"hidden",when:()=>false,record:()=>calls.push("hidden")}
  ]}]);
  const host={api:{open:async()=>{throw Error("cancelled")}}};
  await assert.rejects(openAssetItem(itemOpened,{asset,host},"Dress/file"),/cancelled/);
  assert.deepEqual(calls,[]);
  host.api.open=async path=>calls.push(path);
  await openAssetItem(itemOpened,{asset,host},"Dress/file");
  assert.deepEqual(calls,["Dress/file","Dress"]);
});
