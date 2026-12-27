import test from "node:test";
import assert from "node:assert/strict";
import { tokenizeTitle, cleanCardTitle, applyTitleRules, parseTitleScript, DEFAULT_TITLE_SCRIPT } from "../src/extensions/title-cleaner/cleaner.ts";
import { store } from "../src/extensions/title-cleaner/store.ts";

const word = text => ({ kind: "word", text });

test("all twelve pairs are standalone nested tokens, unmatched delimiters never consume the rest", () => {
  for (const [open, close] of "「」 『』 【】 （） () [] 〔〕 《》 〈〉 〖〗 ｛｝ {}".split(" ")) {
    assert.deepEqual(tokenizeTitle("A" + open + "[B] 装" + close + "C"), [
      word("A"), { kind: "bracket", open, close, tokens: [
        { kind: "bracket", open: "[", close: "]", tokens: [word("B")] }, word("装"),
      ] }, word("C"),
    ]);
  }
  assert.deepEqual(tokenizeTitle("A【B(C]D"), ["A","B","C","D"].map(word));
  assert.equal(cleanCardTitle("【SALE (Free) Luna Hair"), "Luna Hair");
  assert.equal(cleanCardTitle("【[SALE]】(【new】) Luna"), "Luna");
});

test("spaces, emoji and symbols split words while protected connectors stay attached", () => {
  assert.deepEqual(tokenizeTitle("✧Moon　Star✦Sky🌙Sun—A/B_C☆D♡E|F…G、H，I🚀"), "Moon Star Sky Sun A B C D E F G H I".split(" ").map(word));
  const terms = "Sci-Fi Off-Shoulder T-Shirt Witch's Witch’s v1.2 Ver.2 R&B 50%OFF 30% %OFF 20％off";
  assert.deepEqual(tokenizeTitle(terms), terms.split(" ").map(word));
  assert.deepEqual(tokenizeTitle("-Zero & One... 'Two' -- %"), ["Zero", "One", "Two"].map(word));
});

test("CJK boundaries split without spaces, all three scripts and bare numbers drop", () => {
  assert.deepEqual(tokenizeTitle("メイド服MaidDress LunaHair対応 18体対応 한글Blue 青空2026"),
    ["メイド服", "MaidDress", "LunaHair", "対応", "18", "体対応", "한글", "Blue", "青空", "2026"].map(word));
  assert.equal(cleanCardTitle("【VRChat想定】Cyberpunk"), "【VRChat】 Cyberpunk");
  assert.equal(cleanCardTitle("蓝色LunaHair対応 18体対応 메이드 30%"), "LunaHair");
  assert.equal(cleanCardTitle("日-Luna-韓 ✧ Summer"), "Luna Summer");
  assert.equal(cleanCardTitle("【青空/Sky】Raincoat"), "【Sky】 Raincoat");
});

test("default promotions, bracket scope and fallback preserve usable names", () => {
  assert.equal(parseTitleScript(DEFAULT_TITLE_SCRIPT).length, 7);
  assert.equal(cleanCardTitle("【NEW】(Free) SALE 50%OFF off %Off 40％OFF Free New Office Wholesale"), "Free New Office Wholesale");
  assert.equal(cleanCardTitle("『【Sale】 (Blue)』 Café"), "『(Blue)』 Café");
  for (const title of ["纯中文", "한글", "Tシャツ", "3Dモデル", "【VRChat】サイバーパンク衣装", "  123☆", "SALE", ""]) {
    assert.equal(cleanCardTitle(title), title.trim());
  }
  assert.equal(cleanCardTitle("✦[Luna Hair]✦"), "[Luna Hair]");
});

test("custom filters use safe flags, ignore comments and preserve the original line number", () => {
  const rules = parseTitleScript("# sample\n\ndrop /^(cat|Fox)$/iu\ndrop bracket:contains:kit\ndrop bracket:/^pack$/i\ndrop exact:beta");
  assert.equal(applyTitleRules(tokenizeTitle("Cat (Blue kit) [PACK] beta Fox Dress"), rules), "Dress");
  assert.equal(cleanCardTitle("衣装 Dress", rules), "衣装 Dress");
  for (const bad of ["keep word", "drop", "drop exact:", "drop /[/i", "drop /a/g", "drop /a/ii", "drop bracket:bad"]) {
    assert.throws(() => parseTitleScript("# valid\r\n\r\n" + bad), /第 3 行/);
  }
});

test("legacy switch, damaged script fallback, notifications and atomic script replacement", t => {
  const data = new Map([["cleanTitle", "false"], ["titleCleanerScript", "bad"]]);
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: key => data.get(key), setItem: (k, v) => data.set(k, v), removeItem: k => data.delete(k),
  } });
  t.after(() => { delete globalThis.localStorage; });
  assert.equal(store.get().enabled, false);
  assert.equal(store.get().script, DEFAULT_TITLE_SCRIPT);
  let count = 0;
  const off = store.subscribe(() => count++);
  store.toggle(true);
  store.save("drop exact:blue");
  assert.throws(() => store.save("drop /[/"), /第 1 行/);
  assert.equal(data.get("titleCleanerScript"), "drop exact:blue");
  assert.equal(cleanCardTitle("Blue Sky", store.get().rules), "Sky");
  assert.equal(data.get("cleanTitle"), "true");
  off();
  store.save(store.defaults);
  assert.equal(count, 2);
  assert.ok(!data.has("titleCleanerScript"));
});
