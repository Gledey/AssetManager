import { useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { useLibraryProducts } from "./useLibraryProducts";
import { adoptionRows } from "./libraryPlan";
import { api, type Scan, type Run } from "./api";
import { File } from "lucide-react";
import { Modal } from "./shared";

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
  const {groups, notice, loading, official} = useLibraryProducts(scan);
  const [included,setIncluded] = useState(new Set<string>());
  const [excluded,setExcluded] = useState(new Set<string>());
  const [confirm,setConfirm] = useState(false);
  const [review,setReview] = useState(false);
  const chosen = groups.filter(g => (g.ready && !excluded.has(g.key)) || included.has(g.key));
  const rows = adoptionRows(chosen,included);
  const pending = groups.filter(g => !g.ready);
  const loose = scan.untracked_dirs.filter(d => !d.is_dir);
  type Progress = [number,number,string];
  const [step,setStep] = useState<Progress>();
  const [stopping,setStopping] = useState(false);
  const commit = () => run(async () => {
    const progress = new Channel<Progress>();
    progress.onmessage = setStep;
    setStep([0,0,""]);
    let result: {failures:string[];limited:number;cancelled:number};
    try {
      const details = official ? Object.fromEntries(chosen.flatMap(({match}) =>
        match?.detail ? [[match.id,match.detail]] : [])) : {};
      result = await invoke<typeof result>("adopt_products", {root:scan.library_root,rows,progress,details});
    } catch (error) {
      close();
      await refresh();
      throw error;
    }
    close();
    const {failures,limited,cancelled} = result;
    report(["已纳管并同步 " + (rows.length-failures.length-limited-cancelled) + " 个目录。",
      limited && "因限流暂停 " + limited + " 个目录。", cancelled && "已停止后续 " + cancelled + " 个目录。",
      failures.length && "失败 " + failures.length + " 个，可在新发现中重试。", ...failures].filter(Boolean).join("\n"));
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
      }}>{stopping ? "当前商品处理完后停止" : "停止后续同步"}</button>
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
      {loading ? <p role="status">正在匹配商品目录…</p> : <>
        <p>已选 {chosen.length} 组 · {rows.length} 个目录　待核对 {pending.filter(g => !included.has(g.key)).length} 组</p>
        <p className="muted">确认后按需读取详情，缺失或过期时直接访问 BOOTH。同步商品名、店铺、链接、发布时间、年龄限制、标签和首图。在原目录新增 _meta.toml 和缺少的封面，保留本地版本和已有封面。下载失败的目录留待重试。</p>
        <div className="flex flex-wrap gap-2 my-3">
          {confirm ? <>
            <button className="primary" disabled={busy || !rows.length} onClick={commit}>确认纳管并同步 {rows.length} 个目录</button>
            <button className="outline-btn" disabled={busy} onClick={() => setConfirm(false)}>返回预览</button>
          </> : <>
            <button className="primary" disabled={busy || !rows.length} onClick={() => setConfirm(true)}>原地批量纳管</button>
            <button className="outline-btn" onClick={() => {setIncluded(new Set()); setExcluded(new Set(chosen.length ? groups.map(g => g.key) : []));}}>{chosen.length ? "取消全选" : "选中高置信项"}</button>
            <button className="outline-btn" onClick={() => setReview(!review)}>{review ? "全部商品" : "仅待核对"}</button>
          </>}
        </div>
      </>}
      {(confirm ? chosen : review ? pending : groups).map(g => <div key={g.key} className="py-3 border-t border-current/15">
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
      {loose.map(({rel_path:rel}) => <div key={rel} className="discovery">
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
