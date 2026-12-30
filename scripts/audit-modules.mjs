// Pass the intended preset to catch stale builds. Use --web to inspect dist alone.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { buildPlan } from "./modules.mjs";

const selection = readFileSync("dist/modules.txt", "utf8").trim();
const plan = buildPlan(selection);
assert.equal(selection, plan.selection);
const expected = process.argv.slice(2).find(arg => arg !== "--web");
if (expected) assert.equal(selection, buildPlan(expected).selection, "unexpected build for " + expected);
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
for (const token of ["打开商品总目录", "product_roots", "suggested_category", "existing_category"]) {
  for (const [name, data] of Object.entries({ js, worker, css, exe })) {
    if (data) assert.ok(!data.includes(token), name + " contains " + token);
  }
}
assert.equal(worker.length > 0, enabled("booth-picker"), "worker chunk");
assert.equal(js.includes("boothWorker"), enabled("booth-picker"), "worker URL");
assert.equal(files.some(name => name.endsWith(".woff2")), enabled("bundled-font"), "woff2 font chunks");
assert.equal(css.includes("Noto Sans SC Variable"), enabled("bundled-font"), "Noto Sans SC Variable");
assert.equal(css.includes(".batch-import"), enabled("batch-import"));
assert.equal(css.includes(".scan-depth"), enabled("booth-batch"));
if (!enabled("booth-batch")) {
  for (const token of ["批量导入商品", "只看未填或异常", "分别批量导入这 "]) {
    assert.equal(js.includes(token), enabled("batch-import"), token);
  }
}
for (const [id, marker] of Object.entries({
  "archive-export": "导出压缩包",
  "title-cleaner": "卡片标题净化", "auto-category": "自动分类识别",
  "booth-picker": "本地商品识别", "booth-batch": "批量识别商品",
  "booth-catalog": "BOOTH 商品数据库", "name-search": "联网补查商品名",
})) {
  assert.equal(js.includes(marker), enabled(id), marker);
}
for (const [id, markers] of Object.entries({
  "archive-export": ["正在导出 ", "打开导出目录", "archive-export:save", "archive-export-started"],
  "title-cleaner": ["默认标题净化脚本", "titleCleanerScript", "cleanTitle"],
  "auto-category": ["默认自动分类脚本", "VRChat 细分分类", "autoCategoryEnabled", "autoCategoryScript"],
  "booth-adopt": ["批量任务中心", "暂停并保存进度", "重新识别旧版下载库"],
  "batch-import": ["导出映射表 (.toml)", "导入映射表 (.toml)", "batch-import:modal", "确认移动纳管", "未纳管文件与文件夹"],
  "booth-batch": ["选中高置信项（跳过库内已有）", "松开以批量识别商品", "预览文件夹拆分与识别", "正在检查文件夹结构"],
  "booth-picker": ["导入成功后在本机记住此素材名称", "数据库识别", "BOOTH 版本检查"],
})) {
  for (const marker of markers) assert.equal(js.includes(marker), enabled(id), marker);
}
if (!enabled("booth-catalog")) {
  for (const token of ["indexedDB", "booth-resolver", "同步商品数据库", "booth-detail"]) {
    assert.ok(!js.includes(token), "unexpected catalog reference: " + token);
  }
}
const handlers = readFileSync("src-tauri/src/main.rs", "utf8").split("generate_handler![")[1].split("])")[0];
const commands = [...handlers.matchAll(/(?:#\[cfg\(feature = "([\w-]+)"\)\]\s*)?(?:(?:extensions::\w+|purchases)::)?(\w+)\s*(?:,|$)/g)];
assert.equal(commands.length, 45);
assert.equal(commands.filter(([, feature]) => !feature).length, 28);
for (const command of ["read_script_file", "read_meta_info", "adopt_booth_group", "check_merge_conflicts", "merge_into_asset"]) {
  assert.ok(commands.some(([, feature, name]) => !feature && name === command));
}
for (const marker of ["合并到已有资源", "确认合并", "全部跳过"]) assert.ok(js.includes(marker), marker);
assert.ok(!js.includes("库中已有该商品 ·"));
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
