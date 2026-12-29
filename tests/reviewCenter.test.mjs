import test from "node:test";
import assert from "node:assert/strict";
import * as sets from "../src/extensions/booth-batch/productSets.ts";
import {alreadyManaged} from "../src/extensions/batch-import/mapping.ts";
import {prepareMatcher} from "../src/extensions/booth-picker/boothMatch.ts";
import {rerank} from "../src/extensions/name-search/nameSearch.ts";
import {adoptionRows,libraryPlan} from "../src/extensions/booth-adopt/libraryPlan.ts";

const product={id:"12345",title:"CrystalCoat",shop:"Shop",aliases:[]};
const match=prepareMatcher([product]);
const file=(avatar,blocked=[])=>{
  const path="CrystalCoat_"+avatar+".zip";
  const clues=sets.fileClues(path,{ids:[],names:[path],dependency_ids:blocked});
  return {path,matches:match(clues),blocked,version:""};
};
test("a sibling cannot reintroduce a blocked dependency, including after online reranking",()=>{
  const a=file("Shinano"), b=file("Maya",["12345"]);
  assert.equal(a.matches[0].confident,true);
  assert.deepEqual(b.matches,[]);
  assert.equal(sets.productSets([a,b]).length,2);
  assert.equal(sets.groupCandidates([a,b]).length,0);
  assert.equal(sets.productSets([{...a,matches:[]},b]).length,1);
});
test("a low-confidence first candidate in the library still requires review",()=>{
  const known=new Set(["12345"]);
  const top=file("Shinano").matches[0];
  assert.equal(alreadyManaged?.({...top,confident:false},known),false);
  assert.equal(alreadyManaged(top,known),true);
});

test("a resolved placeholder can be confirmed in the library without a manual link",()=>{
  const path="CrystalCoat";
  const clues={names:[path],ids:[],readme_ids:["12345"]};
  const prior=prepareMatcher([])(clues);
  const hits=rerank(path,prior,new Map([[path,[product]]]),clues);
  assert.equal(hits[0].title,product.title);
  assert.equal(hits[0].score,93);
  const plan=libraryPlan([{rel_path:path,is_dir:true}],[hits],new Set());
  assert.deepEqual(adoptionRows(plan),[{path,id:"12345"}]);
});
test("explicit placeholder conflicts do not become automatic on refresh",()=>{
  const path="CrystalCoat";
  const c={names:[path],ids:["12345","45678"]};
  const old=prepareMatcher([])(c);
  const next=rerank(path,old,new Map([[path,[product]]]),c);
  assert.equal(next.find(p=>p.id==="12345").title,product.title);
  assert.ok(next.every(p=>!p.confident));
});
