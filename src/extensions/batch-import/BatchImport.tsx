import { useVersions } from "./useVersions";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ModalProps } from "../../core/extension";
import { metaBoothLinks } from "../../core/metaLinks";
import { parent } from "../../core/api";
import { Modal, StatusBanner } from "../../ui";
import { batchMatcher } from "virtual:modules";
import { findDuplicateInCategory, findOtherDuplicates, itemId } from "../../core/itemId";
import { mergeSummary } from "../../core/merge";
import { BatchProgress, BatchTable } from "./BatchTable";
import { importBatch } from "./importBatch";
import { groupVersions } from "./versionGroups";
import { alreadyManaged, fillRows, type Row } from "./mapping";

interface BatchPayload {
  paths: string[];
  sources: string[];
  root?: string;
  category?: string;
}

function selected(row: Row) {
  return row.choice === "manual" ? (row.link ? itemId(row.link) : "") : row.choice;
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
  const [expanded, setExpanded] = useState("");
  const [preferred, setPreferred] = useState(new Map<string, string>());
  const stop = useRef(false);
  const [dialog, setDialog] = useState(false);
  const detecting = useVersions(host, paths, setRows, !!batchMatcher);

  const [readingMeta, setReadingMeta] = useState(!batchMatcher);
  useEffect(() => {
    if (batchMatcher) return;
    let active = true;
    setReadingMeta(true);
    host.api.metaInfo(paths).then(records => {
      if (!active) return;
      const links = metaBoothLinks(paths, records);
      if (!links.size) return;
      setRows(old => old.map(row => {
        const hit = links.get(row.path);
        return hit && !row.edited && !row.result
          ? { ...row, choice: "manual", link: hit.url, edited: true } : row;
      }));
      setMessage("从 _meta.toml 读取到 " + links.size + " 项链接，已自动填入未编辑的行。");
    }).catch(() => {
      if (active) setMessage("未能读取来源描述，可手填链接或导入映射表。");
    }).finally(() => { if (active) setReadingMeta(false); });
    return () => { active = false; };
  }, [paths, host.api]);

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
      (!id && (row.choice === "manual" || !alreadyManaged(row.matches[0], known))));
  }
  const unresolved = rows.filter(needsReview);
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
    if (locked.current || readingMeta || !groups.length) return;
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
      <BatchTable mode="import" paths={paths} root={root} rows={rows} unresolved={unresolved}
        automatic={!!batchMatcher} busy={busy || dialog} dialog={setDialog}
        apply={matched => {
          for (const row of completed) for (const file of row.files) matched.delete(file.path);
          setRows(old => fillRows(old, matched));
          setExpanded("");
          return { filled: matched.size };
        }}
        summary={<>{paths.length} 项 → {rows.length} 组 · 已选 {groups.length} 件 · 成功 {completed.length} 组</>}
        tools={<>
          {detecting && <small>正在检测本地版本…</small>}
          {batchMatcher && <button type="button" className="text-link" disabled={busy || dialog || !rows.length} onClick={() => {
            setRows(rows.map(row => {
              const top = row.matches[0];
              if (row.result || row.choice || !top?.confident || known.has(top.id)) return row;
              return { ...row, choice: top.id };
            }));
          }}>选中高置信项（跳过库内已有）</button>}
        </>}
        clearable={rows.some(r => !r.result && (r.link || selected(r)))}
        clear={() => setRows(old => old.map(row => row.result ? row : {
          ...row, choice: batchMatcher ? "" : "manual", link: "", edited: true, error: undefined,
        }))}
        status={busy || (!failed && !rows.length)
          ? <BatchProgress label={message} value={busy ? processed : undefined} total={busy ? total : undefined}
              stop={busy ? { text: "停止后续导入", action: () => { stop.current = true; setMessage("当前项完成后停止"); } } : undefined}/>
          : <StatusBanner error={failed}>{message}</StatusBanner>}
        render={(row, editor, key) => {
          const id = selected(row);
          const group = byId.get(id);
          const target = category ?? targets.get(id);
          const merge = id && target !== undefined && findDuplicateInCategory(available, id, target);
          const others = id && !merge && target !== undefined ? findOtherDuplicates(available, id, target) : [];
          const many = row.files.length > 1 || (group?.members.length ?? 0) > 1;
          return <>
          <strong className="break-all" title={row.path}>{batchMatcher ? relative(row.path) : key}</strong>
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
            {editor(id, changes => patch(row.path, changes))}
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
        </>;
        }}/>
    </div>
    {!busy && <footer>
        <button className="outline-btn" disabled={dialog} onClick={finish}>{completed.length ? "完成并刷新" : "返回单件"}</button>
        <button className="primary" disabled={readingMeta || !groups.length || dialog} onClick={submit}>
          确认导入 {groups.length} 件商品</button>
    </footer>}
  </Modal>;
}
