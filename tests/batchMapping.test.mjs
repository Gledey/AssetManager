import test from "node:test";
import assert from "node:assert/strict";
import { applyBatchMapping, fillRows, mappingKeys } from "../src/extensions/batch-import/mapping.ts";

const url = id => "https://booth.pm/ja/items/" + id;
const entry = (file, id) => ({ file, url: url(id) });

test("only duplicate leaves use distinguishing suffixes or paths relative to the split root", () => {
  const paths = ["D:\\dl\\a\\x\\Pack.zip", "D:/dl/b/x/pack.zip", "D:/dl/c/PACK.zip", "D:/dl/帽子/"];
  const keys = mappingKeys(paths);
  assert.deepEqual(paths.map(p => keys.get(p)), ["a/x/Pack.zip", "b/x/pack.zip", "c/PACK.zip", "帽子"]);
  const rooted = ["D:/dl/pack.zip", "D:/dl/two/sub/PACK.zip"];
  assert.deepEqual([...mappingKeys(rooted, "d:\\dl\\").values()], ["./pack.zip", "two/sub/PACK.zip"]);
  const result = applyBatchMapping(rooted, [entry("pack.zip", 1), entry("./pack.zip", 2),
    entry("two\\sub\\pack.zip", 3)], "D:/dl");
  assert.equal(result.ambiguous, 1);
  assert.deepEqual([...result.matched.values()].map(m => m.id), ["2", "3"]);
});

test("exact and folded keys, unique basename fallback, NFC, empty and invalid URLs", () => {
  const paths = ["a/Café.zip", "b/cafe\u0301.zip", "c/帽子", "d/test.zip"];
  const result = applyBatchMapping(paths, [
    entry("A/cafe\u0301.zip", 1), entry("b/cafe\u0301.zip", 2), entry("Café.zip", 3),
    entry("other/帽子", 4), entry("TEST.zip", 5), entry("absent", 6),
    { file: "帽子", url: " " }, { file: "test.zip", url: "https://booth.pm.example/items/5" },
  ]);
  assert.deepEqual([...result.matched], paths.slice(0, 3).map((path, i) => {
    const id = ["1", "2", "4"][i];
    return [path, { id, url: url(id) }];
  }));
  assert.deepEqual([result.empty, result.invalid, result.ambiguous, result.unmatched], [1, 1, 1, 1]);
});

test("last nonempty link wins, including invalid corrections", () => {
  const entries = [entry("a", 1), entry("a", 2), { file: "a", url: "" }];
  assert.equal(applyBatchMapping(["a"], entries).matched.get("a").id, "2");
  assert.equal(applyBatchMapping(["a"], [...entries, { file: "a", url: "bad" }]).matched.size, 0);
});

test("partial or conflicting matches split a row, preserve candidates, and protect completed rows", () => {
  const files = ["a", "b"].map(path => ({ path, version: "1", matches: [{ id: "1" }] }));
  const row = { path: "a", files, matches: files[0].matches, choice: "1" };
  const fill = entries => fillRows([row], applyBatchMapping(["a", "b"], entries).matched);
  const split = fill([entry("a", 1), entry("b", 2)]);
  assert.deepEqual(split.map(r => [r.choice, r.edited, r.link]), [["1", true, url(1)], ["manual", true, url(2)]]);
  assert.deepEqual(fill([entry("b", 2)]).map(r => r.choice), ["", "manual"]);
  assert.equal(fill([entry("a", 1), entry("b", 1)]).length, 1);
  const done = { ...row, result: "clothing/Luna" };
  assert.equal(fillRows([done], applyBatchMapping(["a"], [entry("a", 2)]).matched)[0], done);
});
