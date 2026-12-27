import test from "node:test";
import assert from "node:assert/strict";
import { resolverSource, loadCatalog, syncCatalog } from "../src/extensions/booth-catalog/catalogStore.ts";
import { duplicateTarget, itemId } from "../src/extensions/booth-picker/boothProducts.ts";
import { productCards } from "../src/extensions/booth-adopt/libraryPlan.ts";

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

test("short URL and destination conflicts, stable representative and explicit selection",()=>{
 const assets=["1.0rc1","1.0"].map((version,i)=>({rel_path:"Clothes/"+i,url:"https://booth.pm/items/42",version}));
 assert.equal(duplicateTarget(assets,"42","clothes"),true);
 assert.equal(duplicateTarget(assets,"42","Extras"),false);
 assert.equal(productCards(assets,itemId)[0].version,"1.0");
 assert.equal(productCards(assets,itemId,assets[0].rel_path)[0].version,"1.0rc1");
});
