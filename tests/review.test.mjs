import test from "node:test";
import assert from "node:assert/strict";
import { resolverSource, loadCatalog, syncCatalog } from "../src/extensions/booth-catalog/catalogStore.ts";
import { duplicateTarget as coreDuplicateTarget, conflictMessage } from "../src/core/itemId.ts";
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
