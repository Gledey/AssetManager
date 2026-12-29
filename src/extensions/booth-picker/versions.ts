import type { Asset, Detail } from "../../core/api";
import { itemId } from "../../core/itemId.ts";

const norm=(s:string)=>s.normalize("NFKC").trim();
const number=String.raw`\d{1,3}(?:\.\d{1,4}){0,3}(?:[-_. ]?(?:alpha|beta|rc)\d*)?`;
const valid=new RegExp("^("+number+")$","i");
const prefix=String.raw`(?:version|ver|v|バージョン|版本|版号)[\s.：:_-]*`;
const marker=new RegExp("(?<![a-z])"+prefix+"("+number+")(?![a-z0-9]|[.]\\d)","gi");
const dependency=/liltoon|modular[ _-]?avatar|vrc[ _-]?(?:sdk|fury)|poiyomi|unity\s*20\d{2}|sdk\s*v?\d|vrchat[ _-]?sdk|ndmf|physbone/i;

function parts(version:string){
  const v=norm(version).toLowerCase();
  if(!valid.test(v))return;
  const pre=v.match(/[-_. ]?(alpha|beta|rc)(\d*)$/);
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
  let registered=false;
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
      const versions=Array.from(base.matchAll(marker),m=>m[1]);
      const suffix=base.match(/[ _-](\d{1,2}\.\d{1,4}(?:\.\d+)?)$/);
      if(!versions.length && suffix)versions.push(suffix[1]);
      for(const version of versions)evidence.push({version,source:row.rel_path+"/"+item.name});
    }
  }
  const versions:string[]=[];
  for(const {version} of evidence)if(!versions.some(v=>compare(v,version)===0))versions.push(version);
  versions.sort((a,b)=>compare(b,a)??0);
  return {value:versions[0]??"",versions,registered,conflict:versions.length>1,evidence};
}
