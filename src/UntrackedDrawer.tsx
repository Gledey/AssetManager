import { demandEnabled, loadCatalog } from "./catalogStore";
import { useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { useLibraryProducts } from "./useLibraryProducts";
import { itemId } from "./useBoothPreview";
import { adoptionRows } from "./libraryPlan";
import { api, type Scan, type Run } from "./api";
import { File } from "lucide-react";
import { Modal } from "./shared";

import {Feedback} from "./Feedback";
import {NameLookup} from "./NameLookup";
import {rerank} from "./nameSearch";
import type {Candidate} from "./boothMatch";

interface Props {
  scan: Scan;
  report: (message:string) => void;
  close: () => void;
  create: (rel: string) => void;
  run: Run;
  refresh: () => Promise<void>;
  busy: boolean;
}
export function UntrackedDrawer({scan, close, create, run, refresh, busy, report}: Props) {
  const {groups:original, notice, loading, source, evidence, learned, skip} = useLibraryProducts(scan);
  const [included,setIncluded] = useState(new Set<string>());
  const [excluded,setExcluded] = useState(new Set<string>());
  const [confirm,setConfirm] = useState(false);
  const [review,setReview] = useState(false);
  const [page,setPage]=useState(0);
  const [filePage,setFilePage]=useState(0);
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
  const loose = scan.untracked_dirs.filter(d => !d.is_dir);
  const visible=confirm ? chosen : review ? pending : groups;
  function pages(size:number,index:number,go:(p:number)=>void) {
    return size>40 && <div className="flex items-center gap-3 my-2">
      <button className="outline-btn" disabled={!index} onClick={()=>go(index-1)}>上一页</button>
      <small>第 {index+1} / {Math.ceil(size/40)} 页</small>
      <button className="outline-btn" disabled={(index+1)*40>=size} onClick={()=>go(index+1)}>下一页</button>
    </div>;
  }
  type Progress = [number,number,string];
  const [step,setStep] = useState<Progress>();
  const [stopping,setStopping] = useState(false);
  const commit = () => run(async () => {
    const progress = new Channel<Progress>();
    progress.onmessage = setStep;
    setStep([0,0,""]);
    let result: {failures:string[];limited:number;cancelled:number};
    try {
      const details = source ? Object.fromEntries(chosen.flatMap(({match}) =>
        match?.detail ? [[match.id,match.detail]] : [])) : {};
      const saved=await loadCatalog().catch(()=>null);
      const demand=saved?.source===source && demandEnabled(saved);
      result = await invoke<typeof result>("adopt_products", {root:scan.library_root,rows,progress,details,source,demand});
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
  const resolve = (rel: string, ignore = false) => run(async () => {
    await (ignore ? api.ignoreMany([rel]) : api.confirm(rel));
    await refresh();
  });
  if (step) return <Modal title="原地纳管并同步 BOOTH" busy close={close}>
    <section role="status" className="space-y-3">
      {step[1] ? <>
        <p>正在同步商品 {step[0]} / {step[1]} · #{step[2]}</p>
        <progress className="w-full" max={step[1]} value={step[0]} />
        <p className="break-all">{chosen.find(g => g.match?.id === step[2])?.match?.title}</p>
      </> : <p>正在重新检查 {rows.length} 个目录…</p>}
      <p className="muted">按需加载商品详情，从 BOOTH 下载封面，请保持应用运行。已有本地封面会保留。</p>
      <button className="outline-btn" disabled={stopping} onClick={async () => {
        setStopping(true);
        try { await invoke("stop_adoption"); } catch { setStopping(false); }
      }}>{stopping ? "当前商品处理完后停止" : "暂停并保存进度"}</button>
    </section>
  </Modal>;
  return <Modal title="新发现" close={close} busy={busy}>
    {!confirm && scan.missing_toml_dirs.length > 0 && <h3>资源缺少 _meta.toml</h3>}
    {!confirm && scan.missing_toml_dirs.map(rel => <div key={rel} className="discovery">
      <p>{rel}</p>
      <div>
        <button className="primary" onClick={() => create(rel)}>补建 _meta.toml</button>
        <button className="outline-btn" onClick={() => resolve(rel)}>转为普通分类</button>
      </div>
    </div>)}
    {groups.length > 0 && <>
      <h3>商品预览 · {groups.length} 组</h3>
      {notice && <p className="muted break-all">{notice}</p>}
      {loading ? <p role="status">正在匹配商品目录…{notice && <button className="text-link" onClick={skip}>跳过核验，先看本地结果</button>}</p> : <>
        {!confirm && <NameLookup busy={busy} paths={pending.filter(g=>!g.existing&&!included.has(g.key)&&!overrides.has(g.key)).map(g=>g.entries[0].rel_path)}
          apply={data=>{
            if(busy)return;
            const next=new Map(remote);
            for(const g of pending){
              if(included.has(g.key)||overrides.has(g.key)||g.existing)continue;
              const path=g.entries[0].rel_path;
              const matches=rerank(path,g.candidates,data,evidence.current.get(path),learned);
              if(matches!==g.candidates)next.set(g.key,matches);
            }
            setRemote(next);
          }}/>}
        <p>已选 {chosen.length} 组 · {rows.length} 个目录　待核对 {pending.filter(g => !included.has(g.key)).length} 组</p>
        <p className="muted">确认后按需读取详情，缺失或过期时直接访问 BOOTH。同步商品名、店铺、链接、发布时间、年龄限制、标签和首图。在原目录新增 _meta.toml 和缺少的封面，保留本地版本和已有封面。下载失败的目录留待重试。</p>
        <div className="flex flex-wrap gap-2 my-3">
          {confirm ? <>
            <button className="primary" disabled={busy || !rows.length} onClick={commit}>确认纳管并同步 {rows.length} 个目录</button>
            <button className="outline-btn" disabled={busy} onClick={() => {setConfirm(false);setPage(0);}}>返回预览</button>
          </> : <>
            <button className="primary" disabled={busy || !rows.length} onClick={() => {setConfirm(true);setPage(0);}}>原地批量纳管</button>
            <button className="outline-btn" disabled={!chosen.length && !groups.some(g=>g.ready)} onClick={() => {setIncluded(new Set()); setExcluded(new Set(chosen.length ? groups.map(g => g.key) : []));}}>{chosen.length ? "取消全选" : "选中高置信项"}</button>
            <button className="outline-btn" onClick={() => {setReview(!review);setPage(0);}}>{review ? "全部商品" : "仅待核对"}</button>
          </>}
        </div>
      </>}
      {pages(visible.length,page,setPage)}
      {visible.slice(page*40,page*40+40).map(g => <div key={g.key} className="py-3 border-t border-current/15">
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
        {g.entries.map(d => <details key={d.rel_path}>
          <summary className="muted break-all cursor-pointer">{d.rel_path}</summary>
          {!confirm && <div className="flex gap-2 flex-wrap my-2">
            <button className="outline-btn" disabled={busy} onClick={() => create(d.rel_path)}>手动纳管</button>
            <button className="outline-btn" disabled={busy} onClick={() => resolve(d.rel_path)}>确认为分类</button>
            <button className="subtle" disabled={busy} onClick={() => resolve(d.rel_path,true)}>忽略</button>
          </div>}
        </details>)}
      </div>)}
    </>}
    {!confirm && loose.length > 0 && <details>
      <summary className="cursor-pointer">其他散文件 · {loose.length}（不参与原地批量纳管）</summary>
      {pages(loose.length,filePage,setFilePage)}
      {loose.slice(filePage*40,filePage*40+40).map(({rel_path:rel}) => <div key={rel} className="discovery">
        <p className="break-all"><File />{rel}</p>
        <div>
          <button className="outline-btn" disabled={busy} onClick={() => create(rel)}>纳管为资源</button>
          <button className="subtle" disabled={busy} onClick={() => resolve(rel,true)}>忽略</button>
        </div>
      </div>)}
    </details>}
    {!confirm && scan.untracked_dirs.length > 0 && <button className="subtle" disabled={busy} onClick={() => run(async () => {
      await api.ignoreMany(scan.untracked_dirs.map(item => item.rel_path));
      await refresh();
    })}>忽略全部未纳管项</button>}
  </Modal>;
}
