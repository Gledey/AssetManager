import { useEffect, useReducer } from "react";
import { FileSearch, Star, X } from "lucide-react";
import { openAssetItem } from "../../core/extension";
import { registry } from "../../core/registry";
import type { BadgeProps, DetailProps, HostProps } from "../../core/extension";
import { inspectAssetFiles } from "./api";
import { avatarIndex, subscribe, type Filter } from "./avatarIndex";
import { prioritize, purposes, roleList, roles, states, type Fit, type Role } from "./avatarFit";
import "./avatar.css";

const label=(role:Role)=>role+" · "+roles[role][0];
const options=Object.entries(states) as [Fit,string][];
const supported=new Set<Fit>(["local","listed","universal"]);

export function RoleBar({host}:HostProps) {
  const scan=host.scan!;
  const index=avatarIndex(scan);
  useEffect(()=>()=>index.stop(),[index]);
  const {role,filter,favorites,complete,errors,partial,running}=index;
  const total=scan.assets.length;
  const counts=roleList.map(name=>{
    let local=0, compatible=0;
    for(const a of scan.assets) {
      const state=index.state(a,name);
      if(state==="local") local++;
      if(supported.has(state)) compatible++;
    }
    return {name,local,compatible};
  }).sort((a,b)=>b.compatible-a.compatible);
  const pinned=role && favorites.has(role);
  const pinLabel=pinned?"从我的角色移除":"加入我的角色";
  const finished=complete.size===total;
  const failed=errors.size;
  return <section className="avatar-controls" aria-label="角色适配">
    <div className="flex flex-wrap items-center gap-2">
      <select aria-label="适配角色" title="全库资源数 · 本地有适配文件 / 兼容" value={role??""}
        onChange={e=>index.select((e.target.value||undefined) as Role|undefined)}>
        <option value="">全部角色</option>
        {[true,false].map(mine=>(!mine || favorites.size>0) && <optgroup label={mine?"我的角色":"角色 · 本地 / 兼容"} key={String(mine)}>
          {counts.filter(c=>favorites.has(c.name)===mine).map(c=>
            <option key={c.name} value={c.name}>{label(c.name)}　{c.local} / {c.compatible}</option>)}
        </optgroup>)}
      </select>
      {role && <>
        <button className="icon" aria-label={pinLabel} title={pinLabel} aria-pressed={!!pinned}
          onClick={()=>index.pin(role)}><Star fill={pinned?"currentColor":"none"}/></button>
        <select aria-label="适配状态" value={filter} onChange={e=>index.change(e.target.value as Filter)}>
          <option value="compatible">全部兼容</option>
          {options.map(([key,title])=><option key={key} value={key}>{title}</option>)}
          <option value="all">所有状态</option>
        </select>
        <button className="icon" aria-label="清除角色筛选" onClick={()=>index.select()}><X/></button>
      </>}
      <button className="text-link ml-auto" aria-label={running?"停止扫描":"扫描适配文件"}
        title="只读扫描全库文件名、包内线索和说明。刷新资源库后可重新扫描。"
        disabled={finished || !total} onClick={()=>running ? index.stop() : void index.scanAll(inspectAssetFiles)}>
        <FileSearch size={15}/>{running?"停止扫描":finished?"扫描完成":failed?"重试扫描":complete.size?"继续扫描":"扫描适配文件"}
      </button>
      <small role="status">{complete.size} / {total}</small>
    </div>
    {!finished && role && <small>尚未扫描的资源仅按商品信息判断。选择「所有状态」可校正未命中的资源。</small>}
    {failed>0 && <small>{failed} 项读取失败，可重试。</small>}
    {partial.size>0 && <small>{partial.size} 项只读取了部分文件。</small>}
    {index.warning && <small role="alert">{index.warning}</small>}
  </section>;
}

export function FitBadge({host,asset}:BadgeProps) {
  const index=avatarIndex(host.scan!);
  if(!index.role) return null;
  const state=index.state(asset,index.role);
  return <span className="fit-badge" data-fit={state}>{states[state]}</span>;
}

export function FilePanel({host,asset}:DetailProps) {
  const index=avatarIndex(host.scan!);
  const [,update]=useReducer(n=>n+1,0);
  useEffect(()=>subscribe(update),[]);
  const {role}=index;
  const ready=index.complete.has(asset.rel_path);
  const error=index.errors.has(asset.rel_path);
  useEffect(()=>{
    if(ready || index.running) return;
    const controller=new AbortController();
    void index.read(asset,inspectAssetFiles,controller.signal);
    return ()=>controller.abort();
  },[index,asset,ready,index.running]);
  const profile=index.profile(asset);
  const state=role && index.state(asset,role);
  const manual=role && index.manual(asset,role);
  const members=roleList.filter(name=>supported.has(index.state(asset,name)));
  const files=prioritize(profile,role);
  const groups=new Map<string,typeof files>();
  for(const file of files) {
    const title=role && file.evidence.has(role) && state!=="unsupported" ? "优先安装 · "+role
      : role && file.hints.includes(role) && state!=="unsupported" ? "文件名匹配 · 待核实" : purposes[file.kind];
    const entries=groups.get(title)??[];
    entries.push(file);
    groups.set(title,entries);
  }
  const top=new Map(asset.items.map(item=>[item.name,item]));
  return <section className="part fit-panel">
    <h3>角色适配</h3>
    {role && state && <div className="fit-status">
      <strong>{role} · {states[state]}</strong>
      <small>{manual ? "手动校正" : profile.local.get(role) || profile.listed.get(role) ||
        (profile.universal?"商品标注通用":ready?"未找到明确依据":"本地文件待检查")}</small>
      <select aria-label="校正适配状态" value={manual??""} onChange={e=>
        index.correct(asset,role,(e.target.value||undefined) as Fit|undefined)}>
        <option value="">使用自动判断</option>
        {options.map(([key,title])=><option value={key} key={key}>手动 · {title}</option>)}
      </select>
    </div>}
    {!role && <small>点击角色查看对应文件，或从资源列表上方选择角色。</small>}
    {(["local","listed"] as const).map(key=>{
      const list=members.filter(name=>index.state(asset,name)===key);
      return list.length>0 && <details key={key} open={key==="local"}>
        <summary>{states[key]} · {list.length}</summary>
        <div className="flex flex-wrap gap-1 my-2">{list.map(name=>
          <button className="tag" key={name} aria-pressed={role===name} title={label(name)}
            onClick={()=>index.select(name)}>{name}</button>)}</div>
      </details>;
    })}
    {profile.universal && <small>商品标注通用</small>}
    <h3 className="mt-4">按用途查看 · {files.length} 个文件</h3>
    {!ready && <small role="status">{error?"读取失败，可在列表上方重试。":index.running?"全库扫描中…":"正在检查本地文件…"}</small>}
    {index.partial.has(asset.rel_path) && <small>已达到读取限制或有项目无法读取，以下仅显示部分文件。</small>}
    {ready && !!files.length && <small>双击打开顶层文件或所在的顶层文件夹。包内路径仅供核对。</small>}
    {[...groups].map(([title,list],i)=><details key={title} open={i===0}>
      <summary>{title} · {list.length}</summary>
      <div className="max-h-60 overflow-auto">
        {list.map(file=>{
          const item=top.get(file.path.split("/")[0]);
          const evidence=role && file.evidence.get(role);
          return <button key={file.path} className="fit-file" disabled={!item}
            title={item ? "双击打开 "+item.name : file.path}
            onDoubleClick={()=>item && host.run(()=>openAssetItem(registry.itemOpened,{host,asset},item.rel_path))}>
            <span>{file.path}</span>
            {file.version && <small>版本 {file.version}</small>}
            {evidence && evidence!==file.path && <small>包内 · {evidence}</small>}
          </button>;
        })}
      </div>
    </details>)}
  </section>;
}
