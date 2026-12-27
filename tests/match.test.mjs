import test from "node:test";
import assert from "node:assert/strict";
import rows from "./fixtures/booth.json" with { type: "json" };
import { coreName, normalize, rank, prepareMatcher } from "../src/extensions/booth-picker/boothMatch.ts";

test("phonetics, translated terms and numeric hints only assist review", () => {
  const match = prepareMatcher(["ミズキ", "サンタドレス", "きょうか", "Shining Jewel"].map((title, i) =>
    ({title, id: String(7000000 + i), shop: "", aliases: []})));
  for (const [index, name] of ["Mizuki.zip", "SantaDress_v2.zip", "kyouka", "moon_jewel_v3"].entries()) {
    const [hit] = match({names:[name], ids:[]});
    assert.equal(hit.id, String(7000000 + index));
    assert.equal(hit.confident, false);
  }
  assert.equal(match({names:["7000001.zip"], ids:[]})[0].confident, false);
  assert.equal(match({names:["Shining Jewel"], ids:["7000002"]}, [["shiningjewel","7000003"]])[0].confident, false);
  assert.equal(match({names:["other"], ids:["999"]})[0].id, "999");
  assert.deepEqual(match({names:[], ids:[]}), []);
});

const find = (...names) => rank(rows, { names, ids: [] });
test("folder ID overrides conflicting names, learned associations and embedded links", () => {
  const clue = {folder_id: rows[0].id, names:["SnowDress"], ids:[rows[2].id]};
  const [top] = rank(rows, clue, [["snowdress", rows[2].id]]);
  assert.equal(top.id, rows[0].id);
  assert.equal(top.confident, true);
  assert.equal(rank([], clue)[0].confident, false);
});
test("short names are insufficient to prioritize a product without other evidence", () => {
  const catalog = [{ ...rows[0], title: "〖無料・VRChat向け〗ピアス" }];
  const result = rank(catalog, { names: ["ピアス.zip"], ids: [] });
  assert.equal(result[0].confident, false);
});
test("NFKC, noise, aliases, version vs product number", () => {
  assert.equal(normalize("Ｓnow_Dress_ver1.2_4K_20261225.zip"), "snowdress");
  assert.equal(find("SnowDress.unitypackage")[0].id, rows[2].id);
  assert.equal(find("Cyber Jacket 2.zip")[0].confident, true);
  assert.equal(find("星リボン")[0].id, rows[0].id);
});
test("uncertain results, shop evidence and no noisy suggestions", () => {
  assert.equal(find("StarRibbon").length, 2);
  assert.equal(find("StarRibbon").some(row => row.confident), false);
  assert.equal(find("SunWorks", "StarRibbon")[0].id, rows[1].id);
  assert.deepEqual(find("Moe", "Dress_v1.0", "20261225", "readme.txt", "other"), []);
});
test("explicit ids, ambiguity, deduplication, correction and top three limit", () => {
  const direct = rank(rows, {names: [], ids: ["1", "1", "2", "3", "4", "bad"]});
  assert.equal(direct.length, 3);
  assert.ok(direct.every(row => !row.confident));
  const learned = rank(rows, {names:["SnowDress"], ids:[]}, [["snowdress", "42"]]);
  assert.equal(learned[0].id, "42");
});

test("README references cannot displace explicit corrections, short CJK clues and shop search",()=>{
 const products=["猫耳セット","Cloudy","HatBox","SunDress","SnowDress"].map((title,i)=>({title,shop:"XY",aliases:[],id:String(100001+i)}));
 const match=prepareMatcher(products);
 assert.equal(match({ids:[],names:["猫耳"]})[0].id,"100001");
 assert.equal(match({ids:[],names:[],query:"XY"}).length,5);
 assert.equal(match({ids:[],names:[],query:"100005"})[0].title,"SnowDress");
 const clue={names:["SnowDress.zip"],ids:[],readme_ids:["100004","100002","100001","100003"]};
 assert.equal(match(clue)[0].id,"100005");
 assert.equal(match(clue,[["snowdress","100003"]])[0].id,"100003");
 assert.equal(match({...clue,names:[]})[0].id,"100004");
});

test("core name keeps product numbers and ignores avatar editions only at a boundary",()=>{
  for (const [input,key] of [
    ["PetalDrape2025_Fullset_v1.0.zip","petaldrape2025"],["Grow_up_Sailor_Tex_Ver.1.zip","growupsailor"],
    ["Classic_Sailor_Vol.2","classicsailorvol2"],["Snow_for_しなの_v2.0","snow"],
    ["MayaLand_Maya.zip","mayaland"],["Dress_Shinano",""]
  ]) assert.equal(coreName(input),key);
  const products=["【18アバター対応】Blanchir","しなの","『ソルト・ライン』 ‐ Salt Line【21アバター対応】"]
    .map((title,i)=>({title,shop:"shop",aliases:[],id:String(i+1)}));
  const primary="Blanchir_for_Shinano_v1.0.0";
  const c={primary,names:[primary,"しなの"],ids:[]};
  assert.equal(rank(products,c)[0].id,"1");
  assert.equal(rank(products,c)[0].confident,true);
  assert.equal(rank([...products,{...products[0],id:"4"}],c)[0].confident,false);
  assert.equal(rank(products,{names:["SaltLine"],ids:[]})[0].confident,true);
});

test("labeled product page outranks incidental README links but conflicts require review",()=>{
  const match=prepareMatcher(["Blanchir","Shinano","OtherCoat"].map((title,i)=>({title,id:String(i+1),shop:"",aliases:[]})));
  const c={names:["Shinano"],ids:[],dependency_ids:["2"],product_ids:["1"],readme_ids:["3"]};
  assert.equal(match(c)[0].id,"1");
  assert.equal(match(c)[0].confident,true);
  assert.equal(match({...c,product_ids:["1","3"]})[0].confident,false);
  assert.equal(match({...c,names:["OtherCoat"]})[0].confident,false);
  assert.equal(match({...c,product_ids:[]})[0].confident,false);
  assert.equal(match({...c,folder_id:"123456"})[0].id,"123456");
});

test("sale suffix cannot break a tie across shops",()=>{
  const match=prepareMatcher(["「輝夜」(Kaguya) Face Tracking Addon","輝夜/Kaguya - Face Tracking Add-on (20% Off)"]
    .map((title,i)=>({title,shop:"shop"+i,aliases:[],id:String(i+1)})));
  const hits=match({names:["輝夜／Kaguya - Face Tracking Add-on"],ids:[]});
  assert.equal(hits[0].score,hits[1].score);
  assert.ok(hits.every(h=>!h.confident));
});
