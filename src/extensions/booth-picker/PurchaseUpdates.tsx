import { useDeferredValue, useState } from "react";
import type { PurchasePanelProps } from "../../core/extension";
import { useWatch } from "./VersionCenter";
import { needsReview, purchaseLabels, purchaseResult, type PurchaseStatus } from "./purchaseResult";

export function PurchaseUpdates({host, sync}: PurchasePanelProps) {
  const watch = useWatch({host});
  const [filter, setFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(40);
  const [expanded, expand] = useState("");
  const [,refresh] = useState(0);
  const q = useDeferredValue(query.trim().toLowerCase());
  if (!sync.saved || sync.phase !== "done") return <p className="note">
    请先在「商品列表」完成已购同步。未保存的部分结果不会用于联网检查。
  </p>;

  const {history,items} = sync;
  const counts = new Map<PurchaseStatus,number>();
  const remaining: string[] = [];
  let alerts = 0;
  const hits = [];
  for (const row of items) {
    const r = purchaseResult(watch, history, row.id);
    counts.set(r.status, (counts.get(r.status) ?? 0) + 1);
    if (needsReview(r.status)) alerts++;
    if (r.status === "pending" || r.status === "failed") remaining.push(row.id);
    if (filter === "alerts" ? !needsReview(r.status) : filter !== "all" && filter !== r.status) continue;
    if (!q || row.id.includes(q) || row.title.toLowerCase().includes(q) || row.shop.toLowerCase().includes(q))
      hits.push({row, r});
  }
  const run = (ids: string[]) => void sync.check(() => watch.run(ids, history));
  const disabled = host.busy || watch.running || sync.busy;
  const alertCount = counts.get("new") ?? 0;
  return <div className="release-center">
    <p>已纳管商品与本地版本比较。未纳管商品首次记录公开版本，之后对照该基准。手动检查只请求 BOOTH 公开商品页，不下载文件。</p>
    <div className="release-tools">
      {watch.running ? watch.checkingPurchases &&
        <button className="outline-btn" onClick={() => watch.cancel()}>停止检查</button> :
        <button className="primary" disabled={disabled} onClick={() => run(items.map(x => x.id))}>检查全部已购 · {items.length}</button>}
      {!watch.running && remaining.length > 0 && remaining.length < items.length &&
        <button className="text-link" disabled={disabled} onClick={() => run(remaining)}>检查剩余和失败项 · {remaining.length}</button>}
      <button className="text-link" onClick={() => {setQuery(""); setFilter("alerts"); setLimit(40)}}>
        明确新版 {alertCount} · 公开版本上升 {counts.get("advanced") ?? 0} · 疑似更新 {counts.get("possible") ?? 0}
      </button>
    </div>
    {watch.running && <div role="status"><progress max={watch.total} value={watch.done}/>
      {watch.checkingPurchases ? "正在检查已购，关闭列表后继续" : "版本检查正在运行，请等待完成"} · {watch.done} / {watch.total}
    </div>}
    {watch.message && <small role="status">{watch.message}</small>}
    {(watch.warning || history.warning) && <small role="alert">{watch.warning || history.warning}</small>}
    {sync.missing > 0 && <small>仅检查已识别商品，另有 {sync.missing} 条下载库记录未识别。</small>}
    <div className="release-tools">
      <select aria-label="已购更新状态" value={filter} onChange={e => {setFilter(e.target.value); setLimit(40)}}>
        <option value="all">全部已购 · {items.length}</option>
        <option value="alerts">更新提醒 · {alerts}</option>
        {Object.entries(purchaseLabels).map(([key,label]) =>
          <option key={key} value={key}>{label} · {counts.get(key as PurchaseStatus) ?? 0}</option>)}
      </select>
      <input type="search" aria-label="搜索已购更新" placeholder="搜索商品、店铺或编号" value={query}
        onChange={e => {setQuery(e.target.value); setLimit(40)}}/>
    </div>
    <div className="release-list" key={filter+q}>
      {hits.slice(0,limit).map(({row,r}) => {
        const local = watch.groups.has(row.id);
        const opened = expanded === row.id;
        return <article className="release-row" key={row.id}>
          <button className="release-summary" aria-expanded={opened} onClick={() => expand(opened ? "" : row.id)}>
            <div><strong>{row.title}</strong>
              <small>#{row.id} · {local ? "本地" : "未纳管 · 基准"} {r.base || "未知"}　公开 {r.latest || "未知"}</small>
            </div>
            <span data-state={r.status === "advanced" ? "new" : r.status}>{purchaseLabels[r.status]}</span>
          </button>
          {opened && <div className="release-info">
            <p>{r.reason}</p>
            <small>{row.shop}{r.at && " · 上次检查 " + new Date(r.at).toLocaleString()}</small>
            <div className="release-tools">
              <button className="text-link" disabled={disabled} onClick={() => run([row.id])}>检查此商品</button>
              {local && <button className="text-link" onClick={() => host.openModal("versions:center",row.id)}>查看版本依据</button>}
              {r.status === "advanced" && <button className="text-link" disabled={disabled}
                onClick={() => { history.acknowledge(row.id); refresh(n => n+1) }}>标为已读，使用此版本作基准</button>}
              <button className="text-link" onClick={() => host.run(() => host.api.url("https://booth.pm/ja/items/"+row.id))}>查看 BOOTH</button>
            </div>
          </div>}
        </article>;
      })}
      {!hits.length && <p className="text-center py-6 muted">没有符合条件的商品</p>}
      {hits.length > limit && <button className="text-link my-3" onClick={() => setLimit(limit+40)}>再显示 40 件</button>}
    </div>
  </div>;
}
