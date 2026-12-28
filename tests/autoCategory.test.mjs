import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_CATEGORY_SCRIPT,
  VRCHAT_DETAILED_CATEGORY_SCRIPT,
  normalizeCategoryText,
  parseCategoryScript,
  resolveCategory,
} from "../src/extensions/auto-category/resolver.ts";
import { ruleStore } from "../src/extensions/rules.ts";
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

test("VRChat detailed preset classifies all themes, respects priority, avoids false positives and falls back to default", () => {
  const rules = parseCategoryScript(VRCHAT_DETAILED_CATEGORY_SCRIPT);
  const pick = patch => resolveCategory({ ...item, ...patch }, rules);

  // Nade (title or tag) and boundary protection against grenade/serenade.
  assert.equal(pick({ booth_category: "3D Tools & Systems", name: "Head Pat System", tags: [] }), "Function/Nade");
  assert.equal(pick({ booth_category: "3D Props", name: "Cute Pack", tags: ["頭撫で", "VRChat"] }), "Function/Nade");
  assert.equal(pick({ booth_category: "3D Props", name: "Fragment Grenade & Serenade", tags: [] }), "3D Props");

  // Non-Clothing R18 -> Function/JUST.
  assert.equal(pick({ booth_category: "3D Tools & Systems", name: "Adult System", is_adult: true, tags: [] }), "Function/JUST");

  // Texture/Makeup & Texture/Skin with NFKC halfwidth kana and boundary guard against Skinny.
  assert.equal(pick({ booth_category: "3D Textures", name: "Cute ﾒｲｸ Set", tags: [] }), "Texture/Makeup");
  assert.equal(pick({ booth_category: "3D Textures", name: "Pack", tags: ["Make-Up"] }), "Texture/Makeup");
  assert.equal(pick({ booth_category: "3D Textures", name: "素肌 Texture", tags: [] }), "Texture/Skin");
  assert.equal(pick({ booth_category: "3D Textures", name: "Skinny Jeans Pattern", tags: [] }), "Textures");

  // Motion & Animation/FaceTracking (title or tag), boundary guard against left/soft.
  assert.equal(pick({ booth_category: "3D Motion & Animation", name: "FaceTracking_2.0", tags: [] }), "Motion & Animation/FaceTracking");
  assert.equal(pick({ booth_category: "3D Motion & Animation", name: "Shinano Addon", tags: ["VRCFT"] }), "Motion & Animation/FaceTracking");
  assert.equal(pick({ booth_category: "3D Motion & Animation", name: "Soft Left Turn", tags: [] }), "Motion & Animation");

  // Clothing/EvilFall outranks R18 and checks text (not author).
  assert.equal(pick({ booth_category: "3D Clothing", name: "𝑬𝒗𝒊𝒍𝑭𝒂𝒍𝒍 Dress", is_adult: true, tags: [] }), "Clothing/EvilFall");
  assert.equal(pick({ booth_category: "3D Clothing", name: "Night Dress", author: "EvilFall", is_adult: true, tags: [] }), "Clothing/Echi");
  assert.equal(pick({ booth_category: "3D Clothing", name: "Lingerie", is_adult: true, tags: [] }), "Clothing/Echi");

  // Clothing sub-themes & machina boundary guard.
  assert.equal(pick({ booth_category: "3D Clothing", name: "ChinaDress 旗袍", tags: [] }), "Clothing/China");
  assert.equal(pick({ booth_category: "3D Clothing", name: "Deus Ex Machina Coat", tags: [] }), "Clothing");
  assert.equal(pick({ booth_category: "3D Clothing", name: "Ｃｙｂｅｒ テックウェア", tags: [] }), "Clothing/Cyber");
  assert.equal(pick({ booth_category: "3D Clothing", name: "夏の競泳水着", tags: [] }), "Clothing/Swimsuit");
  assert.equal(pick({ booth_category: "3D Clothing", name: "大正ロマン 浴衣", tags: [] }), "Clothing/Kimono");

  // Fallback to default rules when no detailed rule matches.
  assert.equal(pick({ booth_category: "3D Clothing", name: "Casual Hoodie", tags: [] }), "Clothing");
  assert.equal(pick({ booth_category: "3D Environments / World", name: "Sky Island", tags: [] }), "Environments & World");
  assert.equal(pick({ booth_category: "3D Models (Other)", name: "Misc", tags: [] }), "Other");
});

test("negation, text/all fields, keyword lists and normalization errors", () => {
  assert.equal(normalizeCategoryText("ℹ️ Ｆａｃｅ　Ｔｒａｃｋｉｎｇ ﾒｲｸ"), "ℹ️ Face Tracking メイク");
  const script = [
    'all has ["foo, bar", special] && category != "3D Props" => Special',
    'text !has [banned] && name !~ "skip" && tag !/blocked/i => Allowed',
    "* => Fallback",
  ].join("\n");
  assert.equal(run(script, { author: "foo, bar studio", booth_category: "3D Clothing" }), "Special");
  assert.equal(run(script, { author: "foo, bar studio", booth_category: "3D Props", name: "ok", tags: [] }), "Allowed");
  assert.equal(run(script, { name: "Skip this", tags: [] }), "Fallback");
  assert.equal(run(script, { name: "Normal", tags: ["Blocked"] }), "Fallback");
  assert.equal(run(script, { name: "Banned item", tags: [] }), "Fallback");
  for (const bad of ["text has [] => A", "text has [*] => A", "text has [a => A", "text has [a b] c => A", "text has a => A"]) {
    assert.throws(() => parseCategoryScript(bad), /第 1 行/, bad);
  }
});

test("ruleStore manages builtin and named custom presets, legacy scripts and safe rollback", t => {
  const data = new Map();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: k => data.get(k) ?? null,
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: k => data.delete(k),
  } });
  t.after(() => { delete globalThis.localStorage; });

  const make = () => ruleStore("en", "sc", DEFAULT_CATEGORY_SCRIPT, parseCategoryScript, [
    { id: "builtin:vrchat-detailed", name: "VRChat 细分分类", script: VRCHAT_DETAILED_CATEGORY_SCRIPT },
  ]);
  const s = make();
  assert.equal(s.get().presets.length, 2);
  assert.equal(s.get().activeId, "builtin:default");

  // Selecting builtin preset persists active ID.
  s.select("builtin:vrchat-detailed");
  assert.equal(s.get().activeId, "builtin:vrchat-detailed");
  assert.equal(s.get().script, VRCHAT_DETAILED_CATEGORY_SCRIPT);

  // Builtin presets cannot be deleted or overwritten by name.
  assert.throws(() => s.remove("builtin:default"), /内置/);
  assert.throws(() => s.remove("builtin:vrchat-detailed"), /内置/);
  assert.throws(() => s.saveAs("默认脚本", "* => X"), /重名/);
  assert.throws(() => s.saveAs("   ", "* => X"), /1 至 40/);
  assert.throws(() => s.saveAs("x".repeat(41), "* => X"), /1 至 40/);
  assert.throws(() => s.saveAs("坏脚本", "bad rule"), /第 1 行/);

  // Save as named custom preset, update in place, overwrite by same name, then delete -> fallback to default.
  s.saveAs("我的分类", "* => Custom/One");
  const customId = s.get().activeId;
  assert.ok(customId.startsWith("custom:"));
  assert.equal(s.get().presets.length, 3);
  s.save("* => Custom/Two");
  assert.equal(s.get().activeId, customId);
  assert.equal(s.get().presets.find(p => p.id === customId).script, "* => Custom/Two");
  s.saveAs("我的分类", "* => Custom/Three");
  assert.equal(s.get().presets.length, 3);
  assert.equal(s.get().script, "* => Custom/Three");
  s.remove(customId);
  assert.equal(s.get().presets.length, 2);
  assert.equal(s.get().activeId, "builtin:default");
  assert.equal(s.get().script, DEFAULT_CATEGORY_SCRIPT);

  // Legacy unnamed script and corrupted presets JSON survive reload cleanly.
  data.clear();
  data.set("sc", "* => Legacy");
  data.set("sc:presets", "{corrupt");
  const legacy = make();
  assert.equal(legacy.get().script, "* => Legacy");
  assert.equal(legacy.get().activeId, "");
  assert.equal(legacy.get().presets.length, 2);
});
