import type { Asset, Detail } from "../../core/api";
import { itemId } from "../../core/itemId.ts";

const norm=(s:string)=>s.normalize("NFKC").trim();
const number=String.raw`\d{1,3}(?:\.\d{1,4}){0,3}(?:[-_. ]?(?:alpha|beta|rc)[.-]?\d*)?`;
const valid=new RegExp("^("+number+")$","i");
const prefix=String.raw`(?:version|ver|v|バージョン|版本|版号)[\s.：:_-]*`;
const marker=new RegExp("(?<![a-z])"+prefix+"("+number+")(?![a-z0-9]|[.]\\d)","gi");
const dependency=/liltoon|modular[ _-]?avatar|vrc[ _-]?(?:sdk|fury)|poiyomi|unity\s*20\d{2}|sdk\s*v?\d|vrchat[ _-]?sdk|ndmf|physbone/i;

function parts(version:string){
  const v=norm(version).toLowerCase();
  if(!valid.test(v))return;
  const pre=v.match(/[-_. ]?(alpha|beta|rc)[.-]?(\d*)$/);
  const values=v.slice(0,pre?.index??v.length).split(".").map(Number);
  while(values.length<4)values.push(0);
  return [...values,pre?["alpha","beta","rc"].indexOf(pre[1]):3,Number(pre?.[2]||0)];
}
export function compare(a:string,b:string){
  const x=parts(a),y=parts(b);
  if(!x||!y)return;
  for(let i=0;i<x.length;i++)if(x[i]!==y[i])return Math.sign(x[i]-y[i]);
  return 0;
}

export function products<T extends Pick<Asset,"url">>(assets:T[]){
  const byId=new Map<string,T[]>();
  for(const a of assets){
    const id=itemId(a.url);
    if(!id)continue;
    if(!byId.has(id))byId.set(id,[]);
    byId.get(id)!.push(a);
  }
  return byId;
}

type Evidence={version:string;source:string};
export type Local=ReturnType<typeof localVersions>;
export function localVersions(rows:Pick<Detail,"version"|"items"|"rel_path">[]){
  const evidence:Evidence[]=[];
  let registered=false,fromFile=false;
  for(const row of rows){
    const meta=norm(row.version).replace(new RegExp("^"+prefix,"i"),"");
    if(valid.test(meta)){
      registered=true;
      evidence.push({version:meta,source:row.rel_path+" · 已登记"});
    }
    for(const item of row.items){
      const name=norm(item.name);
      if(dependency.test(name) || (!item.is_dir && !/\.(?:zip|rar|7z|unitypackage|fbx|vrm|blend)$/i.test(name)))continue;
      const base=name.replace(/\.(?:zip|rar|7z|unitypackage|fbx|vrm|blend)$/i,"");
      const normalized=base.replace(/((?:v(?:er(?:sion)?)?)[. _-]*\d{1,3})(?:[_-]\d{1,3}){1,3}(?!\d)/gi,
        value=>value.replace(/(?<=\d)[_-](?=\d)/g,"."));
      const versions=Array.from(normalized.matchAll(marker),m=>m[1]);
      const suffix=base.match(/[ _-](\d{1,2}\.\d{1,4}(?:\.\d+)?)$/);
      if(!versions.length && suffix)versions.push(suffix[1]);
      if(versions.length)fromFile=true;
      for(const version of versions)evidence.push({version,source:row.rel_path+"/"+item.name});
    }
  }
  const versions:string[]=[];
  for(const {version} of evidence)if(!versions.some(v=>compare(v,version)===0))versions.push(version);
  versions.sort((a,b)=>compare(b,a)??0);
  return {value:versions[0]??"",versions,registered,fromFile,conflict:versions.length>1,evidence};
}

export type ReleasePage={title:string;sections:{heading:string;body:string}[]};
type Release={version:string;source:string;text:string;clear:boolean};
export type Notes={history:Release[];dateOnly:string};
const logHeading=/更新(?:履歴|内容|记录|日誌|日志|情報|历史)?|変更履歴|アップデート|修正履歴|改訂履歴|履歴|アップデ|change\s*log|release notes?|update(?:s|\s*log|\s*history)?|version history/i;
const dates=/(?:19|20)\d{2}\s*[.,/年-]\s*\d{1,2}\s*[.,/月-]\s*\d{1,2}日?|\b\d{1,2}[./-]\d{1,2}[./-](?:19|20)\d{2}\b/g;
const skip=/対応バージョン|対応環境|必須|以上|以下|未満|以前|より前|予定|近日|推奨|前提|将来|準備中|動作確認|要求|需要|即将|require|minimum|compatible|support(?:ed|s)?\s+v|coming soon|\bSDK\b|shader|シェーダ|avatar version|模型版本|https?:\/\//i;
const variant=/[①-⑳]|専用|ちゃん用|[ァ-ヴー]用|向け|(?:release\s*)?v[\d.]+\s*\([a-z][a-z, &]+\)|対応追加|版のみ|\bdlc\d*\b|各種|限定版|individual|variant|for\s+\w+/i;
const bare=/(?<![\d.])\d{1,2}\.\d{1,3}(?:\.\d{1,3}){0,2}(?![\d.]|\s*(?:[kmg]b|cm|mm|mb|%|倍|円|秒|m\b))/gi;

export function releaseNotes(page:ReleasePage):Notes {
  const history:Release[]=[];
  let dateOnly="";
  const sections=page.sections.filter(s=>logHeading.test(s.heading));
  function read(raw:string,source:string,context:"title"|"log"|"inline",next:string){
    const line=norm(raw);
    if(!line || line.length>400 || skip.test(line))return;
    const clean=line.replace(dates," ").trim();
    if(!clean)return;
    const markers=Array.from(clean.matchAll(marker));
    const hits=markers.length ? markers : Array.from(clean.matchAll(bare));
    for(const hit of hits){
      const version=hit[1]??hit[0];
      if(!parts(version))continue;
      const before=clean.slice(0,hit.index).trim();
      if(dependency.test(before) || /(?:\bAMS|VRChat|Unity|SDK|バージョン指定)$/i.test(before))continue;
      const standalone=!/[\p{L}\p{N}]/u.test(before.replace(/release|update|更新|アップデート/ig,""));
      if(!markers.length && !standalone && (version.split(".").length<3 || before.length>42))continue;
      const named=before.length>=2 && page.title.toLowerCase().includes(before.replace(/[_\s-]+$/,"").toLowerCase());
      const clear=(context==="title"?!!markers.length:standalone || named) &&
        (markers.length>0 || (standalone && version.split(".").length>=3)) &&
        hits.length===1 && !variant.test(line+" "+source) && !/(?:版prefab|版[:：]|版のみ|対応を追加)/i.test(next) && !/(alpha|beta|rc|[αβ])/i.test(version) &&
        !(context!=="title" && sections.length>1) && !dependency.test(clean);
      const text=(line+(next && !logHeading.test(next) && !next.match(dates) && !/https?:/i.test(next)?" · "+next:"")).slice(0,210);
      history.push({version,source,text,clear});
    }
  }
  read(page.title,"商品标题","title","");
  for(const {heading,body} of page.sections){
    const log=logHeading.test(heading);
    let inline=false;
    const lines=[heading,...body.split(/\r?\n/)].map(norm).filter(Boolean);
    for(let i=0;i<lines.length;i++){
      const line=lines[i];
      if(line.length<=60 && logHeading.test(line))inline=true;
      else if(/^(?:[【■◆●\s-]*)?(?:利用規約|仕様|注意事項|免責|導入方法|必要環境|内容物|terms|requirements)/i.test(line))inline=false;
      if(!log && !inline && !/最新版|latest version|リリース|发布版本/i.test(line))continue;
      if(line.match(dates) && !dateOnly)dateOnly=line.slice(0,100);
      read(line,heading.slice(0,60)||"商品说明",log?"log":"inline",lines[i+1]??"");
    }
  }
  history.sort((a,b)=>(compare(b.version,a.version)??0)||Number(b.clear)-Number(a.clear));
  const byVersion=new Map<string,Release>();
  for(const entry of history)if(!byVersion.has(entry.version))byVersion.set(entry.version,entry);
  return {history:[...byVersion.values()].slice(0,20),dateOnly};
}

export const labels={new:"明确新版",possible:"疑似更新",current:"未发现更高版本",unknown:"信息不足",failed:"检查失败",pending:"未检查"};
export type Status=keyof typeof labels;
export function assess(local:Local,notes:Notes):{status:Status;latest?:Release;reason:string}{
  const latest=notes.history[0];
  if(!latest)return {status:"unknown",reason:notes.dateOnly?"更新日志有日期，未找到可比较的版本号":"未找到公开版本号"};
  if(!local.value)return {status:"unknown",latest,reason:"缺少可比较的本地版本"};
  const diff=compare(latest.version,local.value);
  if(diff===undefined)return {status:"unknown",latest,reason:"版本格式无法比较"};
  if(diff<=0)return {status:"current",latest,reason:diff===0?"本地已有相同版本":"本地最高版本高于公开线索"};
  if(local.conflict)return {status:"possible",latest,reason:"本地有多套版本或登记不一致，需核对款式"};
  if(!latest.clear)return {status:"possible",latest,reason:"可能只涉及特定款式、依赖或预发布版本"};
  if(!local.registered || !local.fromFile)return {status:"possible",latest,reason:"本地版本仅有单一来源"};
  return {status:"new",latest,reason:"公开版本号高于本地登记和文件版本"};
}
