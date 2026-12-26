import {useState} from "react";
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
  return <div className="flex flex-wrap gap-2 items-center">
    <small>本机别名 {key} · #{id}</small>
    <button type="button" className="text-link" disabled={busy} onClick={()=>save(true)}>
      {replace===id?"确认替换关联":"记住关联"}</button>
    <button type="button" className="text-link" disabled={busy} onClick={()=>save(false)}>排除此商品</button>
    <small role="status">{message}</small>
  </div>;
}

export function FeedbackSettings({root}:{root:string}){
  const [items,setItems]=useState<Association[]>([]);
  const [error,setError]=useState("");
  const [filter,setFilter]=useState("");
  function refresh(){
    try{setItems(readFeedback(root));setError("");}catch(e){setError(String(e));}
  }
  function forget(key:string,id:string){
    try{
      storeFeedback(root,readFeedback(root).filter(([k,v])=>k!==key||v!==id));
      refresh();
    }catch(e){setError(String(e));}
  }
  return <details className="part" onToggle={e=>{if(e.currentTarget.open)refresh();}}>
    <summary className="cursor-pointer">本机识别反馈与别名</summary>
    <p>只保存在此设备，按资源库区分。无需导入即可记住或排除。忘记后下次识别生效。</p>
    <input placeholder="输入名称或商品编号" value={filter} onChange={e=>setFilter(e.target.value)}/>
    {error && <p role="alert">{error}</p>}
    <div className="max-h-52 overflow-auto">
      {items.length===0 && !error && <small>暂无记录</small>}
      {items.filter(([k,v])=>k.includes(filter.toLowerCase())||v.includes(filter)).map(([k,v])=>
        <p key={k+"#"+v} className="break-all">
          {k.startsWith("reject:")?"排除":k.startsWith("core:")?"跨版本":"原名称"} · {k.split(":").at(-1)} · #{v}　
          <button type="button" className="text-link" onClick={()=>forget(k,v)}>忘记</button>
        </p>)}
    </div>
  </details>;
}
