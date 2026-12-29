import { coreName, distinctive, normalize, type Candidate, type Clues } from "../booth-picker/boothMatch.ts";

import type { FileMatch } from "../batch-import/mapping";

export function baseName(path: string) {
  const file = path.split(/[\\/]/).at(-1)!.normalize("NFKC");
  const stem = file.replace(/\.(?:zip|7z|rar|unitypackage|fbx|vrm|blend|png|jpg|jpeg|psd|pdf|txt|md)$/i, "")
    .replace(/(?:[ _.-]+(?:v(?:er(?:sion)?)?\.?\d+(?:\.\d+)*|[248]k|textures?|materials?|patch|update|extras?|manual|readme|psd|fbx|base|main|docs?|差分|本体|贴图|补丁|说明书|テクスチャ|説明書))+$/iu, "");
  const key = normalize(stem);
  return distinctive(key) && key.length >= 4 && !/^(?:download|package|common|unitypackage|accessories|original|default|folder|boothdownload|version|readme|update|衣装セット)$/.test(key) ? key : "";
}

export function fileClues(path: string, clues: Clues, root?: string) {
  const key = baseName(path);
  const normalized = path.replaceAll("\\", "/");
  const prefix = root?.replaceAll("\\", "/").replace(/\/+$/, "") + "/";
  const leaf = normalized.split("/").at(-1)!;
  clues={...clues,primary:leaf};
  if (root && normalized.toLowerCase().startsWith(prefix.toLowerCase()) && normalized.slice(prefix.length).includes("/") &&
      /^(textures?|materials?|patch|update|extras?|manual|readme|psd|fbx|base|main|docs?|差分|本体|贴图|补丁|说明书|テクスチャ|説明書)([ _.-]+(?:v?\d+|[248]k))*\.[a-z0-9]+$/iu.test(leaf)) {
    const folder = normalized.split("/").at(-2)!;
    if (baseName(folder)) return { ...clues, names: [...clues.names, folder] };
  }
  return key ? { ...clues, names: [...clues.names, key] } : clues;
}

// Group local sources before consulting their strongest candidate. A weak
// substring hit on a zip must not split it from its extracted directory.
export function productSets(files: FileMatch[], independent?: ReadonlySet<string>) {
  const siblings=new Map<string,FileMatch[]>();
  files.forEach((file,i)=>{
    const leaf=file.path.split(/[\\/]/).at(-1)!;
    const parent=file.path.slice(0,-leaf.length).replaceAll("\\","/").toLowerCase();
    const stem=baseName(file.path);
    const core=stem && (coreName(leaf)||stem);
    const top=file.matches[0];
    const conflict=!top?.confident && file.matches.some(m=>m.score>=82);
    const key=!independent?.has(file.path) && core && core.length>=4 && !conflict ? JSON.stringify([parent,core]) : "single:"+i;
    const list=siblings.get(key)??[];
    list.push(file);
    siblings.set(key,list);
  });
  const grouped=new Map<string,FileMatch[]>();
  let count=0;
  function add(list:FileMatch[]) {
    const top=list[0].matches[0];
    const key=independent?.has(list[0].path) ? "meta:"+count++ : top?.confident ? "id:"+top.id : "review:"+count++;
    const group=grouped.get(key)??[];
    group.push(...list);
    grouped.set(key,group);
  }
  for(const list of siblings.values()){
    const ids=new Set(list.flatMap(f=>f.matches[0]?.confident?[f.matches[0].id]:[]));
    const disputed=list.some(f=>f.blocked?.some(id=>ids.has(id))) || ids.size>1 || (ids.size===1 && list.some(f=>
      !f.matches[0]?.confident && f.matches.some(m=>m.score>=61 && !ids.has(m.id))));
    if(disputed) {
      for(const file of list) add([file]);
    } else {
      list.sort((a,b)=>Number(!!b.matches[0]?.confident)-Number(!!a.matches[0]?.confident)
        || (b.matches[0]?.score??0)-(a.matches[0]?.score??0));
      add(list);
    }
  }
  return [...grouped.values()];
}

// Keep the per-file candidates intact so splitting a group restores each choice.
export function groupCandidates(files:FileMatch[]) {
  const blocked=new Set(files.flatMap(f=>f.blocked??[]));
  const choices=new Map<string,Candidate>();
  for(const file of files) for(const match of file.matches){
    if(!blocked.has(match.id) && !choices.has(match.id)) choices.set(match.id,match);
  }
  return [...choices.values()].slice(0,10);
}
