import { useState } from "react";
import { catalogService as catalog, searchService as nameSearch } from "virtual:modules";
import { itemId } from "../../core/itemId";
import type { WorkbenchProps } from "../../core/UntrackedDrawer";
import { Modal, ActionBar, ProgressPanel, StatusBanner, DisclosureCard } from "../../ui";
import { Feedback } from "../booth-picker/Feedback";
import type { Candidate } from "../booth-picker/boothMatch";
import { adoptProducts, stopAdoption, type Step } from "./api";
import { adoptionRows } from "./libraryPlan";
import { useLibraryProducts } from "./useLibraryProducts";

export function Workbench({scan, close, create, run, refresh, busy, report, before, after, resolve}: WorkbenchProps) {
  const search = nameSearch;
  const {groups:original, notice, loading, source, evidence, learned, skip} = useLibraryProducts(scan);
  const [included,setIncluded] = useState(new Set<string>());
  const [excluded,setExcluded] = useState(new Set<string>());
  const [confirm,setConfirm] = useState(false);
  const [review,setReview] = useState(false);
  const [page,setPage]=useState(0);
  const [overrides,setOverrides]=useState(new Map<string,string>());
  function choose(key:string,value:string) {
    setOverrides(new Map(overrides).set(key,value));
    const next=new Set(included);
    next.delete(key);
    setIncluded(next);
  }
  const [remote,setRemote]=useState(new Map<string,Candidate[]>());
  const groups=original.map(group=>{
    const candidates=remote.get(group.key);
    const g=candidates ? {...group,candidates,match:candidates[0],ready:false,
      existing:scan.assets.some(a=>itemId(a.url)===candidates[0]?.id)} : group;
    const choice=overrides.get(g.key);
    if (!choice) return g;
    const manual=choice.startsWith("url:");
    const id=manual ? itemId(choice.slice(4)) : choice;
    const match=g.candidates.find(c=>c.id===id && c.title!=="BOOTH #"+id) ??
      (manual && id ? {id,title:"手填商品链接",aliases:[],shop:"",reason:"手动指定",score:0,confident:false} : undefined);
    return {...g,match,existing:!!id && scan.assets.some(a=>itemId(a.url)===id)};
  });
  const chosen = groups.filter(g => (g.ready && !excluded.has(g.key)) || included.has(g.key));
  const rows = adoptionRows(chosen,included);
  const pending = groups.filter(g => !g.ready);
  const visible=confirm ? chosen : review ? pending : groups;
  function pages(size:number,index:number,go:(p:number)=>void) {
    return size>40 && <div className="flex items-center gap-3 my-2">
      <button className="outline-btn" disabled={!index} onClick={()=>go(index-1)}>上一页</button>
      <small>第 {index+1} / {Math.ceil(size/40)} 页</small>
      <button className="outline-btn" disabled={(index+1)*40>=size} onClick={()=>go(index+1)}>下一页</button>
    </div>;
  }
  const [stopError, setStopError] = useState("");
  const [step,setStep] = useState<Step>();
  const [stopping,setStopping] = useState(false);
  const commit = () => run(async () => {
    setStep([0,0,""]);
    let result;
    try {
      result = await adoptProducts(scan.library_root, rows, setStep, { source });
    } catch (error) {
      close();
      await refresh();
      throw error;
    }
    close();
    const {failures,limited,cancelled} = result;
    report(["已纳管并同步 " + (rows.length-failures.length-limited-cancelled) + " 个目录。",
      limited && "因限流暂停 " + limited + " 个目录。", cancelled && "已停止后续 " + cancelled + " 个目录。",
      failures.length && "失败 " + failures.length + " 个，可在任务中心重试。", "可从任务中心继续或撤销。", ...failures.slice(0,5)].filter(Boolean).join("\n"));
    await refresh();
  });
  if (step) return <Modal title="原地纳管并同步 BOOTH" busy close={close}>
    <ProgressPanel label={step[1] ? "正在同步商品 #" + step[2] : "正在复核 " + rows.length + " 个目录…"}
      value={step[0]} total={step[1]}>
      {step[1] > 0 && <p>{chosen.find(g => g.match?.id === step[2])?.match?.title}</p>}
      <small>已有本地封面会保留。同步期间请保持应用运行。</small>
    </ProgressPanel>
    <StatusBanner error>{stopError}</StatusBanner>
    <ActionBar><button className="outline-btn" disabled={stopping} onClick={async () => {
      setStopping(true);
      try { await stopAdoption(); } catch (e) { setStopping(false); setStopError(String(e)); }
    }}>{stopping ? "当前商品处理完后停止" : "暂停并保存进度"}</button></ActionBar>
  </Modal>;
  return <Modal size="wide" title="新发现" close={close} busy={busy}>
    {!confirm && before}
    {groups.length > 0 && <>
      <h3>商品预览 · {groups.length} 组</h3>
      <StatusBanner>{notice}</StatusBanner>
      {loading ? <ProgressPanel label="正在匹配商品…">{catalog && notice && <button className="text-link" onClick={skip}>跳过核验，先看本地结果</button>}</ProgressPanel> : <>
        {!confirm && search && <search.NameLookup busy={busy} paths={pending.filter(g=>!g.existing&&!included.has(g.key)&&!overrides.has(g.key)).map(g=>g.entries[0].rel_path)}
          apply={data=>{
            if(busy)return;
            const next=new Map(remote);
            for(const g of pending){
              if(included.has(g.key)||overrides.has(g.key)||g.existing)continue;
              const path=g.entries[0].rel_path;
              const matches=search.rerank(path,g.candidates,data,evidence.current.get(path),learned);
              if(matches!==g.candidates)next.set(g.key,matches);
            }
            setRemote(next);
          }}/>}
        <p>已选 {chosen.length} 组 · {rows.length} 个目录　待核对 {pending.filter(g => !included.has(g.key)).length} 组</p>
        <p className="muted">{catalog ? "优先读取可用的目录详情，缺失或过期时访问 BOOTH。" : "确认后将直接访问 BOOTH。"}同步商品名、店铺、链接、发布时间、年龄限制、标签和首图。在原目录新增 _meta.toml 和缺少的封面，保留本地版本和已有封面。下载失败的目录留待重试。</p>
        <ActionBar>
          {confirm ? <>
            <button className="primary" disabled={busy || !rows.length} onClick={commit}>确认纳管并同步 {rows.length} 个目录</button>
            <button className="outline-btn" disabled={busy} onClick={() => {setConfirm(false);setPage(0);}}>返回预览</button>
          </> : <>
            <button className="primary" disabled={busy || !rows.length} onClick={() => {setConfirm(true);setPage(0);}}>原地批量纳管</button>
            <button className="outline-btn" disabled={!chosen.length && !groups.some(g=>g.ready)} onClick={() => {setIncluded(new Set()); setExcluded(new Set(chosen.length ? groups.map(g => g.key) : []));}}>{chosen.length ? "取消全选" : "选中高置信项"}</button>
            <button className="outline-btn" onClick={() => {setReview(!review);setPage(0);}}>{review ? "全部商品" : "仅待核对"}</button>
          </>}
        </ActionBar>
      </>}
      {pages(visible.length,page,setPage)}
      {visible.slice(page*40,page*40+40).map(g => <div key={g.key} className="list-card">
        <label className="flex items-center gap-2">
          {!g.ready && g.match && g.match.title !== "BOOTH #" + g.match.id && <input type="checkbox" disabled={busy || confirm}
            checked={included.has(g.key)} onChange={() => {
              const next = new Set(included);
              if (!next.delete(g.key)) next.add(g.key);
              setIncluded(next);
            }} />}
          {g.ready && <input type="checkbox" disabled={busy || confirm} checked={!excluded.has(g.key)} onChange={() => {
            const next = new Set(excluded);
            if (!next.delete(g.key)) next.add(g.key);
            setExcluded(next);
          }} />}
          <span className="break-all">{g.match?.title || (g.entries[0].folder_id ? "BOOTH #" + g.key : g.entries[0].rel_path)}
          {g.match && g.match.title !== "BOOTH #" + g.match.id && " · " + g.match.shop + " #" + g.match.id}
          {g.entries.length > 1 && " · " + g.entries.length + " 个目录"}</span>
        </label>
        {!loading && <small>{g.existing ? "库内已有，勾选可追加目录" : g.ready ? g.match?.reason : "待核对 · " + (g.match?.reason || "没有候选")}</small>}
        {!loading && !confirm && !g.ready && !g.entries[0].folder_id && <div className="field">
          <select aria-label="更换商品候选" value={overrides.get(g.key)?.startsWith("url:")?"manual":overrides.get(g.key)??""}
            onChange={e=>choose(g.key,e.target.value==="manual"?"url:":e.target.value)}>
            <option value="">使用原识别结果</option>
            {g.candidates.map(c=><option key={c.id} value={c.id}>{c.title} · {c.shop} #{c.id}</option>)}
            <option value="manual">手填 BOOTH 链接</option>
          </select>
          {overrides.get(g.key)?.startsWith("url:") && <input placeholder="填写链接后勾选此组" value={overrides.get(g.key)!.slice(4)}
            onChange={e=>choose(g.key,"url:"+e.target.value)} />}
        </div>}
        {!confirm && !loading && !g.entries[0].folder_id && <Feedback root={scan.library_root} path={g.entries[0].rel_path}
          id={g.match?.id} busy={busy} reject={()=>{
            setRemote(new Map(remote).set(g.key,g.candidates.filter(c=>c.id!==g.match?.id)));
            choose(g.key,"");
          }}/>}
        {g.entries.map(d => confirm
          ? <p key={d.rel_path} className="list-row">{d.rel_path}</p>
          : <DisclosureCard key={d.rel_path} title={d.rel_path}>
              <ActionBar>
                <button className="outline-btn" disabled={busy} onClick={() => create(d.rel_path)}>手动纳管</button>
                <button className="outline-btn" disabled={busy} onClick={() => resolve(d.rel_path)}>确认为分类</button>
                <button className="subtle" disabled={busy} onClick={() => resolve(d.rel_path,true)}>忽略</button>
              </ActionBar>
            </DisclosureCard>)}
      </div>)}
    </>}
    {!confirm && after}
  </Modal>;
}
