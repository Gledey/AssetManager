import { useEffect, useMemo, useRef, useState } from "react";
import type { ModalProps } from "../../core/extension";
import { leaf, parent } from "../../core/api";
import { Modal, ProgressPanel, StatusBanner, ActionBar } from "../../ui";
import { batchMatcher } from "virtual:modules";
import { findDuplicateInCategory, findOtherDuplicates, itemId } from "../../core/itemId";
import { mergeSummary } from "../../core/merge";
import type { Candidate } from "../product";
import { importBatch } from "./importBatch";
import { groupVersions } from "./versionGroups";
import { exportBatchMapping, importBatchMapping } from "./api";
import { applyBatchMapping, fillRows, mappingKeys, type Row } from "./mapping";

interface BatchPayload {
  paths: string[];
  sources: string[];
  root?: string;
  category?: string;
}

function selected(row: Row) {
  return row.choice === "manual" ? (row.link ? itemId(row.link) : "") : row.choice;
}

function productLabel(p: Candidate) {
  return p.title === "BOOTH #" + p.id ? p.title : [p.title, p.shop, "#" + p.id].filter(Boolean).join(" · ");
}

export function BatchImport({ host, payload }: ModalProps) {
  const { paths, sources, root, category } = payload as BatchPayload;
  const { root: libraryRoot, finishImport: done } = host;
  const assets = host.scan!.assets;
  const back = () => host.openCreate({ sources, category, forceSingle: true });
  const [rows, setRows] = useState<Row[]>(() => batchMatcher ? [] : paths.map(path => ({
    path, files: [{ path, version: "", matches: [] }], matches: [], choice: "manual",
  })));
  const [failed, setFailed] = useState(false);
  const [total, setTotal] = useState(0);
  const [processed, setProcessed] = useState(0);
  const [message, setMessage] = useState(batchMatcher ? "正在读取本机线索…" : "请填写 BOOTH 商品链接，或导入映射表。留空将跳过该项。");
  const locked = useRef(false);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState("");
  const [review, setReview] = useState(false);
  const [page, setPage] = useState(0);
  const [expanded, setExpanded] = useState("");
  const [preferred, setPreferred] = useState(new Map<string, string>());
  const stop = useRef(false);
  const keys = useMemo(() => mappingKeys(paths, root), [paths, root]);
  const [dialog, setDialog] = useState(false);
  const [detecting, setDetecting] = useState(!batchMatcher);
  useEffect(() => {
    if (batchMatcher) return;
    let cancelled = false;
    async function detect() {
      for (let i = 0; i < paths.length && !cancelled; i += 32) {
        const block = paths.slice(i, i + 32);
        const versions = await Promise.all(block.map(path => host.api.version([path]).catch(() => "")));
        if (cancelled) return;
        if (!versions.some(Boolean)) continue;
        setRows(old => {
          const next = [...old];
          versions.forEach((version, j) => {
            const row = old[i + j];
            if (version && !row.result) next[i + j] = { ...row, files: [{ ...row.files[0], version }] };
          });
          return next;
        });
      }
      if (!cancelled) setDetecting(false);
    }
    void detect();
    return () => { cancelled = true; };
  }, [paths, host.api]);

  async function mapping(save: boolean) {
    if (locked.current) return;
    locked.current = true;
    setDialog(true);
    try {
      if (save) {
        const items = paths.map(path => keys.get(path)!);
        const file = await exportBatchMapping(items);
        if (!file) return;
        setMessage("已导出空链接映射表至 " + file + (items.some(k => k.includes("/")) ? " · 同名项已附带路径区分" : ""));
      } else {
        const entries = await importBatchMapping();
        if (!entries) return;
        const { matched, empty, invalid, unmatched, ambiguous } = applyBatchMapping(paths, entries, root);
        for (const row of rows) if (row.result) for (const file of row.files) matched.delete(file.path);
        setRows(old => fillRows(old, matched));
        setReview(false);
        setPage(0);
        setExpanded("");
        setMessage("已填入 " + matched.size + " 项链接 · 空链接跳过 " + empty + " 项 · 未匹配 " + unmatched +
          " 项 · 无效链接 " + invalid + " 项 · 同名歧义 " + ambiguous + " 项");
      }
      setFailed(false);
    } catch (error) {
      setFailed(true);
      setMessage(String(error));
    } finally {
      setDialog(false);
      locked.current = false;
    }
  }

  const created = useRef<{ rel_path: string; url: string }[]>([]);
  const [targets, setTargets] = useState(new Map<string, string>());
  const available = [...assets, ...created.current];
  const completed = rows.filter(row => row.result);
  const existingIds = useMemo(() => assets.map(a => itemId(a.url)), [assets]);
  const known = new Set([...existingIds, ...completed.map(selected)]);
  const groups = useMemo(() => groupVersions(rows.flatMap(row => {
    const id = !row.result && selected(row);
    return id ? row.files.map(file => ({ id, path: file.path, version: file.version })) : [];
  }), preferred), [rows, preferred]);
  const byId = new Map(groups.map(g => [g.id, g]));
  function needsReview(row: Row) {
    const id = selected(row);
    return !row.result && (row.error || byId.get(id)?.collision ||
      (!id && (row.choice === "manual" || !known.has(row.matches[0]?.id))));
  }
  const unresolved = rows.filter(needsReview);
  // Keep the editor mounted as the user types the remaining digits of a valid ID.
  const visible = !review ? rows : editing
    ? rows.filter(row => row.path === editing || needsReview(row)) : unresolved;
  const lastPage = Math.max(0, Math.ceil(visible.length / 40) - 1);
  const currentPage = Math.min(page, lastPage);
  const relative = (path: string) => root && path.toLowerCase().startsWith(root.toLowerCase())
    ? path.slice(root.length).replace(/^[\\/]+/, "") : path;
  function patch(path: string, changes: Partial<Row>) {
    setRows(old => old.map(row => row.path === path ? { ...row, ...changes } : row));
  }
  function finish() {
    const result = completed.at(-1)?.result;
    if (result) void done(parent(result), result);
    else back();
  }
  async function submit() {
    if (locked.current || !groups.length) return;
    locked.current = true;
    setFailed(false);
    stop.current = false;
    setTotal(groups.length * 2);
    setProcessed(0);
    setBusy(true);
    const mark = (id: string, changes: Partial<Row>) => setRows(old => old.map(row =>
      !row.result && selected(row) === id ? { ...row, ...changes } : row));
    try {
      setMessage(await importBatch(host, groups, category, created.current, {
        stopped: () => stop.current,
        status(text, count) { setProcessed(count); setMessage(text); },
        preview(id, target) {
          setTargets(previous => new Map(previous).set(id, target));
          mark(id, { error: undefined });
        },
        success(id, result, merge) {
          mark(id, { result, error: undefined, summary: merge ? "已合并 · " + mergeSummary(merge) : "已新建" });
        },
        failure: (id, error) => mark(id, { error }),
      }));
    } catch (error) {
      setMessage(String(error));
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  return <Modal size="wide" title={batchMatcher ? "批量识别商品" : "批量导入商品"} busy={busy || dialog} close={finish}>
    <div className="batch-import space-y-3">
      {batchMatcher && <batchMatcher.Matcher host={host} paths={paths} root={root} busy={busy || dialog}
        ready={!!rows.length} unresolved={unresolved} known={known} setRows={setRows} setFailed={setFailed} setMessage={setMessage}/>}
      <p className="note">选中同一商品的多份文件会一起入库，保留全部源文件。
        {category === undefined ? "按商品分别确定分类，无推荐时存入" + (host.activeCategory || "根目录") : "统一存入" + (category || "根目录")}。</p>
      <ActionBar>
        <button type="button" className="outline-btn" disabled={busy || dialog || !rows.length}
          onClick={() => mapping(true)}>导出映射表 (.toml)</button>
        <button type="button" className="outline-btn" disabled={busy || dialog || !rows.length}
          onClick={() => mapping(false)}>导入映射表 (.toml)</button>
        {detecting && <small>正在检测本地版本…</small>}
      </ActionBar>
      <ActionBar>
        <strong>{paths.length} 项 → {rows.length} 组 · 已选 {groups.length} 件 · 成功 {completed.length} 组 · 待核对 {unresolved.length} 组</strong>
        <button type="button" className="text-link" disabled={busy} onClick={() => { setReview(!review); setPage(0); }}>
          {review ? "显示全部" : batchMatcher ? "只看待核对" : "只看未填或异常"}</button>
        {batchMatcher && <button type="button" className="text-link" disabled={busy || !rows.length} onClick={() => {
          setRows(rows.map(row => {
            const top = row.matches[0];
            if (row.result || row.choice || !top?.confident || known.has(top.id)) return row;
            return { ...row, choice: top.id };
          }));
        }}>选中高置信项（跳过库内已有）</button>}
        <button type="button" disabled={busy || !rows.some(r => !r.result && (r.link || selected(r)))} className="text-link"
          onClick={() => setRows(old => old.map(row => row.result ? row : {
            ...row, choice: batchMatcher ? "" : "manual", link: "", edited: true, error: undefined,
          }))}>{batchMatcher ? "清空选择" : "清空链接"}</button>
      </ActionBar>
      {busy || (!failed && !rows.length)
        ? <ProgressPanel label={message} value={busy ? processed : undefined} total={busy ? total : undefined}/>
        : <StatusBanner error={failed}>{message}</StatusBanner>}
      {lastPage > 0 && <div className="flex gap-3">
        <button type="button" disabled={!currentPage} onClick={() => setPage(currentPage-1)}>上一页</button>
        <span>{currentPage+1} / {lastPage+1}</span>
        <button type="button" disabled={currentPage===lastPage} onClick={() => setPage(currentPage+1)}>下一页</button>
      </div>}
      <fieldset key={String(review)+currentPage} disabled={busy || dialog} className="space-y-3 max-h-[48vh] overflow-auto">
        {visible.slice(currentPage*40, currentPage*40+40).map(row => {
          const id = selected(row);
          const group = byId.get(id);
          const target = category ?? targets.get(id);
          const merge = id && target !== undefined && findDuplicateInCategory(available, id, target);
          const others = id && !merge && target !== undefined ? findOtherDuplicates(available, id, target) : [];
          const many = row.files.length > 1 || (group?.members.length ?? 0) > 1;
          return <div className="field batch-row" key={row.path}>
          <strong className="break-all" title={row.path}>{batchMatcher ? relative(row.path) : keys.get(row.path)}</strong>
          {many && <button type="button" className="text-link" onClick={() => setExpanded(expanded === row.path ? "" : row.path)}>
            {expanded === row.path ? "收起" : "查看"} {group?.members.length ?? row.files.length} 项
            {group?.source.version && " · 版本 " + group.source.version}
          </button>}
          {group?.collision && <small>来源重名。合并时可选择保留两者，新建时请拆分或跳过其中一项。</small>}
          {many && expanded === row.path && <>
            {group && <label className="field">整件商品的版本号取自
              <select value={group.source.path} onChange={e => setPreferred(new Map(preferred).set(group.id, e.target.value))}>
                {group.members.map(m => <option key={m.path} value={m.path}>
                  {m.version || "未识别版本"} · {relative(m.path)}
                </option>)}
              </select>
            </label>}
            {row.files.length > 1 && <small>当前行文件（拆开仅作用于本行）</small>}
            <div className="max-h-36 overflow-auto">{row.files.map(file =>
              <small key={file.path} className="block break-all">{relative(file.path)}</small>)}</div>
            {!row.result && row.files.length > 1 && <button className="text-link" type="button" onClick={() => {
              setRows(old => old.flatMap(r => r !== row ? [r] : r.files.map(file => ({
                path: file.path, matches: file.matches, files:[file], choice:""
              }))));
              setExpanded("");
            }}>拆开本行并重新选择</button>}
          </>}
          {(!many || !batchMatcher) && row.files[0].version && <small>本地版本 · {row.files[0].version}</small>}
          {row.result ? <small className="break-all">{row.summary} · {row.result}</small> : <>
            {batchMatcher && <select aria-label={leaf(row.path)} value={row.choice} onChange={e => patch(row.path, { choice: e.target.value, edited:true, error: undefined })}>
              <option value="">{row.matches.length ? "跳过 · 候选 " + productLabel(row.matches[0]) : "跳过 · 未找到匹配"}</option>
              {row.matches.map(p => <option key={p.id} value={p.id}>
                {p.confident && "推荐 · "}{productLabel(p)} · {p.reason}
              </option>)}
              <option value="manual">手填 BOOTH 链接</option>
            </select>}
            {row.choice === "manual" && <input onFocus={() => setEditing(row.path)} onBlur={() => setEditing("")}
              aria-label={"BOOTH 商品链接 · " + keys.get(row.path)} placeholder="https://booth.pm/ja/items/…" value={row.link ?? ""}
              onChange={e => patch(row.path, { link: e.target.value, edited: true, error: undefined })} />}
            {!batchMatcher && id && <small>BOOTH #{id}</small>}
            {row.choice === "manual" && row.link?.trim() && !id && <small>链接无效，本项将跳过</small>}
            {merge ? <strong className="tag break-all">将合并至 {merge.rel_path}</strong>
              : others.length ? <small>其他分类已有该商品：{others.map(a => a.rel_path).join("、")}</small>
              : id && known.has(id) && <small>库中已有该商品，预检时将按目标分类确定是否合并。</small>}
            {batchMatcher && <batchMatcher.Feedback root={libraryRoot} path={row.path} busy={busy}
              id={selected(row)||(!row.choice?row.matches[0]?.id:undefined)}
              reject={()=>{
                const id=selected(row)||row.matches[0]?.id;
                patch(row.path,{choice:"",edited:true,matches:row.matches.filter(m=>m.id!==id),
                  files:row.files.map(f=>({...f,matches:f.matches.filter(m=>m.id!==id)}))});
              }}/>}
            {row.error && <small role="alert" className="break-all">{row.error}</small>}
          </>}
        </div>;})}
      </fieldset>
    </div>
    <footer>
      {busy ? <button className="outline-btn" onClick={() => { stop.current = true; setMessage("当前项完成后停止"); }}>停止后续导入</button> : <>
        <button className="outline-btn" disabled={dialog} onClick={finish}>{completed.length ? "完成并刷新" : "返回单件"}</button>
        <button className="primary" disabled={!groups.length || dialog} onClick={submit}>
          确认导入 {groups.length} 件商品</button>
      </>}
    </footer>
  </Modal>;
}
