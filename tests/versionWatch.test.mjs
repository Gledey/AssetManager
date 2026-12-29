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
