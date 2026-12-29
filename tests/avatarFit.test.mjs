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
