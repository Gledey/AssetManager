import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const script = readFileSync(new URL("../src-tauri/src/download_library.js", import.meta.url), "utf8");
function extract(url, cards=[], next=[], message="") {
  const main={innerText:message,querySelectorAll:()=>cards};
  const document={
    readyState:"complete", body:main,
    querySelector:s=>s.includes("main")?main:null,
    querySelectorAll:s=>s.includes("page=")?next.map(href=>({href})):[],
  };
  return JSON.parse(JSON.stringify(vm.runInNewContext(script,{location:new URL(url),URL,document})));
}
function card(href){
  const a={href,textContent:"Item"};
  return {querySelectorAll:()=>[a],querySelector:s=>s.includes("shop-name")?{textContent:"Store"}:null,
    closest:()=>null,getAttribute:()=>null,matches:()=>false};
}
const base="https://accounts.booth.pm/library";
test("only unfiltered official library pages expose product data",()=>{
 for (const url of [base+"?q=one",base+"/gifts","https://booth.pm/library","https://accounts.booth.pm.evil.invalid/library","https://accounts.pixiv.net/login"]){
   assert.equal(extract(url,[card("https://booth.pm/items/1")]).state,"login");
 }
});
test("strip unrelated links, query parameters, download tokens and arbitrary domains",()=>{
 const good="https://store.booth.pm/ja/items/123?private=yes";
 const out=extract(base,[card(good),card("https://booth.pm.invalid/items/4"),card("https://booth.pm/download/555")],[base+"?page=2"]);
 assert.deepEqual(out,{state:"page",page:1,more:true,missing:2,items:[{id:"123",title:"Item",shop:"Store"}]});
 assert.equal(extract(base+"?page=4",[card(good)],[base+"?page=3"]).more,false);
});
test("an unknown layout or a rate limit never masquerades as a complete empty page",()=>{
 assert.notEqual(extract(base).state,"page");
 assert.equal(extract(base,[],[],"429 Too Many Requests").state,"blocked");
});
