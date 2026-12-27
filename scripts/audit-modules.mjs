// Run after desktop:build, or pass --web to inspect dist alone.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { buildPlan } from "./modules.mjs";

const selection = readFileSync("dist/modules.txt", "utf8").trim();
const plan = buildPlan(selection);
assert.equal(selection, plan.selection);
const enabled = id => plan.enabled.includes(id);
const files = readdirSync("dist/assets");
function bundle(pattern) {
  return Buffer.concat(files.filter(name => pattern.test(name)).map(name => readFileSync("dist/assets/" + name)));
}
const js = bundle(/^(?!boothWorker).*\.js$/);
const css = bundle(/\.css$/);
const worker = bundle(/^boothWorker-.*\.js$/);
const exe = process.argv.includes("--web") ? null : readFileSync("src-tauri/target/release/asset-manager.exe");
assert.ok(js.length && css.length);
assert.equal(worker.length > 0, enabled("booth-picker"), "worker chunk");
assert.equal(js.includes("boothWorker"), enabled("booth-picker"), "worker URL");
for (const token of [".batch-import", ".scan-depth"]) {
  assert.equal(css.includes(token), enabled("booth-batch"), token);
}
for (const [id, marker] of Object.entries({
  "booth-picker": "本地商品识别", "booth-batch": "批量识别商品", "booth-adopt": "批量任务中心",
  "booth-catalog": "BOOTH 商品数据库", "name-search": "联网补查商品名",
})) {
  assert.equal(js.includes(marker), enabled(id), marker);
}
if (!enabled("booth-catalog")) {
  for (const token of ["indexedDB", "booth-resolver", "同步商品数据库", "booth-detail"]) {
    assert.ok(!js.includes(token), "unexpected catalog reference: " + token);
  }
}
const handlers = readFileSync("src-tauri/src/main.rs", "utf8").split("generate_handler![")[1].split("])")[0];
const commands = [...handlers.matchAll(/(?:#\[cfg\(feature = "([\w-]+)"\)\]\s*)?(?:extensions::\w+::)?(\w+)\s*(?:,|$)/g)];
assert.equal(commands.length, 34);
let registered = 0, invoked = 0;
for (const [, feature, cmd] of commands) {
  const present = !feature || enabled(feature);
  if (exe) assert.equal(exe.includes(cmd), present, "EXE " + cmd);
  if (present) registered++;
  // Shared handlers can be registered without a frontend consumer.
  const consumed = cmd === "resolve_catalog_ids" ? enabled("booth-picker")
    : cmd === "batch_clues" ? enabled("booth-batch") || enabled("booth-adopt")
    : true;
  assert.equal(js.includes(cmd), present && consumed, "JS " + cmd);
  if (js.includes(cmd)) invoked++;
}
if (exe) {
  assert.equal(exe.includes("System32/tar.exe"), enabled("archive-clues"));
  assert.equal(exe.includes("boothWorker"), enabled("booth-picker"), "embedded Worker");
}
console.log({ selection, js: js.length, css: css.length, worker: worker.length, exe: exe?.length, invoked, registered });
