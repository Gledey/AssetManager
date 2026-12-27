import test from "node:test";
import assert from "node:assert/strict";
import {recordFeedback,readFeedback,feedbackKey,storeFeedback} from "../src/extensions/booth-picker/recognitionFeedback.ts";
import {prepareMatcher} from "../src/extensions/booth-picker/boothMatch.ts";
import {rerank} from "../src/extensions/name-search/nameSearch.ts";

test("explicit feedback transfers across avatar editions only within one library",()=>{
  const memory=new Map();
  globalThis.localStorage={getItem:k=>memory.get(k),setItem:(k,v)=>memory.set(k,v)};
  const path="Other/CrystalCoat_Shinano_v1.0.zip";
  const next="CrystalCoat_Maya_v2.zip";
  const clue={names:[next],primary:next,ids:[]};
  const rows=[{id:"12345",title:"雪衣装",shop:"shop",aliases:[]}];
  const match=prepareMatcher(rows);
  assert.equal(feedbackKey("1234567 Coat"),"");
  assert.equal(feedbackKey(path),"crystalcoat");
  const learned=recordFeedback("one",path,"12345",true);
  assert.equal(match(clue,learned)[0].confident,true);
  assert.equal(match({...clue,folder_id:"22222"},learned)[0].id,"22222");
  assert.deepEqual(readFeedback("two"),[]);
  assert.throws(()=>recordFeedback("one",next,"22222",true),/不同关联/);
  const rejected=recordFeedback("one",next,"12345",false);
  assert.equal(match(clue,rejected).length,0);
  assert.equal(rerank(next,[],new Map([["CrystalCoat",rows]]),clue,rejected).length,0);
  storeFeedback("one",[]);
  assert.deepEqual(readFeedback("one"),[]);
  const conflict=prepareMatcher([...rows,{...rows[0],title:"CrystalCoat",id:"22222"}]);
  assert.equal(conflict(clue,learned)[0].confident,false);
});

test("delimited bilingual titles and corroborated archive version names",()=>{
  const match=prepareMatcher(["アウター -Snow Coat-","Blue Jacket"].map((title,i)=>({id:String(i+1),title,aliases:[],shop:"Shop"})));
  const primary="blue-jacket_0_1_1.zip";
  const c={primary,names:[primary],ids:[]};
  assert.equal(match({...c,archive_names:["blue-jacket_0.1.1.unitypackage"]})[0].confident,true);
  assert.notEqual(match({...c,archive_names:["SomethingElse.unitypackage"]})[0]?.confident,true);
  assert.equal(match({names:["SnowCoat"],ids:[]})[0].confident,true);
});
