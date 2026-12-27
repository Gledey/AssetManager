import test from "node:test";
import assert from "node:assert/strict";
import { resolverSource, loadCatalog, syncCatalog } from "../src/extensions/booth-catalog/catalogStore.ts";
import { importBatch } from "../src/extensions/batch-import/importBatch.ts";
import { groupVersions } from "../src/extensions/batch-import/versionGroups.ts";
import { chooseConflict, commitMerge, mergeDecisions, prepareMerge } from "../src/core/merge.ts";
import { findDuplicateInCategory, findOtherDuplicates, duplicateTarget as coreDuplicateTarget, conflictMessage } from "../src/core/itemId.ts";
import { duplicateTarget, itemId } from "../src/extensions/booth-picker/boothProducts.ts";

test("resolver requires both advertised capability and exact source opt-in", t=>{
 const source="https://example.org/asset/manifest.json";
 globalThis.localStorage={getItem:()=>source};
 t.after(()=>{delete globalThis.localStorage;});
 assert.equal(resolverSource({source}),"");
 assert.equal(resolverSource({source:source+"2",transfer:{resolve:true}}),"");
 assert.equal(resolverSource({source,transfer:{resolve:true}}),source);
});

test("a thrown IndexedDB transaction closes its connection and releases the sync queue",async()=>{
 let closed=0;
 globalThis.indexedDB={open(){
   const req={result:{transaction(){throw Error("store missing");},close(){closed++;}}};
   queueMicrotask(()=>req.onsuccess());
   return req;
 }};
 try {
   for(const call of [loadCatalog,()=>syncCatalog("invalid"),()=>syncCatalog("invalid")])
     await assert.rejects(call(),/store missing/);
   assert.equal(closed,3);
 } finally {delete globalThis.indexedDB;}
});

test("short URL and destination conflicts",()=>{
 const assets=["1.0rc1","1.0"].map((version,i)=>({rel_path:"Clothes/"+i,url:"https://booth.pm/items/42",version}));
 assert.equal(coreDuplicateTarget,duplicateTarget);
 assert.ok(conflictMessage.includes("同一分类"));
 assert.equal(duplicateTarget(assets,"42","clothes"),true);
 assert.equal(duplicateTarget(assets,"42","Extras"),false);
 assert.equal(itemId(assets[0].url),"42");
});

test("same-category targets are exact parents and cross-category hints only include the same ID", () => {
  const url = "https://shop.booth.pm/en/items/42";
  const assets = ["Item", "Wear/Hair/Item", "Wear/Hair/Second", "Wear/Other"].map(rel_path => ({ url, rel_path }));
  assets.push({ url: "", rel_path: "Manual" }, { url: "https://booth.pm/items/420", rel_path: "Wear/Third" });
  assert.equal(findDuplicateInCategory(assets, "42", "wear/HAIR"), assets[1]);
  assert.equal(findDuplicateInCategory(assets, "42", ""), assets[0]);
  assert.equal(findDuplicateInCategory(assets, "", ""), undefined);
  assert.equal(findDuplicateInCategory(assets, "42", "Hair"), undefined);
  assert.deepEqual(findOtherDuplicates(assets, "42", "WEAR/hair"), [assets[0], assets[3]]);
});

test("merge decisions are scoped to an asset and source, default safely and reject incomplete input", async () => {
  const calls = [];
  const host = { root: "D:/lib", api: {
    checkMergeConflicts: (...args) => { calls.push(args); return [{ source: "a" }, { source: "b" }]; },
    mergeIntoAsset: request => request,
  } };
  const plans = await Promise.all(["A", "B"].map(asset =>
    prepareMerge(host, asset, "42", ["a", "b"], "b", true)));
  assert.deepEqual(calls[0], ["A", ["a", "b"], host.root, "42"]);
  const defaults = mergeDecisions(plans, "rename");
  const choices = chooseConflict(defaults, "A", plans[0].conflicts[0], "overwrite");
  assert.deepEqual(defaults.get("A"), { a: "rename", b: "rename" });
  assert.deepEqual(choices.get("B"), defaults.get("B"));
  assert.throws(() => commitMerge(host, plans[0], new Map([["A", { a: "skip" }]])), /同名冲突/);
  assert.deepEqual(commitMerge(host, plans[0], choices), {
    ...plans[0], resolutions: { a: "overwrite", b: "rename" },
  });
  assert.deepEqual(mergeDecisions(plans, "skip").get("B"), { a: "skip", b: "skip" });
});

test("batch preflights all targets once before any write, cancellation preserves new groups too", async () => {
  const events = [], created = [], done = [], failed = [];
  const asset = id => ({ rel_path: "Wear/" + id, url: "https://booth.pm/items/" + id });
  const host = {
    root: "root", activeCategory: "", scan: { assets: [asset("1"), asset("2")] },
    suggestCategory: () => "Wear",
    api: {
      preview(url) { const id = itemId(url); events.push("preview" + id); return { item_id: id }; },
      checkMergeConflicts(path, paths) { events.push("check" + path); return [{ source: paths[0] }]; },
      mergeIntoAsset(req) {
        assert.equal(req.delete_sources, false);
        assert.equal(req.resolutions[req.sources[0]], "skip");
        events.push("merge" + req.item_id);
        return { rel_path: req.asset_rel_path, overwritten: [], renamed: [], skipped: req.sources };
      },
      booth(id, paths, target, version, extra) {
        assert.equal(extra.delete_sources, false);
        assert.equal(target, "Wear");
        events.push("new" + id);
        return asset(id);
      },
    },
    resolveMergeConflicts(plans) { events.push("prompt" + plans.length); return null; },
  };
  const groups = groupVersions(["3","1","2"].map(id => ({ id, path: id + ".zip", version: "" }))
    .concat({ id: "1", path: "dir/1.zip", version: "" }));
  const progress = { stopped: () => false, preview() {}, status() {},
    success: id => done.push(id), failure: (_, msg) => failed.push(msg) };
  const run = () => importBatch(host, groups, undefined, created, progress);
  assert.match(await run(), /已取消/);
  assert.deepEqual(events, ["preview3","preview1","checkWear/1","preview2","checkWear/2","prompt2"]);
  assert.deepEqual(created, []);
  host.resolveMergeConflicts = plans => { events.push("prompt" + plans.length); return mergeDecisions(plans, "skip"); };
  assert.match(await run(), /新建 1 组 · 合并 2 组.*跳过 3 项.*失败 0 组/);
  assert.deepEqual(events.slice(-4), ["prompt2","new3","merge1","merge2"]);
  assert.deepEqual(done, ["3","1","2"]);
  assert.deepEqual(failed, []);
  await importBatch(host, groups.slice(0,1), undefined, created, progress);
  assert.deepEqual(events.slice(-3), ["checkWear/3","prompt1","merge3"]);
});
