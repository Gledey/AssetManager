import {test} from "node:test";
import assert from "node:assert/strict";
import {keyword,searchNames,rerank} from "../src/extensions/name-search/nameSearch.ts";

test("send only reviewed product terms and exclude numbered folders",()=>{
  assert.equal(keyword("D:\\private\\Snow_Coat_for_Shinano_v2.zip"),"Snow Coat");
  assert.equal(keyword("D:\\private\\1234567 Blue Coat"),"");
  assert.equal(keyword("Snow2025_Fullset_v1.0.zip"),"Snow2025");
  assert.equal(keyword("docs/README.txt"),"");
  assert.equal(keyword("MYK Milltina.unitypackage"),"MYK Milltina");
});

test("only recheck pending terms and refuse malformed results",async()=>{
  const row={id:"12345",title:"Snow Coat",shop:"B",aliases:[]};
  let n=0;
  const result=await searchNames(["Snow Coat","Other"],async terms=>{
    if(n++) assert.deepEqual(terms,["Other"]);
    return {"Snow Coat":{state:"found",items:[row]},Other:{state:n===1?"pending":"empty",items:[]}};
  },()=>true,()=>{},0);
  assert.equal(rerank("Snow_Coat.zip",[],result)[0].confident,true);
  const conflict=[{id:"99",score:82}];
  assert.equal(rerank("Snow_Coat.zip",conflict,result),conflict);
  await assert.rejects(searchNames(["x"],async()=>({x:{state:"found",items:[{}]}}),()=>true,()=>{}));
});
