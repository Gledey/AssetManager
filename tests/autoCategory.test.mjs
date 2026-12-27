import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_CATEGORY_SCRIPT, parseCategoryScript, resolveCategory } from "../src/extensions/auto-category/resolver.ts";
import { store } from "../src/extensions/auto-category/store.ts";

const item = { name: "Luna Hair", author: "Moon Shop", booth_category: "3D Clothing", item_id: "42",
  url: "https://booth.pm/items/42", tags: ["VRChat", "Hair"], is_adult: false, paths: [] };
const run = (script, patch) => resolveCategory({ ...item, ...patch }, parseCategoryScript(script));

test("default rules reproduce raw BOOTH mappings, including empty and compound names", () => {
  assert.equal(parseCategoryScript(DEFAULT_CATEGORY_SCRIPT).length, 5);
  for (const [booth_category, expected] of [
    ["3D Props", "3D Props"], ["3D Models (Other)", "Other"], ["", "Other"], ["  ", "Other"],
    ["3D Environments / World", "Environments & World"], ["3D Clothing", "Clothing"],
    ["3D Tools & Systems", "Tools & Systems"], [" A / B ", "A & B"], ["3D A/B/C", "A & B & C"],
  ]) assert.equal(resolveCategory({ ...item, booth_category }), expected);
});

test("full paths reuse library spelling and templates cannot create extra levels", () => {
  assert.equal(resolveCategory({ ...item, paths: ["clothing"] }), "clothing");
  assert.equal(run("* => Clothing/Hair", { paths: ["Clothing", "Clothing/hair"] }), "Clothing/hair");
  assert.equal(run("* => {category}/Hair"), "3D Clothing/Hair");
  assert.equal(run("* => Root/{category_no_3d}", { booth_category: "3D A/B" }), "Root/A & B");
  assert.equal(run("tag = unknown => Other"), undefined);
});

test("quoted separators, regex, first matching rule, AND and any matching tag", () => {
  const rules = '# header\nname /^luna/i && author ~ "moon" && tag = HAIR && adult = false && url /items\\/42$/u => Hair/Short\n* => Other';
  assert.equal(run(rules), "Hair/Short");
  assert.equal(run(rules, { is_adult: true }), "Other");
  assert.equal(run(rules, { tags: ["VRChat"] }), "Other");
  assert.equal(run('name = "A && B => C" => "A B"', { name: "a && b => c" }), "A B");
  assert.equal(run("category = 3d clothing && name /hair/i => Hair"), "Hair");
  assert.equal(run("author = 'Moon Shop' => Clothing"), "Clothing");
});

test("leading slashes in literal URL values are not regex delimiters", () => {
  assert.equal(run("url = /items/123 => Exact", { url: "/items/123" }), "Exact");
  assert.equal(run("url ~ /items/42 => Partial"), "Partial");
});

test("invalid conditions, flags and targets produce script line numbers", () => {
  for (const bad of ["nope = a => A", "name", "name = => A", "name == blue => A", "name => Other", 'tag ~ "broken => A', "name /[/i => A", "name /x/g => A",
    "name /x => B", "adult = maybe => A", "name = blue && => B", "* =>", "* => {unknown}", "* => A => B"]) {
    assert.throws(() => parseCategoryScript("# title\n\n" + bad), /第 3 行/, bad);
  }
});

test("Windows component cleanup rejects traversal, reserved names, hidden metadata and oversized segments", () => {
  for (const target of ["../X", ".", "/A", "A//B", "A/..", "A/", "C:/foo", "\\\\server", "A/con.txt", "LPT¹", "COM1", "AUX",
    "conout$", "Desktop.ini", "Thumbs.db", ".git", "_META.toml", "NUL .txt", "x".repeat(256)]) {
    assert.throws(() => parseCategoryScript("* => " + target), /第 1 行/, target);
  }
  assert.equal(run("* => A:B?*/C... "), "A_B__/C");
  assert.equal(run("* => {category_no_3d}", { booth_category: "3D NUL" }), "Other");
  assert.equal(run("* => {category}", { booth_category: "A\\B | C" }), "A_B _ C");
});

test("independent category switch and saved rules survive a reload without mutating title preferences", async t => {
  const data = new Map([["cleanTitle", "false"], ["autoCategoryScript", "bad"]]);
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: k => data.get(k), setItem: (k, v) => data.set(k, v), removeItem: k => data.delete(k),
  } });
  t.after(() => { delete globalThis.localStorage; });
  assert.equal(store.get().enabled, true);
  assert.equal(store.get().script, DEFAULT_CATEGORY_SCRIPT);
  store.save("* => My/Hair");
  store.toggle(false);
  assert.throws(() => store.save("* => .."));
  const { store: reloaded } = await import("../src/extensions/auto-category/store.ts?reload");
  assert.equal(reloaded.get().enabled, false);
  assert.equal(resolveCategory(item, reloaded.get().rules), "My/Hair");
  assert.equal(data.get("cleanTitle"), "false");
});
