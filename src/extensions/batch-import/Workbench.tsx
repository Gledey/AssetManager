import { useMemo, useRef, useState } from "react";
import { labels, partitionRows, readPaths, reviewKey, reviewKind } from "./review";
import { adoptMatcher } from "virtual:modules";
import type { HostProps } from "../../core/extension";
import type { WorkbenchProps } from "../../core/UntrackedDrawer";
import { itemId } from "../../core/itemId";
import { ActionBar, Modal, StatusBanner } from "../../ui";
import { BatchProgress, BatchTable } from "./BatchTable";
import { File, Folder } from "lucide-react";
import { mergeSummary } from "../../core/merge";
import { importBatch } from "./importBatch";
import { useVersions } from "./useVersions";
import { directoryId, discoveryGroups, directoryRow, mapDirectories, selectionKey, syncManualRows, type DirectoryRow } from "./directories";

type Matcher = NonNullable<typeof adoptMatcher>;
type Products = ReturnType<Matcher["useLibraryProducts"]>;
type Props = WorkbenchProps & HostProps;

export function Workbench(props: WorkbenchProps & HostProps) {
  return adoptMatcher ? <Recognized key={props.host.revision} {...props} matcher={adoptMatcher}/> : <Directories {...props}/>;
}

function Recognized({ matcher, ...props }: Props & { matcher: Matcher }) {
  const products = matcher.useLibraryProducts(props.scan);
  const changes = matcher.useReview(props.scan);
  const [epoch] = useState(changes.epoch);
  if (products.loading) return <Modal size="wide" title="待处理中心" busy={props.busy} close={props.close}>
    <button className="outline-btn" disabled={props.busy} onClick={()=>props.host.openModal("booth-adopt:tasks")}>历史任务 · 重试与撤销</button>
    {props.before}
    <BatchProgress label="正在匹配商品…">
      {products.notice}
      {matcher.services().catalog && products.notice && <button className="text-link" onClick={products.skip}>
        跳过核验，先看本地结果</button>}
    </BatchProgress>
  </Modal>;
  return <Directories {...props} products={products} changes={changes} stale={epoch!==changes.epoch}/>;
}

function Directories({ scan, close, create, run, refresh, busy, host, before, after, resolve, ignoreAll, products, changes, stale }:
  Props & { products?: Products; changes?: ReturnType<Matcher["useReview"]>; stale?: boolean }) {
  const root = scan.library_root;
  const dirs = scan.untracked_dirs;
  const paths = useMemo(() => dirs.map(d => d.rel_path), [dirs]);
  const known = useMemo(() => new Set(scan.assets.map(a => itemId(a.url)).filter(Boolean)), [scan]);
  const [rows, setRows] = useState<DirectoryRow[]>(() => {
    if (!products) return syncManualRows([], dirs);
    const ready = new Set(products.groups.filter(g => g.ready).flatMap(g => g.entries));
    return dirs.map((entry, i) => {
      const row = directoryRow([entry], products.matches?.[i], ready.has(entry), true);
      row.files[0].version = products.versions[i] ?? "";
      return row;
    });
  });
  const [tasks,setTasks] = useState(false);
  const [filter,setFilter] = useState<keyof typeof labels>("all");
  const storageKey = "review-later:" + root;
  const [deferred,setDeferred] = useState(()=>readPaths(storageKey));
  const [storageError,setStorageError] = useState("");
  const {active,later} = useMemo(()=>partitionRows(rows,deferred),[rows,deferred]);
  const hidden = new Set(later.map(row=>row.path));
  const buckets = new Map<keyof typeof labels,DirectoryRow[]>();
  for (const key of Object.keys(labels) as (keyof typeof labels)[]) buckets.set(key,[]);
  buckets.set("all",active);
  buckets.set("later",later);
  for (const row of active) if (!row.result) buckets.get(reviewKind(row,known))!.push(row);
  const hasChange = (r:DirectoryRow) => !stale && changes?.changed.has(r.path);
  buckets.set("changed",rows.filter(hasChange));
  const visible = buckets.get(filter)!;
  const shown = new Set(visible);
  function postpone(row:DirectoryRow) {
    const key = reviewKey(row);
    const next = new Set(deferred);
    const restore = hidden.has(row.path);
    setRows(rows.map(item=>{
      if (item.result || reviewKey(item)!==key) return item;
      if (restore) next.delete(item.path);
      else next.add(item.path);
      return {...item,checked:false};
    }));
    setDeferred(next);
    try {
      localStorage.setItem(storageKey,JSON.stringify([...next]));
      setStorageError("");
    } catch { setStorageError("无法保存稍后处理列表，本次更改仅在当前预览有效。"); }
  }
  const [previousDirs, setPreviousDirs] = useState(dirs);
  // Reconcile before rendering children so the table and the submit plan use the same paths.
  if (!products && previousDirs !== dirs) {
    setPreviousDirs(dirs);
    setRows(syncManualRows(rows, dirs));
  }
  const detecting = useVersions(host, paths, setRows, !!products, true);
  const [confirm, setConfirm] = useState(false);
  const [dialog, setDialog] = useState(false);
  const [total, setTotal] = useState(0);
  const [progress, setProgress] = useState(0);
  const [message, setMessage] = useState("");
  const [expanded, setExpanded] = useState("");
  const [preferred, setPreferred] = useState(new Map<string, string>());
  const [targets, setTargets] = useState(new Map<string, string>());
  const created = useRef<{ rel_path: string; url: string }[]>([]);
  const [working, setWorking] = useState(false);
  const stopped = useRef(false);
  const dirty = useRef(false);
  const disabled = busy || dialog || working;
  const { groups, byKey, pending, chosen, review } = useMemo(() => {
    const groups = discoveryGroups(active, preferred);
    const byKey = new Map(groups.map(group => [group.key, group]));
    const pending: DirectoryRow[] = [], chosen: DirectoryRow[] = [];
    for (const row of active) {
      if (row.result) continue;
      const group = byKey.get(selectionKey(row));
      if (group) chosen.push(row);
      if (!group || row.error || group.collision) pending.push(row);
    }
    const first = new Map<string, DirectoryRow>();
    for (const row of chosen) {
      const key = selectionKey(row);
      if (!first.has(key)) first.set(key, row);
    }
    return { groups, byKey, pending, chosen, review: [...first.values()] };
  }, [active, preferred]);
  const search = adoptMatcher?.services().search;
  const searchable = (r: DirectoryRow) => !r.result && !r.checked && !r.edited && !r.entries[0].folder_id && !hidden.has(r.path) && !(r.matches[0]?.confident && known.has(directoryId(r)));
  function patch(row: DirectoryRow, changes: Partial<DirectoryRow>) {
    setRows(old => old.map(r => r.path === row.path ? { ...r, error: undefined, ...changes, edited: true } : r));
  }
  function finish() {
    close();
    if (dirty.current) run(refresh);
  }
  const commit = () => run(async () => {
    stopped.current = false;
    setConfirm(false);
    setTotal(groups.length * 2);
    setProgress(0);
    setWorking(true);
    const mark = (key: string, update: (r: DirectoryRow) => Partial<DirectoryRow>) =>
      setRows(old => old.map(r => selectionKey(r) === key ? { ...r, ...update(r) } : r));
    try {
      setMessage(await importBatch(host, groups, undefined, created.current, {
        stopped: () => stopped.current,
        status(text, count) { setProgress(count); setMessage(text); },
        preview(key, target) {
          setTargets(old => new Map(old).set(key, target));
          mark(key, () => ({ error: undefined }));
        },
        success(key, result, merge) {
          dirty.current = true;
          const skipped = new Set(merge?.skipped);
          mark(key, r => ({ result, checked: false, error: undefined,
            summary: skipped.has(r.path) ? "已跳过 · 来源留在原位" : merge ? "已合并 · " + mergeSummary(merge) : "已新建" }));
        },
        failure(key, error) { mark(key, () => ({ error })); },
        writing() { dirty.current = true; },
      }, "adopt"));
    } catch (error) { setMessage(String(error)); }
    finally { setWorking(false); }
  });
  if (tasks && adoptMatcher) return <adoptMatcher.TaskCenter host={host} back={()=>setTasks(false)}/>;
  return <Modal size="wide" title={adoptMatcher ? "待处理中心" : "新发现"} close={finish} busy={disabled}>
    {!confirm && !dirty.current && !working && <ActionBar>
      {adoptMatcher && <button className="outline-btn" disabled={disabled} onClick={()=>setTasks(true)}>历史任务 · 重试与撤销</button>}
      {!!scan.ignored_count && <button className="text-link" disabled={disabled} onClick={()=>run(async()=>{
        await host.api.clearIgnored();
        await refresh();
      })}>恢复全部已忽略项 ({scan.ignored_count})</button>}
    </ActionBar>}
    {!confirm && !dirty.current && !working && filter==="all" && before}
    {changes?.pending && <StatusBanner>正在本机复查更新后的商品目录…</StatusBanner>}
    {stale && <StatusBanner>目录已更新，已保留当前预览和选择。重新打开待处理中心可查看最新结果。</StatusBanner>}
    <StatusBanner error>{changes?.error}</StatusBanner>
    <StatusBanner error>{storageError}</StatusBanner>
    <div className="batch-import space-y-3">
      <h3>{confirm ? "复核移动纳管" : "未纳管文件与文件夹"} · {confirm ? chosen.length : paths.length} 项</h3>
      <p className="note">按原分类和商品编号合组。优先使用推荐分类，无推荐时留在原分类。
        单个文件夹按商品名改名，其他来源移入商品目录。目标分类已有该商品时合并，跳过项留在原位。
        本次移动不生成可撤销的历史任务。</p>
      {!confirm && <ActionBar>
        {[...buckets].map(([key,list])=>(key!=="changed" || !!adoptMatcher?.services().catalog) && (products || ["all","failed","later"].includes(key)) &&
          <button type="button" key={key} disabled={disabled} aria-pressed={filter===key}
            className={filter===key?"primary":"outline-btn"} onClick={()=>setFilter(key)}>{labels[key]} {list.length}</button>)}
      </ActionBar>}
      {!confirm && filter==="changed" && !stale && changes && !!changes.changed.size &&
        <button className="text-link" disabled={disabled || changes.pending} onClick={()=>{
          changes.dismiss(); setFilter("all");
        }}>将本库全部变化标为已读</button>}
      {!confirm && filter==="all" && search && products && <search.NameLookup busy={disabled} paths={pending.filter(searchable).map(r => r.path)}
        apply={data => {
          if (disabled) return;
          setRows(old => old.map(row => {
            if (!searchable(row)) return row;
            const matches = search.rerank(row.path, row.matches, data, products.evidence.current.get(row.path), products.learned);
            if (matches === row.matches) return row;
            const next = directoryRow(row.entries, matches, false, true);
            next.files[0].version = row.files[0].version;
            return next;
          }));
        }}/>}
      <BatchTable key={confirm ? "confirm" : filter} mode="adopt" paths={paths} rows={confirm ? review : visible}
        unresolved={pending.filter(row=>shown.has(row))}
        busy={disabled} dialog={setDialog} confirming={confirm} automatic={!!adoptMatcher}
        summary={<>{paths.length} 项 · 跨筛选已选 {chosen.length} 项 · {groups.length} 件商品</>}
        status={working
          ? <BatchProgress label={message} value={progress} total={total}
              stop={{ text: "停止后续纳管", action: () => { stopped.current = true; setMessage("当前项完成后停止"); } }}/>
          : <StatusBanner>{message || products?.notice}</StatusBanner>}
        apply={matched => {
          const { rows: next, filled, conflicts } = mapDirectories(rows, new Map([...matched].filter(([path])=>!hidden.has(path))));
          setRows(next);
          setExpanded("");
          return { filled, conflicts };
        }}
        clearable={active.some(r => !r.result && (r.checked || r.link || (adoptMatcher && r.choice && !r.entries[0].folder_id)))}
        clear={() => setRows(old => old.map(r => r.result || hidden.has(r.path) ? r : ({
          ...r, checked: false, link: "", edited: true, error: undefined,
          choice: r.entries[0].folder_id ? r.choice : adoptMatcher ? "" : "manual",
        })))}
        tools={<>
          {detecting && <small>正在检测本地版本…</small>}
          {adoptMatcher && <button type="button" className="text-link" disabled={disabled}
            onClick={() => setRows(rows.map(r => !r.result && !hidden.has(r.path) && r.recommended && !r.checked && r.matches[0] && !known.has(r.matches[0].id)
              ? { ...r, choice: r.matches[0].id, checked: true, link: "", error: undefined } : r))}>选中高置信项</button>}
        </>}
        render={(row, editor) => {
          if (!confirm && hidden.has(row.path)) return <>
            <strong className="break-all">{row.path}</strong>
            <small>{hasChange(row) && "识别有变化 · "}{row.matches[0]?.title || "未识别"} · 本组已暂停</small>
            <button type="button" className="text-link" onClick={()=>postpone(row)}>恢复到待处理</button>
          </>;
          const id = directoryId(row);
          const match = row.matches.find(m => m.id === id);
          const entry = row.entries[0], locked = entry.folder_id;
          const Icon = entry.is_dir ? Folder : File;
          const key = selectionKey(row);
          const group = byKey.get(key);
          const target = targets.get(key);
          return <>
            <label className="flex items-center gap-2">
              {!row.result && !confirm && adoptMatcher && <input type="checkbox" disabled={!id} checked={!!id && row.checked}
                onChange={e => patch(row, { checked: e.target.checked })}/>}
              <Icon size={16} aria-label={entry.is_dir ? "文件夹" : "文件"}/>
              <strong className="break-all">{row.path}</strong>
              {hasChange(row) && <small className="badge">识别有变化</small>}
              {row.files[0].version && <small>本地版本 · {row.files[0].version}</small>}
            </label>
            {row.result ? <small className="break-all">{row.summary} · {row.result}</small> : <>
              {locked && <small>目录编号锁定 #{locked}</small>}
              {match && !confirm && <small>{match.reason}</small>}
              {id && (adoptMatcher || confirm) && <span>{match?.title === "BOOTH #" + id ? match.title : (match?.title || "BOOTH") + " #" + id} {match?.shop}</span>}
              {known.has(id) && <small>库中已有该商品，按最终目标分类判断是否合并。</small>}
              {target !== undefined && <small>上次预检目标分类 · {target || "根目录"}</small>}
              {group && group.members.length > 1 && <>
                {confirm && <div className="max-h-36 overflow-auto">{group.members.map(m =>
                  <small key={m.path} className="block break-all">{m.path} · {m.version || "未识别版本"}</small>)}</div>}
                <button type="button" className="text-link break-all" onClick={() => setExpanded(expanded === row.path ? "" : row.path)}>
                  {expanded === row.path ? "收起" : "查看"}同组 {group.members.length} 项 · 版本源 {group.source.path}</button>
                {expanded === row.path && <label className="field">整件商品的版本号取自
                  <select value={group.source.path} onChange={e => setPreferred(new Map(preferred).set(key, e.target.value))}>
                    {group.members.map(m => <option key={m.path} value={m.path}>{m.version || "未识别版本"} · {m.path}</option>)}
                  </select>
                </label>}
                {group.collision && <small>来源重名，新建时请拆分或跳过其中一项。</small>}
              </>}
              {!confirm && <>
                {editor(id, changes => patch(row, { ...changes, checked: !!directoryId({ ...row, ...changes }) }), !!locked)}
                {adoptMatcher && !locked && <adoptMatcher.Feedback root={root} path={row.path} busy={disabled} id={id}
                  reject={() => patch(row, { matches: row.matches.filter(m => m.id !== id), choice: "", link: "", checked: false, recommended: false })}/>}
                <ActionBar>
                  <button type="button" className="text-link" onClick={()=>postpone(row)}>本组稍后处理</button>
                  <button className="outline-btn" disabled={dirty.current} title={dirty.current ? "请先完成并刷新" : undefined} onClick={() => create(row.path)}>手动纳管</button>
                  {entry.is_dir && <button className="outline-btn" onClick={() => resolve(row.path)}>确认为分类</button>}
                  <button className="subtle" onClick={() => resolve(row.path, true)}>忽略</button>
                </ActionBar>
              </>}
              {row.error && <small role="alert" className="break-all">{row.error}</small>}
            </>}
          </>;
        }}/>
    </div>
    {!working && <footer className="mt-4">
      {!confirm && !dirty.current && !later.length && filter==="all" && ignoreAll && <button type="button" className="subtle mr-auto"
        disabled={disabled} onClick={ignoreAll}>忽略全部未纳管项</button>}
      {confirm ? <button className="outline-btn" disabled={disabled} onClick={() => setConfirm(false)}>返回预览</button>
        : dirty.current && <button className="outline-btn" disabled={disabled} onClick={finish}>完成并刷新</button>}
      <button className="primary" disabled={disabled || !groups.length || chosen.length > 10000}
        onClick={confirm ? commit : () => setConfirm(true)}>
        {confirm ? "确认移动纳管" : "批量纳管"} {groups.length} 件商品</button>
    </footer>}
    {chosen.length > 10000 && <StatusBanner error>每批最多 10000 项，请减少选择。</StatusBanner>}
    {!confirm && !dirty.current && !working && after}
  </Modal>;
}
