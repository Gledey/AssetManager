import {useEffect,useRef,useState} from "react";
import { searchNamesOnline } from "./api";
import { DisclosureCard, StatusBanner, ActionBar } from "../../ui";
import {loadCatalog} from "../booth-catalog/catalogStore";
import type {Product} from "../booth-catalog/boothCatalog";
import {keyword,searchNames} from "./nameSearch";

export function NameLookup({paths,busy,apply}:{paths:string[];busy:boolean;apply:(data:Map<string,Product[]>)=>void}){
  const [source,setSource]=useState("");
  const [running,setRunning]=useState(false);
  const [status,setStatus]=useState("");
  const [selected,setSelected]=useState<string[]>([]);
  const [done,setDone]=useState(new Set<string>());
  const generation=useRef(0);
  const callback=useRef(apply);
  callback.current=apply;
  useEffect(()=>{
    let mounted=true;
    loadCatalog().then(data=>{if(mounted && data.transfer?.search)setSource(data.source);}).catch(()=>{});
    return ()=>{mounted=false;generation.current++;};
  },[]);
  const terms=[...new Set(paths.map(keyword).filter(n=>n&&!done.has(n)))];
  const chosen=selected.filter(n=>terms.includes(n));
  async function search(){
    const ticket=++generation.current;
    const active=()=>ticket===generation.current;
    setRunning(true);
    setStatus("正在查询…");
    try{
      if((await loadCatalog()).source!==source)throw Error("目录已切换，请重新打开预览");
      const data=await searchNames(chosen,names=>searchNamesOnline(source, names),
        active,n=>setStatus("检索完成 "+n+" / "+chosen.length));
      if(!active())return;
      setDone(new Set([...done,...data.keys()]));
      setSelected([]);
      callback.current(data);
      setStatus("已查 "+data.size+" 个词，"+[...data.values()].filter(a=>a.length).length+" 个有候选。未完成的词可稍后重试。");
    }catch(e){if(active())setStatus(String(e));}
    finally{if(active())setRunning(false);}
  }
  if (!source || (!terms.length && !status)) return null;
  return <DisclosureCard title={"联网补查商品名 · " + terms.length + " 个待查"}>
      <p className="break-all">只发送勾选的关键词到 {source} 所在目录。服务器将查询 BOOTH 并收录公开匹配商品。每次最多 16 个。</p>
      <fieldset disabled={busy||running} className="space-y-2">
        <button type="button" className="text-link" onClick={()=>setSelected(terms.slice(0,16))}>选中前 16 个</button>
        <div className="max-h-40 overflow-auto">
          {terms.map(n=><label className="block" key={n}><input type="checkbox" checked={chosen.includes(n)}
            disabled={chosen.length>=16&&!chosen.includes(n)}
            onChange={e=>setSelected(e.target.checked?[...chosen,n]:chosen.filter(v=>v!==n))}/> {n}</label>)}
        </div>
        <ActionBar><button type="button" className="outline-btn" disabled={!chosen.length} onClick={search}>确认查询 {chosen.length} 个词</button></ActionBar>
      </fieldset>
      {running && <button type="button" className="text-link" onClick={()=>{generation.current++;setRunning(false);setStatus("已停止等待，已提交的查询仍可能完成。");}}>停止等待</button>}
      <StatusBanner>{status}</StatusBanner>
  </DisclosureCard>;
}
