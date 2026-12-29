import test from "node:test";
import assert from "node:assert/strict";
import { analyze, bytes } from "../src/extensions/disk-analysis/model.ts";
const entry=(path,allocated=4096,extra={})=>({path,allocated,size:100,links:1,protected:false,aliases:[],...extra});
const make=(files,groups=[],products={})=>analyze({files,groups,products,skipped:0});
test("count independent extra copies, avoid claiming linked and protected savings",()=>{
 const view=make([entry("a.png"),entry("b.png"),entry("c.png",8192),
    entry("_cover.png",4096,{protected:true}),entry("b/_cover.png",4096,{protected:true}),
    entry("multi",4096,{links:2,aliases:["other"]}),entry("copy")],[[0,1,2],[3,4],[5,6]]);
 assert.equal(view.duplicates,4);assert.equal(view.logical,400);
 assert.equal(view.savings,12288);
 assert.equal(view.exact[0].savings,8192);assert.equal(view.exact[2].savings,0);
 assert.equal(view.links,1);assert.equal(view.total,700);
 assert.equal(view.allocated,32768);
 assert.equal(bytes(1073741824),"1.00 GiB");
});
test("related paths never increase exact savings and unrelated versions are isolated",()=>{
 const v=make([entry("a/set.zip"),entry("a/set/x.png"),entry("a/Boot_v1.2.unitypackage"),
 entry("a/Boot_v1.3.unitypackage"),entry("b/Boot_v2.unitypackage")],[],{a:"123",b:"123"});
 assert.equal(v.savings,0);
 assert.deepEqual(v.related.map(g=>g.kind).sort(),["不同版本","压缩包与目录","重复商品"].sort());
 assert.equal(v.related.find(g=>g.kind==="不同版本").paths.length,2);
});
test("empty entries are separate, dependencies tagged, groups can be reviewed individually",()=>{
 const v=make([entry("a/lilToon.unitypackage"),entry("b/lilToon.unitypackage"),entry("empty",0,{size:0})],[[0,1]]);
 assert.equal(v.empty,1);assert.equal(v.exact[0].kind,"公共依赖");
 assert.equal(v.exact[0].cross,true);assert.equal(v.exact[0].entries.length,2);
});
