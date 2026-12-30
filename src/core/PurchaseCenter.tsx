import { useDeferredValue, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { ExternalLink, LoaderCircle, ShoppingBag } from "lucide-react";
import { Modal, SegmentedControl } from "../ui";
import { matches } from "./extension";
import { registry } from "./registry";
import { useCoreHost } from "./host";
import { api, type Scan } from "./api";
import { cliConfig } from "./cliConfig";
import { itemId } from "./itemId";
import { PurchaseSync } from "./purchaseSync";

const sync = new PurchaseSync(api.purchases);
const size = 40;
const labels = {
  idle: "", loading: "正在读取本机缓存", login: "请在官方窗口登录并进入下载商品库",
  running: "后台读取中，可关闭此列表", paused: "已暂停", error: "同步停止",
  saving: "正在保存", review: "需要核对", done: "同步完成",
};

export function PurchaseButton({open}: {open: () => void}) {
  useSyncExternalStore(sync.subscribe, sync.version);
  return <button className="outline-btn toolbar-action" onClick={open} aria-label="BOOTH 已购"
    title={"BOOTH 已购" + (sync.checking ? " · 正在检查更新" : sync.busy ? " · " + labels[sync.phase] + " " + sync.count + " 件" : "")}>
    {sync.busy ? <LoaderCircle className="animate-spin"/> : <ShoppingBag/>}
    <span>已购{sync.busy && !sync.checking && sync.pages > 0 ? " " + sync.count : ""}</span>
    {(sync.phase === "error" || sync.phase === "review") && <b className="text-[var(--warn)]">!</b>}
  </button>;
}

export function PurchaseCenter({scan, close, view}: {scan: Scan; close: () => void; view: (rel:string) => void}) {
  useSyncExternalStore(sync.subscribe, sync.version);
  useEffect(() => { void sync.load() }, []);
  const host = useCoreHost();
  const panels = registry.purchasePanels.filter(p => matches(p, {host, sync}));
  const [tab, setTab] = useState(sync.checking ? panels[0]?.id ?? "" : "");
  const Panel = panels.find(p => p.id === tab)?.Component;
  const [query, setQuery] = useState("");
  const [filter, select] = useState("all");
  const [page, go] = useState(0);
  const [confirm, ask] = useState(false);
  const [error, report] = useState("");
  const local = useMemo(() => {
    const index = new Map<string, string[]>();
    for (const asset of scan.assets) {
      const id = itemId(asset.url);
      if (!id) continue;
      if (!index.has(id)) index.set(id, []);
      index.get(id)!.push(asset.rel_path);
    }
    return index;
  }, [scan.assets]);
  const rows = sync.items;
  const q = useDeferredValue(query.trim().toLowerCase());
  const hits = useMemo(() => rows.filter(row =>
    (filter === "all" || local.has(row.id) === (filter === "local")) &&
    (!q || row.id.includes(q) || row.title.toLowerCase().includes(q) || row.shop.toLowerCase().includes(q))
  ), [rows, local, filter, q]);
  const last = Math.max(0, Math.ceil(hits.length / size) - 1);
  const current = Math.min(page, last);
  const phase = sync.phase;
  const resume = phase === "paused" || phase === "error";
  const config = sync.saved && sync.path && cliConfig(scan.cli_path, scan.library_root, sync.path);
  return <Modal title="BOOTH 已购" size="wide" close={close}>
    {!!panels.length && <div className="mb-3">
      <SegmentedControl label="已购视图" value={tab} onChange={setTab}
        options={[{value:"",label:"商品列表"}, ...panels.map(p => ({value:p.id,label:p.title}))]}/>
    </div>}
    {Panel ? <Panel host={host} sync={sync}/> : <div className="flex flex-col gap-3">
      <p className="subtle">读取 BOOTH 下载商品库，按商品编号对照当前资源库。只保存在本机，不下载或导入素材。</p>
      <div className="flex flex-wrap gap-2">
        {sync.checking ? <small>已购版本检查中，可在「检查更新」查看进度或停止。</small> : sync.busy ? (phase === "running" || phase === "login") &&
          <button className="outline-btn" onClick={() => sync.pause()}>暂停读取</button> :
          phase === "review" ? <>
            <button className="primary" onClick={() => void sync.disconnect()}>保留旧缓存</button>
            <button className="danger" onClick={() => void sync.accept()}>确认替换缓存</button>
          </> : <>
            {resume && <button className="primary" onClick={() => void sync.resume()}>{sync.pages ? "继续读取" : "重试"}</button>}
            {sync.saved && <button className={resume ? "outline-btn" : "primary"} onClick={() => void sync.start("incremental")}>增量同步</button>}
            <button className={sync.saved || resume ? "outline-btn" : "primary"} onClick={() => void sync.start("full")}>
              {sync.saved ? "全量复查" : resume ? "从头读取" : "登录 BOOTH 并读取"}
            </button>
          </>}
        {phase === "login" && <button className="outline-btn" onClick={() => {
          report(""); void api.purchases({action:"returnToLibrary"}).catch(e => report(String(e)));
        }}>已登录，返回下载库</button>}
        {!sync.busy && phase !== "review" && sync.session &&
          <button className="outline-btn" onClick={() => void sync.disconnect()}>结束会话</button>}
        {!sync.busy && (sync.saved || phase === "error") &&
          <button className="subtle ml-auto" onClick={() => ask(true)}>清除缓存</button>}
      </div>
      {confirm && !sync.busy && <div className="note flex flex-wrap gap-3 items-center">
        结束会话并清除本机已购记录和未纳管商品的版本基准？本地素材不受影响。
        <button className="danger" onClick={() => {ask(false); void sync.clear()}}>确认清除</button>
        <button onClick={() => ask(false)}>取消</button>
      </div>}
      <div aria-live="polite" className="text-sm">
        {phase !== "done" || sync.pages > 0 ? labels[phase] : sync.saved ? "上次缓存" : "尚未同步"}
        {sync.pages > 0 && " · 已读 " + sync.pages + " 页 / " + sync.count + " 件 · 新增 " + sync.added + " · 变化 " + sync.changed}
        {sync.early && phase === "done" && " · 已复用后续缓存"}
        {sync.saved && <small className="block mt-1">缓存时间 {new Date(sync.saved).toLocaleString()} · 换账号前请清除缓存。较早的变动请用全量复查。</small>}
      </div>
      {phase === "review" && <p className="note">上次的 {sync.removed} 件未出现，另有 {sync.missing} 条无法识别。请核对账号和下方列表后再替换。</p>}
      {phase === "done" && sync.missing > 0 && <p className="note">{sync.missing} 条记录未能识别</p>}
      {(error || sync.error) && <p role="alert" className="note">{sync.error || error}</p>}
      {rows.length > 0 && <>
        <div className="flex gap-2 items-center">
          <input className="min-w-0 flex-1" value={query} placeholder="搜索商品、店铺或编号" onChange={e => {setQuery(e.target.value); go(0)}}/>
          <select aria-label="纳管状态" value={filter} onChange={e => {select(e.target.value); go(0)}}>
            <option value="all">全部商品</option><option value="local">已纳管</option><option value="missing">未匹配到本地</option>
          </select>
        </div>
        <div key={current} className="max-h-[40vh] overflow-auto">
          {!hits.length && <p className="subtle py-3">没有符合条件的商品</p>}
          {hits.slice(current * size, (current + 1) * size).map(row => {
            const paths = local.get(row.id);
            return <div key={row.id} className="flex items-center gap-3 border-b border-[var(--line)] py-2">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm" title={row.title}>{row.title}</p>
                <small className="block truncate">#{row.id}　{row.shop}</small>
              </div>
              {paths ? <button title={paths[0]} className="text-link shrink-0" onClick={() => { close(); view(paths[0]) }}>
                已纳管{paths.length > 1 ? " × " + paths.length : ""}
              </button> : <small>未匹配到本地</small>}
              <button className="icon" title="打开 BOOTH 商品页" onClick={() => {
                report(""); void api.url("https://booth.pm/ja/items/" + row.id).catch(e => report(String(e)));
              }}><ExternalLink/></button>
            </div>;
          })}
        </div>
        <div className="flex items-center gap-3 text-sm">
          <small className="mr-auto">{hits.length} / {rows.length} 件</small>
          <button disabled={!current} onClick={() => go(current - 1)}>上一页</button>
          {current + 1} / {last + 1}
          <button disabled={current >= last} onClick={() => go(current + 1)}>下一页</button>
        </div>
      </>}
      {!!config && <details className="subtle">
        <summary className="cursor-pointer">可选 · 向 MCP 开放已购缓存</summary>
        <p className="my-2">仅在使用以下配置启动后，AI 才能查询此文件中的已购记录，包括以后同步的内容。请勿公开配置和缓存。</p>
        <textarea aria-label="已购 MCP 配置" readOnly rows={6} className="w-full" value={config.mcp}/>
      </details>}
    </div>}
  </Modal>;
}
