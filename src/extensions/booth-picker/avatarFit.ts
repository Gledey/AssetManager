import type { FileHints } from "./api";
import type { Asset } from "../../core/api";

export const roles = {
  Shinano:["しなの","シナノ"], Manuka:["マヌカ"], Moe:["萌"], Maya:["舞夜"], Kikyo:["桔梗","Kikyou"],
  Milltina:["ミルティナ","Miltina"], Airi:["愛莉"], Chocolat:["ショコラ"], Sio:["しお","シオ"],
  Chiffon:["シフォン"], Rurune:["ルルネ","Lulune"], Lime:["ライム"], Milfy:["ミルフィ"],
  Selestia:["セレスティア","Celestia"], Shinra:["森羅"], Mizuki:["瑞希"], Eku:["エク"],
  Lumina:["ルミナ"], Plum:["プラム"], Ramune:["ラムネ"], Mayo:["まよ","マヨ"], Ichigo:["イチゴ"],
  Kaguya:["輝夜","かぐや"], Kumaly:["クマリ"], Kipfel:["キプフェル"], Lasyusha:["ラシューシャ"],
  Mao:["真央"], Misaki:["海咲"], Mamehinata:["まめひなた"], Mafuyu:["真冬"], Karin:["カリン"],
  Salt:["ソルト"], Komano:["狛乃"], Inaba:["イナバ"], Minase:["水瀬"], Rindo:["竜胆"],
  Grus:["グルス"], Yugi:["幽狐"], Kuronatu:["くろなつ"], Rusk:["ラスク"], Leefa:["リーファ"],
  Lapwing:["ラプウィング"], Renée:["ルネ","Renee"], Mizumizu:["みずみず"],
};
export type Role = keyof typeof roles;
export const roleList = Object.keys(roles) as Role[];
export const states = {local:"本地有适配文件",listed:"商品标注支持",universal:"通用素材",unknown:"未知",unsupported:"不适配"};
export type Fit = keyof typeof states;
export const purposes = {
  install:"安装包与模型", texture:"材质与贴图", source:"可编辑源文件", docs:"说明与许可",
  motion:"动画与控制器", media:"音频与视频", archive:"其他压缩包", other:"其他文件"
};
export type Purpose = keyof typeof purposes;

const normalize=(text:string)=>text.normalize("NFKC").toLowerCase();
const aliases = new Map(roleList.flatMap(role=>[role,...roles[role]].map(alias=>[normalize(alias),role] as const)));
const names = new RegExp([...aliases.keys()].sort((a,b)=>b.length-a.length).map(alias=>{
  if (/^[a-zé]+$/.test(alias)) return "(?<![a-z])"+alias+"(?![a-z])";
  return "(?<![\\p{L}])"+alias+"(?=対応|用|版|専用|适配|[^\\p{L}]|$)";
}).join("|"),"gu");

export function roleNames(value:string):Role[] {
  const text=normalize(value.replace(/\b[Ff]or(?=[A-Z])|(?<=[_-])[Ff]or(?=[A-Z])/g," ")).replace(/(?:対応|対象|适配|支持)(?=[\p{L}])/gu," ");
  return [...new Set(Array.from(text.matchAll(names),m=>aliases.get(m[0])!))];
}

const installer=/\.(unitypackage|unity|prefab|fbx|vrm|vrca)$/i;
const archive=/\.(zip|7z|rar|tar|gz)$/i;
const source=/\.(psd|psb|clip|kra|ai|blend\d*|spp|xcf)$/i;
const image=/\.(png|jpe?g|tga|webp|bmp|tiff?|exr|mat|sbsar|svg|gif)$/i;
const doc=/\.(txt|md|pdf|docx?|rtf|url|html?)$/i;
const token=(s:string,pattern:RegExp)=>pattern.test(normalize(s).replace(/[._/\\-]+/g," "));
function purpose(path:string):Purpose {
  if (/\.(anim|controller|overridecontroller|vmd|bvh)$/i.test(path)) return "motion";
  if (doc.test(path) || /(?:^|\/)(?:licen[cs]e|readme|notice|copying)(?:[-_.][^/]*)?$/i.test(path) && !archive.test(path)) return "docs";
  if (source.test(path)) return "source";
  if (image.test(path)) return "texture";
  if (/\.(ogg|wav|mp3|flac|m4a|mov|mp4|avi|webm)$/i.test(path)) return "media";
  if (!archive.test(path) && !installer.test(path)) return "other";
  const leaf=path.split(/[\\/]/).at(-1)!;
  if (token(leaf,/\b(readme|manual|license)\b|説明書|利用規約|说明书/)) return "docs";
  if (token(leaf,/\b(psd|psb|blend|clip)\b/)) return "source";
  if (token(leaf,/\b(materials?(?:\s*pack(?:age)?)?|texture[s]?|tex|mat|png)\b|テクスチャ|マテリアル|贴图|材质/)) return "texture";
  return installer.test(path) ? "install" : "archive";
}

export function classify(file:FileHints):Purpose {
  const outer=purpose(file.path);
  if (outer!=="archive") return outer;
  const kinds=new Set(file.members.map(purpose));
  for (const key of ["install","source","texture","media"] as const) if(kinds.has(key)) return key;
  if(kinds.size===1 && kinds.has("docs")) return "docs";
  return "archive";
}

const negative=/非対応|未対応|対応外|不支持|不适配|未适配|unsupported|not\s+(?:compatible|supported)|incompatible|非互換/i;
const general=/全(?:ての)?アバター対応|アバター不問|全角色通用|全素体通用|全アバター共通|\b(?:all avatars|universal avatar)\b/i;
const positive=/対応|適用|支持|适配|compatible|supports?/i;
export function analyze(asset:Pick<Asset,"name"|"tags">,input:FileHints[]) {
  const listed=new Map<Role,string>();
  let universal=false;
  function mention(text:string,source:string) {
    if(negative.test(text)) return;
    if(general.test(text)) universal=true;
    for (const role of roleNames(text)) if(!listed.has(role)) listed.set(role,source);
  }
  for(const tag of asset.tags) mention(tag,"标签 · "+tag);
  if(positive.test(asset.name) || /(?:用|専用|for\s)/i.test(asset.name)) mention(asset.name,"商品标题");
  const local=new Map<Role,string>();
  const files=input.map(file=>{
    const kind=classify(file);
    for(const note of file.notes) if(positive.test(note)) mention(note,"说明 · "+file.path);
    const evidence=new Map<Role,string>();
    if(kind==="install"){
      for(const path of [file.path,...file.members.filter(m=>purpose(m)==="install")]){
        if(negative.test(path)) continue;
        for(const role of roleNames(path)) {
          if(!evidence.has(role)) evidence.set(role,path);
          if(!local.has(role)) local.set(role,file.path);
        }
      }
    }
    const version=file.path.match(/(?:^|[^a-z])v(?:er(?:sion)?)?[._ -]?(\d+(?:[._]\d+){0,3})(?!\d)/i)?.[1].replaceAll("_",".");
    const hints=kind==="archive" && !negative.test(file.path) ? roleNames(file.path) : [];
    return {path:file.path,kind,evidence,version,hints};
  });
  return {files,listed,local,universal};
}
export type Profile=ReturnType<typeof analyze>;
export function fit(profile:Profile,role:Role,manual?:Fit):Fit {
  if(manual) return manual;
  if(profile.local.has(role)) return "local";
  if(profile.listed.has(role)) return "listed";
  return profile.universal ? "universal" : "unknown";
}

export function prioritize(profile:Profile,role?:Role) {
  const kinds=Object.keys(purposes);
  const rank=(file:Profile["files"][number])=>
    role && file.evidence.has(role) ? -2 : role && file.hints.includes(role) ? -1 : kinds.indexOf(file.kind);
  return [...profile.files].sort((a,b)=>rank(a)-rank(b));
}
