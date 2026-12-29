import test from "node:test";
import assert from "node:assert/strict";
import { Wardrobe, identity, emptyGroup } from "../src/extensions/booth-picker/wardrobe.ts";

const a={name:"Dress",alias:"夏日",author:"Atelier",rel_path:"A",tags:["衣装","夏"],url:"https://shop.booth.pm/items/123",created_at:"2025-06-11"};
const b={...a,name:"Bow",rel_path:"B",tags:["夏"],url:"",created_at:"2025-06-12"};
const moved={...a,rel_path:"new/A",url:"https://booth.pm/ja/items/123?ref=x"};
const memory=()=>{const map=new Map();return {getItem:k=>map.get(k),setItem:(k,v)=>map.set(k,v)}};
test("members belong to multiple sets, follow BOOTH ID and survive restart per library",()=>{
  const storage=memory(),w=new Wardrobe("one",storage);
  const folder=emptyGroup("folder","summer"),look=emptyGroup("outfit","day");
  assert.ok(w.save(folder));assert.ok(w.save(look));
  w.favorite(a);w.assign(folder.id,a,"other");w.assign(look.id,a,"dress");w.assign(look.id,moved,"shoes");
  assert.equal(w.group(look.id).members.length,1);
  assert.equal(w.member(look.id,a).slot,"shoes");
  w.remove(folder.id);
  const restored=new Wardrobe("one",storage);
  assert.ok(restored.starred(moved));assert.ok(restored.member(look.id,moved));
  assert.equal(restored.group(folder.id),undefined);
  assert.equal(new Wardrobe("two",storage).groups.length,0);
  restored.assign(look.id,moved,null);
  assert.equal(restored.member(look.id,a),undefined);
  assert.equal(restored.starred(a),true);
  assert.notEqual(identity(b),identity({...b,rel_path:"C"}));
});
test("recent views have independent dates and keep the last usage per product",()=>{
  const w=new Wardrobe("one",memory()),now=Date.parse("2025-06-15");
  w.use(a,now-100);w.use(b,now-20);w.use(moved,now);
  w.active="used"; assert.deepEqual(w.arrange([b,a,moved]),[a,b]);
  w.use(a,null);assert.deepEqual(w.arrange([a,b]),[b]);
  w.active="new";assert.deepEqual(w.arrange([a,b,{...b,rel_path:"old",created_at:"2000-01-01"}],now),[b,a]);
});
test("failed saves and unreadable snapshots preserve the original",()=>{
  const s=memory(),w=new Wardrobe("one",s);w.favorite(a);
  s.setItem=()=>{throw Error("quota")};
  assert.equal(w.favorite(a),false);assert.ok(w.starred(a));assert.ok(w.warning);
  let writes=0;
  const bad=new Wardrobe("one",{getItem:()=>'{"groups":[null]}',setItem:()=>writes++});
  assert.equal(bad.save(emptyGroup("folder","X")),false);assert.equal(writes,0);
});

test("saved rules follow new matches and support multilingual words, exact shop and tag combinations",()=>{
  const s=memory(),w=new Wardrobe("x",s),g=emptyGroup("smart","Style");
  Object.assign(g.rule,{keyword:"ＤＲＥＳＳ 夏日",author:"atelier",shop:"shop.booth.pm",include:"衣装，夏",exclude:"旧版"});
  w.save(g);
  const reopened=new Wardrobe("x",s);reopened.select(g.id);
  const c={...a,url:"https://shop.booth.pm/items/999",tags:["衣装"]};
  assert.deepEqual(reopened.arrange([c,a]),[a]);
  g.rule.any=true;reopened.save(g);
  assert.deepEqual(reopened.arrange([c,a]),[c,a]);
  assert.deepEqual(reopened.arrange([{...a,tags:["夏","旧版"]},{...a,author:"Studio"},{...a,url:"https://othershop.booth.pm/items/123"}]),[]);
});
test("local fit, overrides, favorites and unused combine dynamically before deduplication",()=>{
  const w=new Wardrobe("one",memory()),g=emptyGroup("smart","Local");
  g.role="Shinano";Object.assign(g.rule,{fit:"local",favorite:true,usage:"unused"});
  w.save(g);w.select(g.id);
  const view=()=>w.arrange([a,moved,b],Date.now(),(asset,r)=>asset===moved && r==="Shinano"?"local":"listed");
  assert.deepEqual(view(),[]);w.favorite(a);
  assert.deepEqual(view(),[moved]);w.use(a);assert.deepEqual(view(),[]);
  assert.equal(w.assign(g.id,a,"other"),false);
});
test("outfits order by slot, and stale writes cannot replace another view",()=>{
  const s=memory(),w=new Wardrobe("y",s),other=new Wardrobe("y",s);
  const g=emptyGroup("outfit","Look");
  w.save(g);w.assign(g.id,b,"shoes");w.assign(g.id,a,"base");w.select(g.id);
  assert.deepEqual(w.arrange([b,a]),[a,b]);
  assert.equal(other.favorite(b),false);assert.ok(other.warning);
});
