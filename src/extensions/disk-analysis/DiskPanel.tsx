import { useEffect, useMemo, useRef, useState } from "react";
import { Copy, FolderOpen, HardDrive } from "lucide-react";
import type { HostProps } from "../../core/extension";
import { Modal, useClipboard } from "../../ui";
import { analyze, bytes, category, type Report } from "./model";
import { scanDisk, type Progress } from "./api";
import "./panel.css";

const phases={inventory:"清点文件",hash:"计算摘要",verify:"逐字节比对",archive:"核验 ZIP 内容"};
const tabs={exact:"重复文件",related:"关联线索",types:"空间分布",largest:"大文件"};
type Tab=keyof typeof tabs;

export function DiskButton({host}:HostProps) {
  return <button className="outline-btn toolbar-action" title="磁盘分析" aria-label="磁盘分析"
    disabled={host.busy || !host.scan} onClick={()=>host.openModal("disk:inspect")}>
    <HardDrive/><span>磁盘分析</span></button>;
}

function Results({host,report}:{host:HostProps["host"];report:Report}) {
  const view=useMemo(()=>analyze(report),[report]);
  const [tab,select]=useState<Tab>("exact");
  const [query,search]=useState("");
  const [limit,show]=useState(40);
  const [seen,mark]=useState<Set<string>>(new Set());
  const [pending,hide]=useState(false);
  const {copy,feedback}=useClipboard();
  const match=(path:string)=>path.toLowerCase().includes(query.trim().toLowerCase());
  const exact=view.exact.filter(g=>(!pending || !seen.has(g.entries[0].path)) &&
    (match(g.kind) || g.entries.some(e=>match(e.path))));
  const large=view.largest.filter(f=>match(f.path)||match(category(f)));
  const hints=view.related.filter(h=>match(h.label)||match(h.kind)||h.paths.some(match));
  const length=tab==="exact"?exact.length:tab==="related"?hints.length:tab==="largest"?large.length:0;
  const locations=useMemo(()=>new Set(host.scan?.assets.map(a=>a.rel_path)),[host.scan]);
  function location(path:string,label?:string){
    const parts=path.split("/");
    let folder=parts.slice(0,-1).join("/");
    for(let i=1;i<parts.length;i++){
      const parent=parts.slice(0,i).join("/");
      if(locations.has(parent)){folder=parent;break;}
    }
    return <div className="disk-path" key={path}>
      <div>{label && <small>{label}</small>}{path}</div>
      <button className="icon" title="复制完整路径" onClick={()=>copy(host.root.replace(/[\\/]+$/,"")+"/"+path,"已复制路径")}><Copy/></button>
      <button className="icon" title={"打开所属资源或目录 · "+(folder||"库根目录")}
        onClick={()=>host.run(()=>host.api.explore(folder))}><FolderOpen/></button>
    </div>;
  }
  function change(next:Tab){select(next);search("");show(40);}
  return <>
    <div className="disk-summary">
      <div>磁盘分配<strong>{bytes(view.allocated)}</strong>{report.files.length} 个独立文件</div>
      <div>完全重复<strong>{view.exact.length} 组</strong>多出 {view.duplicates} 份</div>
      <div>预计可节省<strong>{bytes(view.savings)}</strong>排除保护项与硬链接</div>
    </div>
    <small>逻辑大小 {bytes(view.total)} · 空文件 {view.empty} · 硬链接别名 {view.links} · 跳过或变化 {report.skipped} 项</small>
    {report.skipped>0 && <p role="alert">存在链接、不可读或已变化的项目，结果可能不完整。</p>}
    <nav className="disk-tabs">
      {Object.entries(tabs).map(([id,name])=><button key={id} aria-pressed={tab===id}
        onClick={()=>change(id as Tab)}>{name}</button>)}
    </nav>
    {tab!=="types" && <div className="disk-search">
      <input type="search" aria-label="筛选分析结果" placeholder="按类型、文件名或路径筛选" value={query}
        onChange={e=>{search(e.target.value);show(40)}}/>
      {tab==="exact" && <label><input type="checkbox" checked={pending} onChange={e=>hide(e.target.checked)}/> 只看未核对</label>}
      <small>{length} 项</small>
    </div>}
    {tab==="exact" && <small>按分配空间估算，每组至少保留一份。相同内容可能被不同素材引用，请先核对依赖。已核对标记仅本次有效。</small>}
    {tab==="related" && <small>ZIP 中所有已读取文件均与目录逐字节匹配的压缩包共占 {bytes(view.archives)}。其余为名称或商品编号线索。备份、目录结构和版本均可能有用，不计入预计节省。</small>}
    {tab==="related" && view.archiveEligible>0 && <small>若无需保留这些 ZIP 备份，保留全部已核对的解压目录，并排除重叠组，连同其他重复副本预计约 {bytes(view.backupEstimate)}。请勿与上方数字相加。</small>}
    {feedback && <p role="status">{feedback.message}</p>}
    <div className="disk-list" key={tab+query}>
      {tab==="exact" && exact.slice(0,limit).map(g=>{
        const key=g.entries[0].path;
        return <details key={key}>
          <summary>{g.kind} · {g.entries.length} 份 × {bytes(g.size)} {g.cross && " · 跨目录"}
            <strong>{seen.has(key)?"已核对 · ":""}{bytes(g.savings)}</strong></summary>
          {g.entries.map(f=>location(f.path,f.protected?"保护项":f.links>1?"硬链接 · 保留":g.keep.includes(f)?"估算保留":"核对引用"))}
          <button className="text-link" onClick={()=>{
            const next=new Set(seen);
            if(!next.delete(key))next.add(key);
            mark(next);
          }}>{seen.has(key)?"撤销核对":"标为已核对"}</button>
        </details>;
      })}
      {tab==="related" && hints.slice(0,limit).map(h=><details key={h.kind+h.paths[0]}>
        <summary>{h.kind} · {h.label} {h.count && <strong>{h.count} 个成员匹配 · {bytes(h.allocated!)}</strong>}</summary>
        {h.paths.map(p=>location(p))}
      </details>)}
      {tab==="types" && view.categories.map(c=><div key={c.name} className="disk-meter">
        <strong>{bytes(c.allocated)}</strong>{c.name} · {c.count} 件
        <progress max={view.allocated||1} value={c.allocated}/>
      </div>)}
      {tab==="largest" && large.slice(0,limit).map(f=><div key={f.path}>
        {location(f.path,category(f)+" · "+bytes(f.allocated))}
        {f.aliases.map(alias=>location(alias,"硬链接别名"))}
      </div>)}
      {tab!=="types" && (!length ? <p className="muted py-5 text-center">没有符合条件的项目</p> :
        length>limit && <button className="text-link mt-3" onClick={()=>show(limit+40)}>再显示 40 项</button>)}
    </div>
  </>;
}

export function DiskPanel({host}:HostProps){
  const [report,set]=useState<Report>();
  const [deep,toggle]=useState(false);
  const [status,update]=useState<Progress>();
  const [notice,message]=useState("");
  const control=useRef<AbortController|null>(null);
  useEffect(()=>()=>{control.current?.abort();control.current=null},[host.root]);
  async function start(){
    if(control.current)return;
    const request=new AbortController();
    control.current=request;
    set(undefined);message("");update(["inventory",0,0]);
    try {
      const result=await scanDisk(host.root,deep,request.signal,p=>{if(request===control.current)update(p)});
      if(!request.signal.aborted)set(result);
    } catch(e) { if(!request.signal.aborted)message(String(e)); }
    finally {
      if(request===control.current){
        if(request.signal.aborted)message("已取消，本次未生成报告");
        control.current=null;
        update(undefined);
      }
    }
  }
  return <Modal title="磁盘分析" size="wide" close={host.closeModal}>
    <div className="disk-panel">
      <p>只读检查当前资源库，包含未纳管目录。不会删除、移动或导入文件。</p>
      <div className="disk-search">
        <label><input type="checkbox" disabled={!!status} checked={deep} onChange={e=>toggle(e.target.checked)}/> 深度核验同名 ZIP 和文件夹</label>
        {status ? <button className="outline-btn" onClick={()=>{control.current?.abort();message("正在停止扫描…")}}>取消扫描</button> :
          <button className="primary" onClick={start}>{report?"重新扫描":"开始扫描"}</button>}
      </div>
      {status && <div role="status">
        {phases[status[0]]} · {status[0]==="inventory"?status[1]+" 个文件":
          status[0]==="archive"?status[1]+" / "+status[2]:bytes(status[1])+" / "+bytes(status[2])}
        <progress value={status[2]?status[1]:undefined} max={status[2]||1}/>
      </div>}
      {notice && <p role="status">{notice}</p>}
      {report && <Results host={host} report={report}/>}
    </div>
  </Modal>;
}
