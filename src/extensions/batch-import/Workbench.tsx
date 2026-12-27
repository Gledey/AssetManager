import { useMemo, useRef, useState } from "react";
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
  if (products.loading) return <Modal size="wide" title="新发现" busy={props.busy} close={props.close}>
    {props.before}
    <BatchProgress label="正在匹配商品…">
      {products.notice}
      {matcher.services().catalog && products.notice && <button className="text-link" onClick={products.skip}>
        跳过核验，先看本地结果</button>}
    </BatchProgress>
  </Modal>;
  return <Directories {...props} products={products}/>;
}

function Directories({ scan, close, create, run, refresh, busy, host, before, after, resolve, ignoreAll, products }:
  Props & { products?: Products }) {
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
    const groups = discoveryGroups(rows, preferred);
    const byKey = new Map(groups.map(group => [group.key, group]));
    const pending: DirectoryRow[] = [], chosen: DirectoryRow[] = [];
    for (const row of rows) {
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
  }, [rows, preferred]);
  const search = adoptMatcher?.services().search;
  const searchable = (r: DirectoryRow) => !r.result && !r.checked && !r.edited && !r.entries[0].folder_id && !known.has(directoryId(r));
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
  return <Modal size="wide" title="新发现" close={finish} busy={disabled}>
    {!confirm && !dirty.current && !working && before}
    <div className="batch-import space-y-3">
      <h3>{confirm ? "复核移动纳管" : "未纳管文件与文件夹"} · {confirm ? chosen.length : paths.length} 项</h3>
      <p className="note">按原分类和商品编号合组。优先使用推荐分类，无推荐时留在原分类。
        单个文件夹按商品名改名，其他来源移入商品目录。目标分类已有该商品时合并，跳过项留在原位。
        本次移动不生成可撤销的历史任务。</p>
      {!confirm && search && products && <search.NameLookup busy={disabled} paths={pending.filter(searchable).map(r => r.path)}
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
      <BatchTable key={String(confirm)} mode="adopt" paths={paths} rows={confirm ? review : rows} unresolved={pending}
        busy={disabled} dialog={setDialog} confirming={confirm} automatic={!!adoptMatcher}
        summary={<>{paths.length} 项 · 已选 {chosen.length} 项 · {groups.length} 件商品</>}
        status={working
          ? <BatchProgress label={message} value={progress} total={total}
              stop={{ text: "停止后续纳管", action: () => { stopped.current = true; setMessage("当前项完成后停止"); } }}/>
          : <StatusBanner>{message || products?.notice}</StatusBanner>}
        apply={matched => {
          const { rows: next, filled, conflicts } = mapDirectories(rows, matched);
          setRows(next);
          setExpanded("");
          return { filled, conflicts };
        }}
        clearable={rows.some(r => !r.result && (r.checked || r.link || (adoptMatcher && r.choice && !r.entries[0].folder_id)))}
        clear={() => setRows(old => old.map(r => r.result ? r : ({
          ...r, checked: false, link: "", edited: true, error: undefined,
          choice: r.entries[0].folder_id ? r.choice : adoptMatcher ? "" : "manual",
        })))}
        tools={<>
          {detecting && <small>正在检测本地版本…</small>}
          {adoptMatcher && <button type="button" className="text-link" disabled={disabled}
            onClick={() => setRows(rows.map(r => !r.result && r.recommended && !r.checked && r.matches[0] && !known.has(r.matches[0].id)
              ? { ...r, choice: r.matches[0].id, checked: true, link: "", error: undefined } : r))}>选中高置信项</button>}
        </>}
        render={(row, editor) => {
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
      {!confirm && !dirty.current && ignoreAll && <button type="button" className="subtle mr-auto"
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
