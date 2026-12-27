import type { HostProps } from "../../core/extension";
import { ActionBar, EmptyState, SettingsSection, StatusBanner } from "../../ui";
import {useEffect, useState} from "react";
import {feedbackKey, readFeedback, recordFeedback, storeFeedback, type Association} from "./recognitionFeedback";

interface Props {
  root:string; path:string; id?:string; busy:boolean;
  reject:()=>void;
}

export function Feedback({root,path,id,busy,reject}:Props) {
  const [message,setMessage]=useState("");
  const [replace,setReplace]=useState("");
  const key=feedbackKey(path);
  if(!key || !id)return null;
  function save(accept:boolean){
    try{
      recordFeedback(root,path,id!,accept,replace===id);
      setMessage((accept?"已记住":"已排除")+" #"+id+"，下次识别生效");
      setReplace("");
      if(!accept)reject();
    }catch(e){
      setMessage(String(e));
      if(String(e).includes("不同关联"))setReplace(id!);
    }
  }
  return <ActionBar>
    <small>本机别名 {key} · #{id}</small>
    <button type="button" className="text-link" disabled={busy} onClick={()=>save(true)}>
      {replace===id?"确认替换关联":"记住关联"}</button>
    <button type="button" className="text-link" disabled={busy} onClick={()=>save(false)}>排除此商品</button>
    <StatusBanner>{message}</StatusBanner>
  </ActionBar>;
}

export function FeedbackSettings({ host: { root } }: HostProps) {
  const [items,setItems]=useState<Association[]>([]);
  const [error,setError]=useState("");
  const [filter,setFilter]=useState("");
  useEffect(()=>{
    try{setItems(readFeedback(root));setError("");}
    catch(e){setItems([]);setError(String(e));}
  },[root]);
  function forget(key:string,id:string){
    try{
      const next=readFeedback(root).filter(([k,v])=>k!==key||v!==id);
      storeFeedback(root,next);
      setItems(next);
      setError("");
    }catch(e){setError(String(e));}
  }
  const visible = items.filter(([name, id]) => name.includes(filter.toLowerCase()) || id.includes(filter));
  return <SettingsSection title="本机识别反馈与别名">
    <small className="block mb-2">仅保存在此设备，按资源库区分。忘记后下次识别生效。</small>
    <input type="search" aria-label="查找本机识别记录" placeholder="输入名称或商品编号" value={filter} onChange={e => setFilter(e.target.value)}/>
    <StatusBanner error>{error}</StatusBanner>
    {!visible.length && !error && <EmptyState>{items.length ? "没有匹配记录" : "暂无记录"}</EmptyState>}
    {!!visible.length && <div className="max-h-52 overflow-auto">
      {visible.map(([key, id]) => <div className="list-row" key={key+"#"+id}>
        <span>{key.startsWith("reject:") ? "排除" : key.startsWith("core:") ? "跨版本" : "原名称"} · {key.split(":").at(-1)} · #{id}</span>
        <button type="button" className="text-link" onClick={() => forget(key,id)}>忘记</button>
      </div>)}
    </div>}
  </SettingsSection>;
}
