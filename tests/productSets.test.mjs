import { test } from "node:test";
import assert from "node:assert/strict";
import { groupCandidates, productSets, fileClues } from "../src/extensions/booth-batch/productSets.ts";
import { prepareMatcher } from "../src/extensions/booth-picker/boothMatch.ts";

test("different avatar editions with one shared title are reviewed once, not auto-approved", () => {
  const match = prepareMatcher([{id:"77", title:"SnowDress", shop:"", aliases:[]}]);
  const sets = productSets(["SnowDress_Moe.zip","SnowDress_Manuka.zip"].map(path =>
    ({path,version:"",matches:match({names:[path],ids:[]})})));
  assert.equal(sets.length,1);
  assert.equal(sets[0][0].matches[0].confident,false);
});

test("generic add-ons inherit only their own product directory inside the scan", () => {
  const match = prepareMatcher(["SnowDress", "MoonCoat"].map((title,i) =>
    ({id:String(i+1),title,shop:"",aliases:[]})));
  const files = ["SnowDress","MoonCoat"].flatMap(folder =>
    ["Base.zip","Textures.zip","Patch_v2.zip"].map(name => {
      const path = "D:/root/" + folder + "/" + name;
      return {path, version:"",matches:match(fileClues(path,{names:[name],ids:[]},"D:/root"))};
    }));
  const sets = productSets(files);
  assert.deepEqual(sets.map(g => g.length),[3,3]);
  assert.equal(sets[0][0].matches[0].id,"1");
  assert.equal(sets[1][0].matches[0].id,"2");
  assert.deepEqual(fileClues("D:/SnowDress/Base.zip",{names:[],ids:[]},"D:/SnowDress").names,[]);
});

test("4000 files group into 1000 products without cross-product merges", () => {
  const products = Array.from({length: 4000}, (_, i) => ({
    id:String(5000000+i), title:"Coat" + i.toString(36).padStart(4,"0") + "Style", aliases:[], shop:"Studio"
  }));
  const match = prepareMatcher(products);
  const files = products.slice(0,1000).flatMap(p =>
    ["_v1.zip","_v2.zip","_Textures.zip","_Patch.7z"].map(suffix => {
      const path = p.title + suffix;
      return {path, version:"", matches:match(fileClues(path,{names:[path],ids:[]}))};
    }));
  const sets = productSets(files);
  assert.equal(sets.length,1000);
  sets.forEach((group,i) => {
    assert.equal(group.length,4);
    assert.ok(group.every(f => f.matches[0]?.confident && f.matches[0].id === products[i].id));
  });
});

test("unknown sibling sets stay local and conflicting IDs stay separate", () => {
  const unknown = path => ({path,version:"",matches:[]});
  const files = ["a/FloralPack_v1.zip","a/FloralPack_Patch.zip","b/FloralPack_v2.zip","a/Textures.zip","a/Base.zip"].map(unknown);
  assert.equal(productSets(files).length,4);
  const match = prepareMatcher([]);
  const linked = files.slice(0,2).map((f,i)=>({...f,matches:match({names:[], ids:[String(i+1)]})}));
  assert.equal(productSets(linked).length,2);
});

test("group archive, folder and companion files despite noisy weak candidates",()=>{
  const row=(path,id,score)=>({path,matches:id?[{id,score,confident:score>=85}]:[],version:""});
  const zip=row("a/StarCoat_Shinano.zip","11",42);
  const folder=row("a/StarCoat_for_Shinano_v1.0","22",105);
  const texture=row("a/StarCoat_Tex_Ver.1.zip");
  const sets=productSets([zip,folder,texture,row("b/StarCoat.zip")]);
  assert.equal(sets.length,2);
  assert.equal(sets[0].length,3);
  assert.deepEqual(groupCandidates(sets[0]).map(m=>m.id),["22","11"]);
  assert.equal(zip.matches[0].id,"11");
  assert.equal(productSets([zip,folder,row("a/StarCoat.zip","33",105)]).length,3);
  assert.equal(productSets([folder,row("a/StarCoat.zip","33",82)]).length,2);
  assert.equal(productSets([folder,row("a/StarCoat.zip","33",78)]).length,2);
  assert.equal(productSets([row("a/StarCoat2025.zip"),row("a/StarCoat2026.zip")]).length,2);
});

test("archive names can suggest but never auto approve a match alone",()=>{
  const match=prepareMatcher([{id:"12345",title:"StarCoat",aliases:[],shop:"shop"}]);
  const result=match({names:["download.zip"],ids:[],archive_names:["StarCoat.prefab"]});
  assert.equal(result[0].id,"12345");
  assert.equal(result[0].confident,false);
});
