import test from "node:test";
import assert from "node:assert/strict";
import { resolveFolderIds } from "../src/extensions/booth-catalog/resolveFolderIds.ts";

test.beforeEach(t => {
  const cache = new Map();
  globalThis.localStorage = { getItem: k => cache.get(k) ?? null, setItem: (k, v) => cache.set(k, v) };
  t.after(() => { delete globalThis.localStorage; });
});

const source = "https://example.org/catalog/manifest.json";
const clues = ["123456", "123456", "700000", "999999"].map(folder_id =>
  ({folder_id, names:["private path"], ids:[]}));

test("send missing IDs only and ignore unsolicited or unavailable data", async () => {
  const calls = [];
  const result = await resolveFolderIds(source, clues, [{id:"700000"}], () => true, () => {},
    async (url, ids) => {
      calls.push({ url, ids });
      return {123456:{state:"found", title:"Item",shop:"Shop"},999999:{state:"unavailable"},
        333333:{state:"found",title:"Extra",shop:"Unknown"}};
    });
  assert.deepEqual(calls, [{url:source, ids:["123456","999999"]}]);
  assert.deepEqual(result, [{id:"123456",title:"Item",shop:"Shop",aliases:[]}]);
  const cached = await resolveFolderIds(source, [clues[0]], [], () => true, () => {},
    async () => { calls.push("unexpected request"); return {}; });
  assert.equal(calls.length, 1);
  assert.deepEqual(cached, result);
});

test("disabled and insecure sources never receive local identifiers", async () => {
  let sent = 0;
  for (const url of [undefined, "", "http://other.example/manifest.json"]) {
    await resolveFolderIds(url, clues, [], () => true, () => {}, async () => { sent++;return {}; });
  }
  assert.equal(sent, 0);
});

test("one malformed item cannot suppress subsequent valid responses",async()=>{
 const rows=await resolveFolderIds("https://example.org/mirror/manifest.json",clues,[],()=>true,()=>{},async()=>({
   123456:{state:"found",title:"   ",shop:"shop"},
   700000:{state:"found",title:"Item",shop:"Shop"}
 }));
 assert.deepEqual(rows.map(r=>r.id),["700000"]);
});

test("skipping an outstanding resolver request returns promptly",async()=>{
 let waiting=true;
 const result=await resolveFolderIds(source,clues,[],()=>waiting,()=>{},()=>{
   waiting=false;
   return new Promise(()=>{});
 });
 assert.deepEqual(result,[]);
});
