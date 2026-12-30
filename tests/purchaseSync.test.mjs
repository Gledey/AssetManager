import assert from "node:assert/strict";
import test from "node:test";
import { PurchaseSync } from "../src/core/purchaseSync.ts";

const product = n => ({id:String(n),title:"P"+n,shop:"store"});
const page = (i, ids, more=true) => ({state:"page",page:i,more,items:ids.map(product),missing:0});
function rig(pages, old=[], delay=async()=>{}) {
  let at=1;
  const calls=[], saved=[];
  const send=async req=>{
    calls.push(req.action);
    switch(req.action) {
      case "load":return {path:"fixture",snapshot:old.length?{items:old.map(product),saved:5,missing:0}:null};
      case "open":at=1;break;
      case "read":return pages[at-1]??{state:"blocked"};
      case "visit":at=req.page;break;
      case "save":saved.push(req.items.map(r=>r.id));return {path:"fixture",saved:6};
    }
  };
  return {sync:new PurchaseSync(send,delay),calls,saved};
}
test("first page is visible before the second page is requested, ids deduplicate",async()=>{
 let first;
 const {sync,calls,saved}=rig([page(1,[1,2]), page(2,[2,3],false)]);
 sync.subscribe(()=>{if(!first && sync.pages===1)first={count:sync.items.length,visited:calls.includes("visit")}});
 await sync.load();assert.deepEqual(calls,["load"]);await sync.start("full");
 assert.deepEqual(first,{count:2,visited:false});
 assert.equal(sync.phase,"done");assert.deepEqual(saved,[["1","2","3"]]);
});
test("two consecutive unchanged pages stop a shifted incremental scan, full mode reaches the end",async()=>{
 const old=[1,2,3,4,5,6,7], pages=[page(1,[8,1]),page(2,[2,3]),page(3,[4,5]),page(4,[6,7],false)];
 const {sync,calls,saved}=rig(pages,old);await sync.load();await sync.start("incremental");
 assert.equal(calls.filter(x=>x==="visit").length,2);assert.ok(sync.early);
 assert.deepEqual(saved[0],["8","1","2","3","4","5","6","7"]);assert.equal(sync.added,1);
 await sync.start("full");assert.equal(sync.pages,4);assert.equal(sync.early,false);
});
test("changed known rows break the stable run and a repeated page cannot truncate the cache",async()=>{
 const update=page(2,[3,4]);update.items[0].title="Changed";
 const {sync,saved}=rig([page(1,[1,2]),update,page(3,[5,6]),page(4,[5,6])],[1,2,3,4,5,6,7,8]);
 await sync.load();await sync.start("incremental");
 assert.equal(sync.phase,"error");assert.equal(sync.items.find(r=>r.id==="3").title,"Changed");assert.deepEqual(saved,[]);
});
test("pause after first page, resume with boundary check, stop on block, never save partial results",async()=>{
 const pages=[page(1,[1,2]),{state:"blocked"}];
 const {sync,saved}=rig(pages);
 const off=sync.subscribe(()=>{if(sync.pages===1 && sync.phase==="running")sync.pause()});
 await sync.load();await sync.start("full");off();
 assert.equal(sync.phase,"paused");assert.equal(sync.items.length,2);assert.deepEqual(saved,[]);
 await sync.resume();assert.equal(sync.phase,"error");assert.deepEqual(saved,[]);
 pages[1]=page(2,[3],false);await sync.resume();assert.equal(sync.phase,"done");
 assert.deepEqual(saved,[["1","2","3"]]);
});
test("a smaller snapshot waits for review, and clearing it cannot write the library",async()=>{
 const {sync,saved,calls}=rig([page(1,[2],false)],[1,2]);await sync.load();await sync.start("full");
 assert.equal(sync.phase,"review");assert.deepEqual(saved,[]);
 await sync.accept();assert.deepEqual(saved,[["2"]]);await sync.clear();
 assert.equal(sync.items.length,0);assert.equal(calls.at(-1),"clear");
});

test("10000 unchanged products read two pages only, refresh stays hidden",async()=>{
 const old=Array.from({length:10000},(_,i)=>i+1), delays=[];
 const {sync,saved,calls}=rig([page(1,old.slice(0,20)),page(2,old.slice(20,40))],old,async ms=>delays.push(ms));
 await sync.load();await sync.start("incremental");
 assert.deepEqual(delays,[2500,500]);assert.equal(sync.pages,2);
 assert.deepEqual(saved[0],old.map(String));await sync.start("incremental");
 assert.equal(calls.filter(c=>c==="open").length,1);
 assert.equal(saved[1].length,10000);
});
test("a changed boundary on resume never commits partial results",async()=>{
 const pages=[page(1,[1,2]),page(2,[3],false)];
 const {sync,saved}=rig(pages);await sync.load();
 const off=sync.subscribe(()=>{if(sync.pages===1)sync.pause()});
 await sync.start("full");off();pages[0]=page(1,[4,1]);await sync.resume();
 assert.equal(sync.phase,"error");assert.deepEqual(saved,[]);
});

test("a missing old prefix cannot be silently reattached after two matching pages",async()=>{
 const {sync,saved}=rig([page(1,[2,3]),page(2,[4,5]),page(3,[6,7],false)],[1,2,3,4,5,6,7]);
 await sync.load();await sync.start("incremental");
 assert.equal(sync.phase,"review");assert.equal(sync.removed,1);assert.deepEqual(saved,[]);
});

test("updates require a saved snapshot and exclude login, resync and clearing until the job exits", async()=>{
 const {sync,calls}=rig([], [123,456]);
 let started=0,finish;
 await sync.check(async()=>{started++});
 assert.equal(started,0);
 await sync.load();
 const running=sync.check(async()=>{started++; await new Promise(resolve=>{finish=resolve})});
 assert.equal(sync.checking,true);
 await sync.start("full");await sync.clear();await sync.check(async()=>{started++});
 assert.equal(started,1);
 assert.deepEqual(calls,["load"]);
 finish();await running;
 assert.equal(sync.busy,false);
 await sync.clear();assert.equal(sync.history.has("123"),false);
});
