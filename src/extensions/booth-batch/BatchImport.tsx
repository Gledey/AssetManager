import { useEffect, useRef, useState } from "react";
import type { ModalProps } from "../../core/extension";
import { useBoothAlias } from "../booth-picker/useBoothAlias";
import { leaf, parent } from "../../core/api";
import { Modal, ProgressPanel, StatusBanner, ActionBar } from "../../ui";
import { mergeProducts } from "../booth-picker/boothProducts";
import { catalogService as catalog, searchService as nameSearch } from "virtual:modules";
import { findDuplicateInCategory, findOtherDuplicates, itemId } from "../../core/itemId";
import { mergeSummary } from "../../core/merge";
import { importBatch } from "./importBatch";
import type { Candidate, Clues } from "../booth-picker/boothMatch";
import { addParentClue } from "./folderClues";
import { groupVersions } from "./versionGroups";
import { batchClues } from "../booth-picker/api";
import { fileClues, groupCandidates, productSets, type FileMatch } from "./productSets";
import { matchProducts } from "../booth-picker/worker";

import {Feedback} from "../booth-picker/Feedback";

interface Row {
  edited?:boolean;
  path: string;
  files: FileMatch[];
  matches: Candidate[];
  choice: string;
  link?: string;
  result?: string;
  summary?: string;
  error?: string;
}
interface BatchPayload {
  paths: string[];
  sources: string[];
  root?: string;
  category?: string;
}

function selected(row: Row) {
  return row.choice === "manual" ? itemId(row.link || "") : row.choice;
}

function productLabel(p: Candidate) {
  return p.title === "BOOTH #" + p.id ? p.title : [p.title, p.shop, "#" + p.id].filter(Boolean).join(" · ");
}

export function BatchImport({ host, payload }: ModalProps) {
  const { paths, sources, root, category } = payload as BatchPayload;
  const { root: libraryRoot, finishImport: done } = host;
  const assets = host.scan!.assets;
  const { learned } = useBoothAlias(libraryRoot, "");
  const back = () => host.openCreate({ sources, category, forceSingle: true });
  const search = nameSearch;
  const [rows, setRows] = useState<Row[]>([]);
  const [failed, setFailed] = useState(false);
  const [total, setTotal] = useState(0);
  const [processed, setProcessed] = useState(0);
  const [message, setMessage] = useState("正在读取本机线索…");
  const [lookup, setLookup] = useState("");
  const skip = useRef(false);
  const locked = useRef(false);
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState(false);
  const [page, setPage] = useState(0);
  const [expanded, setExpanded] = useState("");
  const [preferred, setPreferred] = useState(new Map<string, string>());
  const stop = useRef(false);
  const evidence=useRef(new Map<string,Clues>());
  useEffect(() => {
    let current = true;
    const versions: string[] = [];
    const controller = new AbortController();
    function showResults(data: Candidate[][]) {
      if (!current) return;
      const existing = new Set(assets.map(a => itemId(a.url)));
      const sets = productSets(paths.map((path, i) => ({path, version: versions[i], matches: data[i]})));
      setRows(sets.map(files => {
        const {path} = files[0];
        const matches=groupCandidates(files);
        const top = matches[0];
        return {path, files, matches, choice: top?.confident && !existing.has(top.id) ? top.id : ""};
      }));
      setMessage(data.some(list => list.length) ? "已选中高置信商品，库内已有项已跳过。可直接导入已选商品。" : catalog ? "暂无匹配，可手填链接或返回设置同步数据库。" : "当前库暂无匹配，可手填 BOOTH 链接。");
    }
    async function run() {
      const saved = await catalog?.loadCatalog().catch(() => null);
      const products = mergeProducts(assets, saved ? Object.values(saved.parts).flat() : []);
      const groups: Clues[] = [];
      for (let start = 0; start < paths.length; start += 128) {
        if (!current) return;
        const block = paths.slice(start, start + 128);
        const info = await batchClues(block, controller.signal);
        if (!current) return;
        info.forEach(([clues, version], i) => {
          const path = block[i];
          versions.push(version);
          const c=fileClues(path,addParentClue(clues,path,root),root);
          evidence.current.set(path,c);
          groups.push(c);
        });
        setMessage("已读取 " + groups.length + " / " + paths.length + " 项，正在匹配…");
      }
      if (current) {
        const extra = catalog ? await catalog.resolveMissing(catalog.resolverSource(saved), groups, products,
          () => current && !skip.current, setLookup) : [];
        showResults(await matchProducts({ products: [...products, ...extra], groups, learned }, controller.signal));
      }
    }
    run().catch(e => { if (current) { setMessage(String(e)); setFailed(true); } });
    return () => { current = false; controller.abort(); };
  }, [assets, learned, paths, root]);

  const created = useRef<{ rel_path: string; url: string }[]>([]);
  const [targets, setTargets] = useState(new Map<string, string>());
  const available = [...assets, ...created.current];
  const completed = rows.filter(row => row.result);
  const pending = rows.filter(row => !row.result && selected(row));
  const known = new Set([...assets.map(a => itemId(a.url)), ...completed.map(selected)]);
  const groups = groupVersions(pending.flatMap(row => row.files.map(file => ({
    id: selected(row), path: file.path, version: file.version,
  }))), preferred);
  const byId = new Map(groups.map(g => [g.id, g]));
  const unresolved = rows.filter(row => !row.result && (row.error || byId.get(selected(row))?.collision ||
    (!selected(row) && !known.has(row.matches[0]?.id))));
  const visible = review ? unresolved : rows;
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
  return <Modal size="wide" title="批量识别商品" busy={busy} close={finish}>
    <div className="batch-import space-y-3">
      {search && <search.NameLookup paths={unresolved.filter(r=>!r.choice&&!r.edited).map(r=>r.path)} busy={busy} apply={data=>{
        if(busy)return;
        setRows(old=>old.map(row=>{
          if(row.result || row.choice || row.edited || known.has(row.matches[0]?.id)) return row;
          const matches=search.rerank(row.path,row.matches,data,evidence.current.get(row.path),learned);
          if(matches===row.matches)return row;
          const top=matches[0];
          const files=row.files.map(f=>({...f,matches:search.rerank(f.path,f.matches,data,evidence.current.get(f.path),learned)}));
          return {...row,files,matches,choice:top?.confident&&!known.has(top.id)?top.id:""};
        }));
      }}/>}
      <p className="note">选中同一商品的多份文件会一起入库，保留全部源文件。
        {category === undefined ? "按商品分别确定分类，无推荐时存入" + (host.activeCategory || "根目录") : "统一存入" + (category || "根目录")}。</p>
      <ActionBar>
        <strong>{paths.length} 项 → {rows.length} 组 · 已选 {groups.length} 件 · 成功 {completed.length} 组 · 待核对 {unresolved.length} 组</strong>
        <button type="button" className="text-link" disabled={busy} onClick={() => { setReview(!review); setPage(0); }}>
          {review ? "显示全部" : "只看待核对"}</button>
        <button type="button" className="text-link" disabled={busy || !rows.length} onClick={() => {
          setRows(rows.map(row => {
            const top = row.matches[0];
            if (row.result || row.choice || !top?.confident || known.has(top.id)) return row;
            return { ...row, choice: top.id };
          }));
        }}>选中高置信项（跳过库内已有）</button>
        <button type="button" disabled={busy || !pending.length} className="text-link"
          onClick={() => setRows(rows.map(row => row.result ? row : { ...row, choice: "", edited:true, error: undefined }))}>清空选择</button>
      </ActionBar>
      {busy || (!failed && !rows.length)
        ? <ProgressPanel label={message} value={busy ? processed : undefined} total={busy ? total : undefined}/>
        : <StatusBanner error={failed}>{message}</StatusBanner>}
      {lookup && <p className="note">{lookup} {!rows.length && <button className="text-link" type="button"
        onClick={() => {skip.current=true;}}>不等核验，先看本地结果</button>}</p>}
      {lastPage > 0 && <div className="flex gap-3">
        <button type="button" disabled={!currentPage} onClick={() => setPage(currentPage-1)}>上一页</button>
        <span>{currentPage+1} / {lastPage+1}</span>
        <button type="button" disabled={currentPage===lastPage} onClick={() => setPage(currentPage+1)}>下一页</button>
      </div>}
      <fieldset key={String(review)+currentPage} disabled={busy} className="space-y-3 max-h-[48vh] overflow-auto">
        {visible.slice(currentPage*40, currentPage*40+40).map(row => {
          const id = selected(row);
          const group = byId.get(id);
          const target = category ?? targets.get(id);
          const merge = id && target !== undefined && findDuplicateInCategory(available, id, target);
          const others = id && !merge && target !== undefined ? findOtherDuplicates(available, id, target) : [];
          const many = row.files.length > 1 || (group?.members.length ?? 0) > 1;
          return <div className="field batch-row" key={row.path}>
          <strong className="break-all" title={row.path}>{relative(row.path)}</strong>
          {many && <button type="button" className="text-link" onClick={() => setExpanded(expanded === row.path ? "" : row.path)}>
            {expanded === row.path ? "收起" : "查看"} {row.files.length} 项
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
            <small>当前行文件（拆开仅作用于本行）</small>
            <div className="max-h-36 overflow-auto">{row.files.map(file =>
              <small key={file.path} className="block break-all">{relative(file.path)}</small>)}</div>
            {!row.result && row.files.length > 1 && <button className="text-link" type="button" onClick={() => {
              setRows(old => old.flatMap(r => r !== row ? [r] : r.files.map(file => ({
                path: file.path, matches: file.matches, files:[file], choice:""
              }))));
              setExpanded("");
            }}>拆开本行并重新选择</button>}
          </>}
          {!many && row.files[0].version && <small>本地版本 · {row.files[0].version}</small>}
          {row.result ? <small className="break-all">{row.summary} · {row.result}</small> : <>
            <select aria-label={leaf(row.path)} value={row.choice} onChange={e => patch(row.path, { choice: e.target.value, edited:true, error: undefined })}>
              <option value="">{row.matches.length ? "跳过 · 候选 " + productLabel(row.matches[0]) : "跳过 · 未找到匹配"}</option>
              {row.matches.map(p => <option key={p.id} value={p.id}>
                {p.confident && "推荐 · "}{productLabel(p)} · {p.reason}
              </option>)}
              <option value="manual">手填 BOOTH 链接</option>
            </select>
            {row.choice === "manual" && <input placeholder="https://booth.pm/ja/items/…" value={row.link ?? ""}
              onChange={e => patch(row.path, { link: e.target.value, error: undefined })} />}
            {row.choice && !selected(row) && <small>链接无效，本项将跳过</small>}
            {merge ? <strong className="tag break-all">将合并至 {merge.rel_path}</strong>
              : others.length ? <small>其他分类已有该商品：{others.map(a => a.rel_path).join("、")}</small>
              : id && known.has(id) && <small>库中已有该商品，预检时将按目标分类确定是否合并。</small>}
            <Feedback root={libraryRoot} path={row.path} busy={busy}
              id={selected(row)||(!row.choice?row.matches[0]?.id:undefined)}
              reject={()=>{
                const id=selected(row)||row.matches[0]?.id;
                patch(row.path,{choice:"",edited:true,matches:row.matches.filter(m=>m.id!==id),
                  files:row.files.map(f=>({...f,matches:f.matches.filter(m=>m.id!==id)}))});
              }}/>
            {row.error && <small role="alert" className="break-all">{row.error}</small>}
          </>}
        </div>;})}
      </fieldset>
    </div>
    <footer>
      {busy ? <button className="outline-btn" onClick={() => { stop.current = true; setMessage("当前项完成后停止"); }}>停止后续导入</button> : <>
        <button className="outline-btn" onClick={finish}>{completed.length ? "完成并刷新" : "返回单件"}</button>
        <button className="primary" disabled={!groups.length} onClick={submit}>
          确认导入 {groups.length} 件商品</button>
      </>}
    </footer>
  </Modal>;
}
