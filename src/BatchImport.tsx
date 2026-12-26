import { useEffect, useRef, useState } from "react";
import { api, leaf, parent, type Asset } from "./api";
import { Modal } from "./shared";
import { mergeProducts } from "./BoothSuggestions";
import { loadCatalog } from "./catalogStore";
import { itemId } from "./useBoothPreview";
import type { Candidate, Clues } from "./boothMatch";
import { addParentClue } from "./folderClues";
import { groupVersions } from "./versionGroups";

interface Row {
  path: string;
  version: string;
  matches: Candidate[];
  choice: string;
  link?: string;
  result?: string;
  error?: string;
}
interface Props {
  paths: string[];
  root?: string;
  assets: Asset[];
  learned: [string, string][];
  category?: string;
  back: () => void;
  done: (category: string, rel: string) => Promise<void>;
}

function selected(row: Row) {
  return row.choice === "manual" ? itemId(row.link || "") : row.choice;
}

function productLabel(p: Candidate) {
  return p.title === "BOOTH #" + p.id ? p.title : [p.title, p.shop, "#" + p.id].filter(Boolean).join(" · ");
}

export function BatchImport({ paths, root, assets, learned, category, back, done }: Props) {
  const [rows, setRows] = useState<Row[]>([]);
  const [message, setMessage] = useState("正在读取本机线索…");
  const [busy, setBusy] = useState(false);
  const [preferred, setPreferred] = useState(new Map<string, string>());
  const stop = useRef(false);
  useEffect(() => {
    let current = true;
    const versions: string[] = [];
    const worker = new Worker(new URL("./boothWorker.ts", import.meta.url), { type: "module" });
    worker.onerror = () => setMessage("识别失败，请返回重试");
    worker.onmessage = ({ data }: MessageEvent<Candidate[][]>) => {
      if (!current) return;
      setRows(paths.map((path, i) => ({ path, version: versions[i], matches: data[i], choice: "" })));
      setMessage(data.some(list => list.length) ? "" : "暂无匹配，可手填链接或返回设置同步数据库。");
      worker.terminate();
    };
    async function run() {
      const saved = await loadCatalog().catch(() => null);
      const products = mergeProducts(assets, saved ? Object.values(saved.parts).flat() : []);
      const groups: Clues[] = [];
      for (const path of paths) {
        if (!current) return;
        const [clues, version] = await Promise.all([
          api.clues([path]).catch(() => ({ names: [leaf(path)], ids: [] })),
          api.version([path]).catch(() => ""),
        ]);
        versions.push(version);
        groups.push(addParentClue(clues, path, root));
      }
      if (current) worker.postMessage({ products, groups, learned });
    }
    run().catch(e => { if (current) setMessage(String(e)); });
    return () => { current = false; worker.terminate(); };
  }, [assets, learned, paths, root]);

  const completed = rows.filter(row => row.result);
  const pending = rows.filter(row => !row.result && selected(row));
  const known = new Set([...assets.map(a => itemId(a.url)), ...completed.map(selected)]);
  const groups = groupVersions(pending.map(row => ({
    id: selected(row), path: row.path, version: row.version,
  })), preferred);
  const conflicts = groups.some(g => g.collision);
  const relative = (path: string) => root && path.startsWith(root)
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
    if (busy || conflicts) return;
    stop.current = false;
    setBusy(true);
    for (const group of groups) {
      if (stop.current) break;
      const { id, paths: sources, source } = group;
      const mark = (changes: Partial<Row>) => setRows(old => old.map(row =>
        sources.includes(row.path) ? { ...row, ...changes } : row));
      setMessage("正在导入 #" + id + " · " + sources.length + " 项");
      try {
        const item = await api.preview("https://booth.pm/ja/items/" + id);
        if (item.item_id !== id) throw Error("返回的商品编号不一致");
        const target = category ?? item.existing_category ?? item.suggested_category;
        const result = await api.booth(id, sources, target, source.path, { delete_sources: false });
        mark({ result: result.rel_path, error: undefined });
      } catch (e) { mark({ error: String(e) }); }
    }
    setMessage(stop.current ? "已停止，未完成项可以继续导入。" : "已处理所选项，可修改失败项后重试。");
    setBusy(false);
  }
  return <Modal title="批量识别商品" busy={busy} close={finish}>
    <div className="batch-import space-y-3">
      <p className="note">选中同一商品的多份文件会一起入库，保留全部源文件。分类按{category === undefined ? "各商品推荐" : category || "根目录"}保存。</p>
      <div className="flex flex-wrap gap-3">
        <strong>{paths.length} 项 · 已选 {pending.length} · 成功 {completed.length} · 失败 {rows.filter(r => r.error).length}</strong>
        <button type="button" className="text-link" disabled={busy || !rows.length} onClick={() => {
          setRows(rows.map(row => {
            const top = row.matches[0];
            if (row.result || row.choice || !top?.confident || known.has(top.id)) return row;
            return { ...row, choice: top.id };
          }));
        }}>选中高置信项（跳过库内已有）</button>
        <button type="button" disabled={busy || !pending.length} className="text-link"
          onClick={() => setRows(rows.map(row => row.result ? row : { ...row, choice: "", error: undefined }))}>清空选择</button>
      </div>
      <small role="status" className="break-all">{message}</small>
      <fieldset disabled={busy} className="space-y-3 max-h-[48vh] overflow-auto">
        {groups.filter(g => g.members.length > 1).map(group => <div className="field" key={group.id}>
          <strong>合并为一件 · #{group.id} · {group.members.length} 项</strong>
          <label className="field">版本号取自
            <select value={group.source.path} onChange={e => setPreferred(new Map(preferred).set(group.id, e.target.value))}>
              {group.members.map(m => <option key={m.path} value={m.path}>
                {m.version || "未识别版本"} · {relative(m.path)}
              </option>)}
            </select>
          </label>
          {group.collision && <small role="alert" className="warn">存在同名文件或目录，请跳过其中一项或先重命名。</small>}
        </div>)}
        {rows.map(row => <div className="field" key={row.path}>
          <strong className="break-all" title={row.path}>{relative(row.path)}</strong>
          {row.version && <small>本地版本 · {row.version}</small>}
          {row.result ? <small className="break-all">已导入 · {row.result}</small> : <>
            <select aria-label={leaf(row.path)} value={row.choice} onChange={e => patch(row.path, { choice: e.target.value, error: undefined })}>
              <option value="">{row.matches.length ? "跳过 · 候选 " + productLabel(row.matches[0]) : "跳过 · 未找到匹配"}</option>
              {row.matches.map(p => <option key={p.id} value={p.id}>
                {p.confident && "推荐 · "}{productLabel(p)} · {p.reason}
              </option>)}
              <option value="manual">手填 BOOTH 链接</option>
            </select>
            {row.choice === "manual" && <input placeholder="https://booth.pm/ja/items/…" value={row.link ?? ""}
              onChange={e => patch(row.path, { link: e.target.value, error: undefined })} />}
            {row.choice && !selected(row) && <small>链接无效，本项将跳过</small>}
            {selected(row) && known.has(selected(row))
              && <small>库中已有同一商品，导入不会覆盖已有目录，请留意名称冲突。</small>}
            {row.error && <small role="alert" className="break-all">{row.error}</small>}
          </>}
        </div>)}
      </fieldset>
    </div>
    <footer>
      {busy ? <button className="outline-btn" onClick={() => { stop.current = true; setMessage("当前项完成后停止"); }}>停止后续导入</button> : <>
        <button className="outline-btn" onClick={finish}>{completed.length ? "完成并刷新" : "返回单件"}</button>
        <button className="primary" disabled={conflicts || !pending.length} onClick={submit}>
          {conflicts ? "请先处理同名项" : "确认导入 " + groups.length + " 件商品"}</button>
      </>}
    </footer>
  </Modal>;
}
