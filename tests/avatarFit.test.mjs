import assert from "node:assert/strict";
import test from "node:test";
import { analyze, fit, classify, roleNames, prioritize } from "../src/extensions/booth-picker/avatarFit.ts";

const file=(path,members=[],notes=[])=>({path,members,notes});
const profile=(files,tags=[],name="Dress")=>analyze({name,tags},files);
test("a listing for several avatars does not prove all packages are on disk",()=>{
  const p=profile([file("Dress_Shinano_v1.3.unitypackage"),file("Maya.png")],["しなの","マヌカ","舞夜"]);
  assert.equal(fit(p,"Shinano"),"local");
  assert.equal(fit(p,"Manuka"),"listed");
  assert.equal(fit(p,"Maya"),"listed");
  assert.equal(fit(p,"Moe"),"unknown");
  assert.equal(p.files[0].version,"1.3");
});
test("bounded aliases distinguish Mayo, Maya, common words and short CJK names",()=>{
  assert.deepEqual(roleNames("at2am_Mizuki＆Rurune&Kaguya_v2"),["Mizuki","Rurune","Kaguya"]);
  assert.deepEqual(roleNames("Mayo_ＭＡＮＵＫＡ.zip"),["Mayo","Manuka"]);
  assert.deepEqual(roleNames("Mayan_Limelight_萌新_萌え"),[]);
  assert.deepEqual(roleNames("【萌対応】桔梗用"),["Moe","Kikyo"]);
});
test("archive paths and folders match installers, never docs or a material-only package",()=>{
  const p=profile([file("Full.zip",["Manuka/Dress.unitypackage","Maya.png"]),
    file("Shinano/衣装.fbx"),file("Kikyo_Tex.zip",["Kikyo.png"]),file("Moe_Material.unitypackage"),
    file("Airi.zip",["README.md"]), file("Guide.txt",[],["対応アバター: 舞夜","しなの非対応"] )]);
  assert.equal(fit(p,"Manuka"),"local");
  assert.equal(fit(p,"Shinano"),"local");
  assert.equal(fit(p,"Maya"),"listed");
  for (const role of ["Kikyo","Moe","Airi"]) assert.equal(fit(p,role),"unknown");
});
test("conflicting and negative support mentions do not infer affirmative support",()=>{
  const p=profile([file("README.md",[],["Not supported: Maya","未対応 萌"])],[],"【マヌカ非対応】Dress");
  for (const name of ["Maya","Moe","Manuka"]) assert.equal(fit(p,name),"unknown");
  assert.equal(fit(profile([],["全アバター対応"]),"Maya"),"universal");
  assert.equal(fit(p,"Moe","unsupported"),"unsupported");
  assert.equal(fit(profile([file("Moe.prefab")]),"Moe","unsupported"),"unsupported");
});
test("file purposes and selected-role priority preserve every original path",()=>{
  const paths=["Material_Package.zip","ReadMe.pdf","Skin.psd","Dress.unitypackage","Maya.prefab","foo.wav","texture.png","x.unknown"];
  assert.deepEqual(paths.map(path=>classify(file(path))),["texture","docs","source","install","install","media","texture","other"]);
  const p=profile(paths.map(path=>file(path)));
  const list=prioritize(p,"Maya");
  assert.equal(list[0].path,"Maya.prefab");
  assert.deepEqual(list.map(f=>f.path).sort(),paths.slice().sort());
  assert.equal(p.files[0].path,paths[0]);
});
test("common download spellings and Unix license filenames are recognized",()=>{
  assert.deepEqual(roleNames("Costume_ForManuka_v1"),["Manuka"]);
  assert.equal(classify(file("plugins/vendor/LICENSE-APACHE")),"docs");
  assert.equal(classify(file("Face.anim")),"motion");
  assert.equal(classify(file("Coat.blend1")),"source");
});
test("unreadable archives stay unverified but can be located by name",()=>{
  const p=profile([file("Plain.zip"),file("Coat_Maya.zip")]);
  assert.equal(fit(p,"Maya"),"unknown");
  assert.equal(prioritize(p,"Maya")[0].path,"Coat_Maya.zip");
});

import { AvatarIndex } from "../src/extensions/booth-picker/avatarIndex.ts";
const asset={rel_path:"A",name:"A",url:"https://booth.pm/items/12345",tags:["しなの"]};
const scan={library_root:"fixture",assets:[asset,{...asset,rel_path:"B",tags:[]}]};
const memory=()=>{const map=new Map();return {getItem:key=>map.get(key),setItem:(key,value)=>map.set(key,value)}};
test("filter and manual correction respect the library, asset and selected role",()=>{
  const db=memory();
  const index=new AvatarIndex(scan,db);
  index.select("Shinano");
  assert.ok(index.accepts(asset));
  assert.ok(!index.accepts(scan.assets[1]));
  index.correct(asset,"Shinano","unsupported");
  assert.ok(!index.accepts(asset));
  index.filter="unsupported";
  assert.ok(index.accepts(asset));
  const copy=new AvatarIndex(scan,db);
  assert.equal(copy.state(asset,"Shinano"),"unsupported");
  assert.equal(copy.state(asset,"Maya"),"unknown");
  assert.equal(new AvatarIndex({...scan,library_root:"other"},db).state(asset,"Shinano"),"listed");
  copy.correct(asset,"Shinano",undefined);
  assert.equal(copy.state(asset,"Shinano"),"listed");
});
test("a cancelled inspection cannot publish a late result or start another source",async()=>{
  const index=new AvatarIndex(scan,memory());
  const seen=[];
  await index.scanAll(async(_,path)=>{
    seen.push(path);
    index.stop();
    return {files:[file("Shinano.unitypackage")],partial:false};
  });
  assert.deepEqual(seen,["A"]);
  assert.equal(index.state(asset,"Shinano"),"listed");
  assert.equal(index.running,false);
});
test("a failed asset does not suppress successful matches and retry keeps completed work",async()=>{
  const index=new AvatarIndex(scan,memory());
  await index.scanAll(async(_,path)=>{
    if(path==="A") throw Error("missing");
    return {files:[file("Shinano.unitypackage")],partial:false};
  });
  assert.equal(index.state(scan.assets[1],"Shinano"),"local");
  const seen=[];
  await index.scanAll(async(_,path)=>{seen.push(path);return {files:[],partial:false};});
  assert.deepEqual(seen,["A"]);
  assert.equal(index.errors.size,0);
});