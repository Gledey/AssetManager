import { test } from "node:test";
import assert from "node:assert/strict";
import { compare, products, localVersions } from "../src/extensions/booth-picker/versions.ts";
const asset=(id,version,rel_path)=>({url:"https://shop.booth.pm/items/"+id,version,rel_path,name:"Item",items:[]});
const detail=(version,...names)=>({...asset(123,version,"demo"),items:names.map(name=>({name,is_dir:!name.endsWith(".unitypackage")}))});
test("numeric versions compare segments, trailing zeroes and prereleases without lexicographic errors",()=>{
 assert.ok(compare("1.10","1.9")>0);
 assert.equal(compare("1.2.0","1.2"),0);
 assert.ok(compare("2.0rc2","2.0")<0);
 assert.ok(compare("1.0-beta2","1.0-rc1")<0);
 assert.ok(compare("1.01.2","1.01.1")>0);
 assert.equal(compare("2026-01-02","1.0"),undefined);
});
test("duplicate BOOTH records are reviewed once and all paths are retained",()=>{
 const a=asset(123,"1.1","a"),b={...asset(123,"1.2","b"),url:"https://booth.pm/ja/items/123"};
 assert.deepEqual(products([a,b,{...a,url:""}]).get("123"),[a,b]);
 assert.equal(products([a,b,{...a,url:""}]).size,1);
});
test("local evidence uses files as well as metadata and preserves divergent variants",()=>{
 const l=localVersions([detail("1.0","Coat_v1.0.unitypackage","Coat_v1.2","Coat_v1.2.zip","lilToon_v9.0.unitypackage","Unity2022.3.22")]);
 assert.deepEqual(l.versions,["1.2","1.0"]);assert.equal(l.value,"1.2");assert.ok(l.conflict);
 assert.equal(localVersions([detail("","Coat_Ver.1.03.unitypackage")]).value,"1.03");
 assert.equal(localVersions([detail("","Dress_2.0.zip")]).value,"2.0");
 assert.equal(localVersions([detail("","Dress_2026-05-01","VRChat SDK v3.7","VRCFury_v1.2")]).value,"");
 assert.equal(localVersions([detail("1.2.0","Dress_v1.2.zip")]).conflict,false);
});

import { assess, releaseNotes } from "../src/extensions/booth-picker/versions.ts";
const page=(body,title="Dress",heading="更新履歴")=>({title,sections:[{heading,body}]});
const check=(body,version="1.0")=>assess(localVersions([detail(version,"Dress_v"+version+".zip")]),releaseNotes(page(body)));
test("log ordering and release notes ignore dates, technical constraints and version minimums",()=>{
 const r=check("2024.12.03 v1.10 公開\n2024/1/1 v1.0\nUnity 2022.3.22\nlilToon v2.5.0\nRequires version 7.1\nVer3.0以上\n2025.02.17");
 assert.equal(r.status,"new");assert.equal(r.latest.version,"1.10");
 assert.equal(check("2025.2.17 更新\n1.2 MB\nVRChat SDK v3.6").status,"unknown");
 assert.equal(check("2026/7/2 v1.0").status,"current");
 assert.equal(check("V1.1 β版予定").status,"unknown");
});
test("variant, prerelease, missing local version and disagreement never produce a definitive reminder",()=>{
 assert.equal(check("2026/1/10 [Maya Ver.1.3] ウェイト修正").status,"possible");
 assert.equal(check("v2.0-beta2").status,"possible");
 assert.equal(check("v1.2","").status,"unknown");
 const conflict=localVersions([detail("1.0","Dress_v1.2.zip")]);
 assert.equal(assess(conflict,releaseNotes(page("v1.5"))).status,"possible");
 assert.equal(assess(conflict,releaseNotes(page("v1.2"))).status,"current");
});
test("title and inline changelog work without trusting normal description text",()=>{
 const local=localVersions([detail("1.0","Dress_v1.0.zip")]);
 assert.equal(assess(local,releaseNotes(page("","Dress Ver. 1.2",""))).status,"new");
 assert.equal(assess(local,releaseNotes(page("Use v4.0 shader\n更新履歴\n2025年2月3日 Ver. 1.3 修正","Dress",""))).latest.version,"1.3");
 assert.equal(assess(local,releaseNotes(page("Maya Ver2.0 compatible","Dress",""))).status,"unknown");
});
test("alternate separators, release variants, duplicate metadata and irregular dates are conservative",()=>{
 assert.equal(localVersions([detail("1","DynamicGesture_v1_2_3.zip")]).value,"1.2.3");
 assert.equal(localVersions([detail("","Jacket2_V1.00.zip")]).value,"1.00");
 assert.equal(check("Mayo 1.1.0 (2026,07.20)","1.1.0").status,"current");
 assert.equal(check("- Release v1.01 (Selestia)").status,"possible");
 assert.equal(check("2025/5/12 v1.01 - プラムちゃん用を修正").status,"possible");
 assert.equal(check("2025/5/12 v1.01 - プラムちゃん用を修正\n2025/5/15 v1.03").status,"new");
 const twice=localVersions([detail("1.0"),detail("1.0")]);
 assert.equal(assess(twice,releaseNotes(page("v2.0"))).status,"possible");
});
import { Watch } from "../src/extensions/booth-picker/versionWatch.ts";
function mock(root="x",data=new Map()){
 const a=asset(123,"1.0","A"),b=asset(123,"1.0","B"),c=asset(124,"1.0","C");
 const scan={assets:[a,b,c],library_root:root},calls=[];
 const state={latest:"1.1",local:"1.0"};
 const storage={getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v)};
 const watch=new Watch(scan,storage,async path=>({...detail(state.local,"Dress_v"+state.local+".zip"),rel_path:path,url:scan.assets.find(a=>a.rel_path===path).url}),async id=>{
   calls.push(id);return page("2026/1/1 v"+state.latest);
 },0);
 return {watch,calls,state};
}
test("checks once per ID, ignores only that version, persists per library and rechecks local changes offline",async()=>{
 const data=new Map();
 const {watch,calls,state}=mock("x",data);
 assert.equal(watch.daily,false);
 await watch.run();
 assert.deepEqual(calls,["123","124"]);
 assert.equal(watch.result("123").status,"new");
 watch.ignore("123");
 assert.equal(watch.result("123").hidden,true);
 const other=mock("y",data);
 assert.equal(other.watch.result("123").status,"pending");
 const restored=mock("x",data);
 await restored.watch.reconcile();
 assert.equal(restored.watch.result("123").hidden,true);
 assert.deepEqual(restored.calls,[]);
 state.latest="1.2";
 await watch.run(["123"]);
 assert.equal(watch.result("123").hidden,false);
 state.local="1.2";await watch.reconcile();
 assert.equal(watch.result("123").status,"current");
 assert.deepEqual(calls,["123","124","123"]);
});
test("a rate limit stops the batch and a cancellation discards delayed responses",async()=>{
 const scan={assets:[asset(1,"","A"),asset(2,"","B")],library_root:"x"};
 const storage={getItem:()=>null,setItem:()=>{}};
 const read=async path=>({...detail("1"),...scan.assets.find(a=>a.rel_path===path)});
 let attempted=0;
 const blocked=new Watch(scan,storage,read,async()=>{attempted++;throw Error("BOOTH HTTP 429")},0);
 await blocked.run();
 assert.equal(attempted,1);assert.equal(blocked.result("1").status,"failed");
 assert.equal(blocked.result("2").status,"pending");
 const cancel=new Watch(scan,storage,read,async()=>{cancel.cancel();return page("v2.0")},0);
 await cancel.run();
 assert.equal(cancel.result("1").status,"pending");
 assert.equal(cancel.running,false);
});

test("daily checks require opt-in and a changed product cannot be queried under a stale path",async()=>{
 const {watch,calls}=mock();await watch.checkDue();
 assert.equal(calls.length,0);watch.setDaily(true);await watch.checkDue();await watch.checkDue();
 assert.equal(calls.length,2);
 const w=new Watch({library_root:"one",assets:[asset(345,"1","demo")]},{getItem:()=>null,setItem:()=>{}},
   async()=>detail("1"),async()=>{calls.push("bad");return page("V2.0")});
 await w.run();assert.equal(w.result("345").status,"failed");assert.equal(calls.length,2);
});

test("values in release prose and decimal tuning parameters cannot outrank releases",()=>{
 assert.equal(check("2026/09/20 v2.42\n・Emission調整(2.84→1.5)","2.31").latest.version,"2.42");
 assert.equal(check("Ver 2.0.0-beta.5").status,"possible");
 assert.equal(check("Ver 2.0.0-beta.5").latest.version,"2.0.0-beta.5");
 assert.equal(check("Ver 1.20\n瑞希、ルルネ、輝夜:輝夜版prefabを追加").status,"possible");
 assert.equal(compare("1.0.0-beta.11","1.0.0-beta.2"),1);
});

test("a manual check does not postpone other due products and installed versions leave the ignored list",async()=>{
 const {watch,calls,state}=mock();
 await watch.run(["123"]);watch.ignore("123");watch.setDaily(true);
 await watch.checkDue();
 assert.deepEqual(calls,["123","124"]);
 state.local="1.1";await watch.reconcile();
 assert.equal(watch.result("123").hidden,false);
});

import { PurchaseHistory } from "../src/core/purchaseHistory.ts";
import { purchaseResult } from "../src/extensions/booth-picker/purchaseResult.ts";

function historyFor(data=new Map()){
 const history=new PurchaseHistory({
   getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)
 });
 history.bind("fixture",[{id:"123"},{id:"888"}]);
 return history;
}
test("owned queue shares managed evidence and only queries explicitly selected purchases",async()=>{
 const {watch,calls,state}=mock(), data=new Map(), history=historyFor(data);
 await watch.run(["888","123","888","124","999"],history);
 assert.deepEqual(calls,["888","123"]);
 assert.equal(watch.groups.has("888"),false);
 assert.equal(watch.result("123").status,"new");
 assert.equal(purchaseResult(watch,history,"888").status,"baseline");
 const again=historyFor(data);
 state.latest="1.10";
 await watch.run(["888"],again);
 assert.equal(purchaseResult(watch,again,"888").status,"advanced");
 await watch.run(["888"],again);
 assert.equal(purchaseResult(watch,again,"888").status,"advanced");
 again.acknowledge("888");
 assert.equal(purchaseResult(watch,again,"888").status,"unchanged");
 again.clear();
 assert.equal(data.size,0);
});
test("uncertain versions, missing versions and failures do not overwrite a reliable reference",async()=>{
 const {watch}=mock(), history=historyFor();
 history.record("888","1.0",true);
 history.record("888","2.0-beta",false);
 assert.equal(purchaseResult(watch,history,"888").status,"possible");
 history.record("888","",false);
 assert.equal(purchaseResult(watch,history,"888").status,"unknown");
 history.record("888","",false,true);
 assert.equal(purchaseResult(watch,history,"888").status,"failed");
 history.record("888","1.1",true);
 assert.equal(purchaseResult(watch,history,"888").status,"advanced");
 history.bind("fixture",[{id:"123"}]);
 history.record("888","2.0",true);
 assert.equal(history.get("888"),undefined);
});
test("owned checks honor rate limits, do not refresh unknown items daily and discard late results after clear",async()=>{
 const history=historyFor(),calls=[];
 const watch=new Watch({assets:[],library_root:"x"},{getItem:()=>null,setItem:()=>{}},async()=>assert.fail(),async id=>{calls.push(id);throw Error("HTTP 429")},0);
 await watch.run(["888","123"],history);
 assert.deepEqual(calls,["888"]);
 assert.equal(purchaseResult(watch,history,"888").status,"failed");
 watch.setDaily(true);await watch.checkDue();assert.equal(calls.length,1);
 const {watch:other}=mock();
 const run=other.run(["888"],history); history.clear();await run;
 assert.equal(history.get("888"),undefined);
});
