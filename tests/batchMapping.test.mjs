import test from "node:test";
import assert from "node:assert/strict";
import { applyBatchMapping, fillRows, mappingKeys } from "../src/extensions/batch-import/mapping.ts";

import { directoryRow, directoryPlan, mapDirectories, discoveryGroups, syncManualRows } from "../src/extensions/batch-import/directories.ts";

import { importBatch } from "../src/extensions/batch-import/importBatch.ts";
import { mergeDecisions } from "../src/core/merge.ts";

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

test("discovery keys distinguish root and nested names, accept relative paths and reject invalid IDs", () => {
  const paths = ["Hair", "a/hair", "b/set/Coat", "c/set/coat", "Luna"];
  const keys = mappingKeys(paths);
  assert.deepEqual(paths.map(p => keys.get(p)), ["./Hair", "a/hair", "b/set/Coat", "c/set/coat", "Luna"]);
  const result = applyBatchMapping(paths, [entry("Hair", 1), entry("./Hair", 2), entry("a/HAIR", 3),
    entry("b/set/Coat", 4), entry("Luna", "0123")], undefined, "adopt");
  assert.equal(result.ambiguous, 1);
  assert.equal(result.invalid, 1);
  assert.deepEqual([...result.matched.keys()], paths.slice(0, 3));
});

test("adoption mappings confirm hits, protect folder IDs and retain untouched selections after splitting", () => {
  const paths = ["a", "b", "c", "d", "e"];
  const rows = [directoryRow([{ rel_path: "a", folder_id: "12" }], [{ id: "12", title: "locked" }], true, true),
    directoryRow([{ rel_path: "b" }, { rel_path: "c" }], [{ id: "13", title: "existing" }], true, true),
    directoryRow([{ rel_path: "d" }, { rel_path: "e" }])];
  const { matched } = applyBatchMapping(paths, [entry("a", 1), entry("b", 2), { file: "c", url: "" },
    entry("d", 3), entry("e", 4)], undefined, "adopt");
  const result = mapDirectories(rows, matched);
  assert.equal(result.conflicts, 1);
  assert.equal(result.filled, 3);
  assert.equal(result.rows[0], rows[0]);
  assert.deepEqual(directoryPlan(result.rows), paths.map((path, i) => ({ path, id: ["12","2","13","3","4"][i] })));
  assert.equal(result.rows[3].edited, true);
  assert.deepEqual(directoryPlan([{ ...rows[0], choice: "123" }]), []);
});

test("manual refresh drops resolved directories, retains edits and follows the new scan order", () => {
  const initial = syncManualRows([], ["removed", "keep"].map(rel_path => ({ rel_path })));
  const { rows } = mapDirectories(initial, applyBatchMapping(["removed", "keep"], [entry("removed", 1), entry("keep", 2)]).matched);
  const keep = { rel_path: "keep", has_direct_files: true };
  const next = syncManualRows(rows, [keep, { rel_path: "new" }]);
  assert.deepEqual(next.map(r => r.path), ["keep", "new"]);
  assert.equal(next[0].entries[0], keep);
  assert.equal(next[0].link, url(2));
  assert.equal(next[1].choice, "manual");
  assert.deepEqual(directoryPlan(next), [{ path: "keep", id: "2" }]);
  assert.deepEqual(syncManualRows(next, []), []);
});

test("automatic rows skip unknowns and allow explicit confirmation of unverified locked IDs", () => {
  const unknown = [{ rel_path: "pack" }];
  const placeholder = [{ id: "12345", title: "BOOTH #12345" }];
  for (const matches of [[], placeholder]) {
    assert.equal(directoryRow(unknown, matches, false, true).choice, "");
    const row = directoryRow([{ rel_path: "pack", folder_id: "12345" }], matches, false, true);
    assert.equal(row.choice, "12345");
    assert.equal(row.checked, false);
    assert.deepEqual(directoryPlan([row]), []);
    assert.deepEqual(directoryPlan([{ ...row, checked: true }]), [{ path: "pack", id: "12345" }]);
    const apply = id => mapDirectories([row], applyBatchMapping(["pack"], [entry("pack", id)]).matched);
    const hit = apply(12345);
    assert.equal(hit.rows[0].choice, "12345");
    assert.equal(hit.rows[0].checked, true);
    const mismatch = apply(54321);
    assert.equal(mismatch.conflicts, 1);
    assert.equal(mismatch.rows[0], row);
  }
});

function discoveries() {
  const entries = ["A/Pack.zip", "A/Extras", "B/Pack.zip", "root.zip"].map((rel_path, i) => ({
    rel_path, is_dir: i === 1,
  }));
  const paths = entries.map(e => e.rel_path);
  const { matched } = applyBatchMapping(paths, paths.map((p, i) => entry(p, i === 3 ? 43 : 42)), undefined, "adopt");
  const { rows } = mapDirectories(syncManualRows([], entries), matched);
  rows[0].files[0].version = "2";
  return rows;
}

test("discovery mixes files and folders by original category and product with scoped version preferences", () => {
  const rows = discoveries();
  const groups = discoveryGroups(rows);
  assert.deepEqual(groups.map(g => [g.sourceCategory, g.id, g.paths]), [
    ["A", "42", ["A/Pack.zip", "A/Extras"]], ["B", "42", ["B/Pack.zip"]], ["", "43", ["root.zip"]],
  ]);
  const preferred = new Map([[groups[0].key, "A/Extras"]]);
  assert.deepEqual(discoveryGroups(rows, preferred).map(g => g.source.path), ["A/Extras", "B/Pack.zip", "root.zip"]);
  rows[0].result = "target";
  assert.deepEqual(discoveryGroups(rows)[0].paths, ["A/Extras"]);
});

function scenario() {
  const writes = [], failures = [];
  const host = {
    root: "lib", activeCategory: "Wrong", scan: { assets: [] },
    suggestCategory: item => item.item_id === "42" ? "Auto" : undefined,
    api: {
      preview: url => ({ item_id: url.split("/").at(-1) }),
      adoptBoothGroup(root, id, paths, target, version) {
        writes.push({ root, id, paths, target, version });
        return { rel_path: target + "/new" };
      },
    },
    resolveMergeConflicts: plans => mergeDecisions(plans, "rename"),
  };
  const progress = { status() {}, stopped: () => false, preview() {}, success() {}, failure(key, message) { failures.push([key, message]); } };
  const groups = discoveryGroups(discoveries());
  const run = () => importBatch(host, groups, undefined, [], progress, "adopt");
  return { host, groups, run, progress, writes, failures };
}

test("new groups prefer suggestions, fall back to original category and block duplicate destinations", async () => {
  const { groups, run, writes, failures } = scenario();
  await run();
  assert.deepEqual(writes.map(w => [w.target, w.version]), [["Auto", "A/Pack.zip"], ["", "root.zip"]]);
  assert.equal(failures[0][0], groups[1].key);
  assert.match(failures[0][1], /另一分类/);
});

test("only the first group can merge into an existing target per batch; cancellation prevents every write", async () => {
  const { host, groups, run, progress, writes, failures } = scenario();
  const checked = [];
  host.scan.assets = [{ url: url(42), rel_path: "Auto/Dress" }];
  host.api.checkMergeConflicts = (asset, paths, root, id, inLibrary) => {
    assert.equal(inLibrary, true);
    checked.push(paths);
    return { conflicts: [{ source: paths[0] }], source_stamps: paths.map(p => p + ":stamp") };
  };
  host.api.mergeIntoAsset = request => {
    writes.push(request);
    return { rel_path: request.asset_rel_path, skipped: [], renamed: [], overwritten: [] };
  };
  let prompt;
  host.resolveMergeConflicts = plans => { prompt = plans; return null; };
  assert.match(await run(), /已取消/);
  assert.equal(prompt.length, 1);
  assert.deepEqual(checked, [groups[0].paths]);
  assert.deepEqual(prompt[0].conflicts, [{ source: "A/Pack.zip" }]);
  assert.equal(failures.length, 1);
  assert.equal(failures[0][0], groups[1].key);
  assert.match(failures[0][1], /另一分类/);
  assert.deepEqual(writes, []);
  host.resolveMergeConflicts = plans => mergeDecisions(plans, "rename");
  failures.length = 0;
  assert.match(await run(), /新建 1 组 · 合并 1 组.*失败 1 组/);
  assert.deepEqual(checked, [groups[0].paths, groups[0].paths]);
  assert.equal(failures.length, 1);
  assert.equal(failures[0][0], groups[1].key);
  assert.match(failures[0][1], /另一分类/);
  assert.equal(writes.length, 2);
  const [req, created] = writes;
  assert.deepEqual(req.sources, groups[0].paths);
  assert.ok(req.in_library && !req.delete_sources);
  assert.deepEqual(req.source_stamps, req.sources.map(p => p + ":stamp"));
  assert.deepEqual(req.resolutions, { "A/Pack.zip": "rename" });
  assert.equal(created.id, "43");

  // A later batch must preflight the deferred group against the updated target.
  await importBatch(host, [groups[1]], undefined, [], progress, "adopt");
  assert.deepEqual(checked.at(-1), groups[1].paths);
  assert.deepEqual(writes[2].resolutions, { "B/Pack.zip": "rename" });
});

test("stopping after a successful move leaves later groups untouched", async () => {
  const { host, progress, run, writes } = scenario();
  host.suggestCategory = () => undefined;
  progress.stopped = () => writes.length > 0;
  assert.match(await run(), /已停止/);
  assert.deepEqual(writes.map(w => w.target), ["A"]);
});
