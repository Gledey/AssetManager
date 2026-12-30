import { useEffect, useReducer, useState } from "react";
import { ArrowUpCircle, ExternalLink } from "lucide-react";
import type { DetailProps, HostProps, ModalProps } from "../../core/extension";
import type { Scan } from "../../core/api";
import { itemId } from "../../core/itemId";
import { Modal } from "../../ui";
import { readReleasePage } from "./api";
import { Watch } from "./versionWatch";
import { labels, compare, type Status } from "./versions";
import "./versionCenter.css";

const sessions=new WeakMap<Scan,Watch>();
export function useWatch({host}:HostProps){
  const scan=host.scan!;
  let state=sessions.get(scan);
  if(!state){
    state=new Watch(scan,localStorage,host.api.detail,readReleasePage);
    sessions.set(scan,state);
  }
  const [,redraw]=useReducer(n=>n+1,0);
  useEffect(()=>state.subscribe(redraw),[state]);
  return state;
}

export function VersionButton({host}:HostProps){
  const watch=useWatch({host});
  useEffect(()=>{
    void watch.reconcile();
    return ()=>watch.dispose();
  },[watch]);
  useEffect(()=>{
    if(!watch.daily || host.busy)return;
    const check=()=>void watch.checkDue();
    const timer=setTimeout(check,2000);
    const interval=setInterval(check,60000);
    return ()=>{clearTimeout(timer);clearInterval(interval)};
  },[watch,watch.daily,host.busy]);
  const count=[...watch.groups.keys()].filter(id=>{
    const r=watch.result(id);
    return r.status==="new" && !r.hidden;
  }).length;
  const title=watch.running?"版本检查 "+watch.done+"/"+watch.total:"版本检查"+(count?" · "+count+" 件有新版":"");
  return <button className="outline-btn toolbar-action release-button" aria-label={title} title={title}
    onClick={()=>host.openModal("versions:center")} disabled={host.busy}>
    <ArrowUpCircle/><span>版本检查</span>{count>0 && <b>{count}</b>}
  </button>;
}

export function VersionDetail({host,asset}:DetailProps){
  const watch=useWatch({host});
  const id=itemId(asset.url);
  const r=watch.result(id);
  return <button className="text-link release-detail" data-state={r.status} onClick={()=>host.openModal("versions:center",id)}>
    <ArrowUpCircle size={16}/>版本检查 · {r.hidden?"已忽略":labels[r.status]} {r.latest?.version}
  </button>;
}

const filters={all:"全部",...labels,conflict:"本地多版本",hidden:"已忽略"};
function RecordView({host,watch,id,opened}:{host:HostProps["host"];watch:Watch;id:string;opened:boolean}){
  const result=watch.result(id), local=watch.locals.get(id), snapshot=watch.cache.get(id);
  const assets=watch.groups.get(id)!;
  const [expanded,expand]=useState(opened);
  const history=snapshot?.notes?.history??[];
  const alert=result.status==="new" || result.status==="possible";
  const page="https://booth.pm/ja/items/"+id;
  return <article className="release-row">
    <button className="release-summary" aria-expanded={expanded} onClick={()=>expand(!expanded)}>
      <div><strong>{assets[0].alias || assets[0].name || id}</strong>
        <small>#{id} · 本地 {local?.value || assets[0].version || "未知"}　公开 {result.latest?.version || "未知"}
        {local?.conflict && " · 多版本"}{assets.length>1 && " · "+assets.length+" 条记录"}</small>
      </div>
      <span data-state={result.hidden?"hidden":result.status}>{result.hidden?"已忽略":labels[result.status]}</span>
    </button>
    {expanded && <div className="release-info">
      <p>{result.reason}</p>
      {snapshot && <small>上次检查 {new Date(snapshot.at).toLocaleString()}</small>}
      <div className="release-tools">
        <button className="text-link" disabled={watch.running} onClick={()=>void watch.run([id])}>检查此商品</button>
        <button className="text-link" onClick={()=>host.run(()=>host.api.url(page))}><ExternalLink size={14}/>查看 BOOTH</button>
        {alert && <button className="text-link" onClick={()=>watch.ignore(id)}>{result.hidden?"恢复提醒":"忽略此版本"}</button>}
      </div>
      {local?.conflict && <p>多套版本可能属于不同角色、附加包或依赖。请先核对来源，保留仍在使用的文件。</p>}
      {local && local.evidence.length>0 && <details open={local.conflict}>
        <summary>本地依据 · {local.versions.join(" / ")}</summary>
        {local.evidence.map((e,i)=><small key={i}><b>{e.version}</b>　{e.source}</small>)}
      </details>}
      {!history.length && snapshot?.notes?.dateOnly && <p>日志日期线索　{snapshot.notes.dateOnly}</p>}
      {history.length>0 && <details open>
        <summary>公开版本记录 · 最多显示 20 个版本</summary>
        {history.map(e=>{
          const diff=local?.value?compare(e.version,local.value):undefined;
          return <div key={e.version} className="release-note">
            <b>{e.version}</b>　{e.source} {diff===1?"· 高于本地":diff===0?"· 本地已有":""}
            <small>{e.text}</small>
          </div>;
        })}
      </details>}
    </div>}
  </article>;
}

export function VersionCenter({host,payload}:ModalProps){
  const watch=useWatch({host});
  const [query,search]=useState(typeof payload==="string"?payload:"");
  const [filter,select]=useState<keyof typeof filters>("all");
  const [limit,show]=useState(40);
  const order=Object.keys(labels) as Status[];
  const rows=[...watch.groups].map(([id,assets])=>({id,assets,...watch.result(id)}));
  function included(r:typeof rows[number],key:keyof typeof filters) {
    if(key==="all")return true;
    if(key==="hidden")return r.hidden;
    if(key==="conflict")return watch.locals.get(r.id)?.conflict;
    return r.status===key && !r.hidden;
  }
  const q=query.trim().toLowerCase();
  const visible=rows.filter(r=>included(r,filter) && (!q || r.id.includes(q) ||
    r.assets.some(a=>[a.name,a.author,a.alias].some(t=>t?.toLowerCase().includes(q)))));
  const rank=(r:typeof rows[number])=>r.hidden?order.length:order.indexOf(r.status);
  visible.sort((a,b)=>rank(a)-rank(b));
  const remaining=rows.filter(r=>r.status==="pending" || r.status==="failed").map(r=>r.id);
  return <Modal title="BOOTH 版本检查" size="wide" close={host.closeModal}>
    <div className="release-center">
      <p>只读检查已纳管商品。联网时只按编号读取 BOOTH 公开页，不下载素材或改写本地版本。检查范围为当前库全部商品。</p>
      <div className="release-tools">
        {watch.running?<button className="outline-btn" onClick={()=>watch.cancel()}>停止检查</button>:
          <button className="primary" disabled={!rows.length} onClick={()=>void watch.run()}>检查全库 · {rows.length}</button>}
        {!watch.running && remaining.length>0 && remaining.length<rows.length &&
          <button className="text-link" onClick={()=>void watch.run(remaining)}>检查剩余和失败项 · {remaining.length}</button>}
        <label><input type="checkbox" checked={watch.daily} onChange={e=>watch.setDaily(e.target.checked)}/> 运行时每天自动检查</label>
      </div>
      {watch.running && <div role="status"><progress max={watch.total} value={watch.done}/>
        {watch.done} / {watch.total} · 关闭面板后继续，停止时等待当前请求结束</div>}
      {watch.message && <small role="status">{watch.message}</small>}
      {watch.warning && <small role="alert">{watch.warning}</small>}
      <div className="release-tools">
        <select aria-label="版本状态" value={filter} onChange={e=>{select(e.target.value as keyof typeof filters);show(40)}}>
          {Object.entries(filters).map(([key,name])=><option key={key} value={key}>{name} · {rows.filter(r=>included(r,key as keyof typeof filters)).length}</option>)}
        </select>
        <input aria-label="搜索版本记录" type="search" placeholder="搜索商品、作者或编号" value={query} onChange={e=>{search(e.target.value);show(40)}}/>
      </div>
      <small>明确新版需要登记版本与本地文件相符。不同款式、预发布和版本冲突请展开核对。未发现更高版本也可能是公开日志不完整。</small>
      <div className="release-list" key={filter+query}>
        {visible.slice(0,limit).map(r=><RecordView key={r.id} host={host} watch={watch} id={r.id} opened={payload===r.id}/>)}
        {!visible.length && <p className="text-center py-6 muted">没有符合条件的商品</p>}
        {visible.length>limit && <button className="text-link my-3" onClick={()=>show(limit+40)}>再显示 40 件</button>}
      </div>
    </div>
  </Modal>;
}
