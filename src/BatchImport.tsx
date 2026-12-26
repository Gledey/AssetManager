import { useEffect, useRef, useState } from "react";
import { api, leaf, parent, type Asset } from "./api";
import { Modal } from "./shared";
import { mergeProducts } from "./BoothSuggestions";
import { loadCatalog } from "./catalogStore";
import { itemId } from "./useBoothPreview";
import type { Candidate, Clues } from "./boothMatch";
import { addParentClue } from "./folderClues";

interface Row {
  path: string;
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

export function BatchImport({ paths, root, assets, learned, category, back, done }: Props) {
  const [rows, setRows] = useState<Row[]>([]);
  const [message, setMessage] = useState("正在读取本机线索…");
  const [busy, setBusy] = useState(false);
  const stop = useRef(false);
  useEffect(() => {
    let current = true;
    const worker = new Worker(new URL("./boothWorker.ts", import.meta.url), { type: "module" });
    worker.onerror = () => setMessage("识别失败，请返回重试");
    worker.onmessage = ({ data }: MessageEvent<Candidate[][]>) => {
      if (!current) return;
      setRows(paths.map((path, i) => ({ path, matches: data[i], choice: "" })));
      setMessage(data.some(list => list.length) ? "" : "暂无匹配，可手填链接或返回设置同步数据库。");
      worker.terminate();
    };
    async function run() {
      const saved = await loadCatalog().catch(() => null);
      const products = mergeProducts(assets, saved ? Object.values(saved.parts).flat() : []);
      const groups: Clues[] = [];
      for (const path of paths) {
        if (!current) return;
        const clues = await api.clues([path]).catch(() => ({ names: [leaf(path)], ids: [] }));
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
  const counts = new Map<string, number>();
  for (const row of pending) {
    const id = selected(row);
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  function patch(path: string, changes: Partial<Row>) {
    setRows(old => old.map(row => row.path === path ? { ...row, ...changes } : row));
  }
  function finish() {
    const result = completed.at(-1)?.result;
    if (result) void done(parent(result), result);
    else back();
  }
  async function submit() {
    if (busy) return;
    stop.current = false;
    setBusy(true);
    for (const row of pending) {
      if (stop.current) break;
      const id = selected(row);
      setMessage("正在导入 " + leaf(row.path));
      try {
        const item = await api.preview("https://booth.pm/ja/items/" + id);
        if (item.item_id !== id) throw Error("返回的商品编号不一致");
        const target = category ?? item.existing_category ?? item.suggested_category;
        const result = await api.booth(id, [row.path], target, undefined, { delete_sources: false });
        patch(row.path, { result: result.rel_path, error: undefined });
      } catch (e) { patch(row.path, { error: String(e) }); }
    }
    setMessage(stop.current ? "已停止，未完成项可以继续导入。" : "已处理所选项，可修改失败项后重试。");
    setBusy(false);
  }
  return <Modal title="批量识别商品" busy={busy} close={finish}>
    <div className="batch-import space-y-3">
      <p className="note">每项单独入库，保留全部源文件。分类按{category === undefined ? "各商品推荐" : category || "根目录"}保存。</p>
      <div className="flex flex-wrap gap-3">
        <strong>{paths.length} 项 · 已选 {pending.length} · 成功 {completed.length} · 失败 {rows.filter(r => r.error).length}</strong>
        <button type="button" className="text-link" disabled={busy || !rows.length} onClick={() => {
          const used = new Set([...known, ...pending.map(selected)]);
          setRows(rows.map(row => {
            const top = row.matches[0];
            if (row.result || row.choice || !top?.confident || used.has(top.id)) return row;
            used.add(top.id);
            return { ...row, choice: top.id };
          }));
        }}>选中高置信项（去重）</button>
      </div>
      <small role="status" className="break-all">{message}</small>
      <fieldset disabled={busy} className="space-y-3 max-h-[48vh] overflow-auto">
        {rows.map(row => <div className="field" key={row.path}>
          <strong className="break-all" title={row.path}>{root && row.path.startsWith(root)
            ? row.path.slice(root.length).replace(/^[\\/]+/, "") : row.path}</strong>
          {row.result ? <small className="break-all">已导入 · {row.result}</small> : <>
            <select aria-label={leaf(row.path)} value={row.choice} onChange={e => patch(row.path, { choice: e.target.value, error: undefined })}>
              <option value="">{row.matches.length ? `跳过 · 候选 ${row.matches[0].title} #${row.matches[0].id}` : "跳过 · 未找到匹配"}</option>
              {row.matches.map(p => <option key={p.id} value={p.id}>
                {p.confident && "推荐 · "}{p.title} · {p.shop} #{p.id} · {p.reason}
              </option>)}
              <option value="manual">手填 BOOTH 链接</option>
            </select>
            {row.choice === "manual" && <input placeholder="https://booth.pm/ja/items/…" value={row.link ?? ""}
              onChange={e => patch(row.path, { link: e.target.value, error: undefined })} />}
            {row.choice && !selected(row) && <small>链接无效，本项将跳过</small>}
            {selected(row) && (known.has(selected(row)) || (counts.get(selected(row)) ?? 0) > 1)
              && <small>库内或本批次已有同一商品，继续将另存版本。</small>}
            {row.error && <small role="alert" className="break-all">{row.error}</small>}
          </>}
        </div>)}
      </fieldset>
    </div>
    <footer>
      {busy ? <button className="outline-btn" onClick={() => { stop.current = true; setMessage("当前项完成后停止"); }}>停止后续导入</button> : <>
        <button className="outline-btn" onClick={finish}>{completed.length ? "完成并刷新" : "返回单件"}</button>
        <button className="primary" disabled={!pending.length} onClick={submit}>确认导入 {pending.length} 项</button>
      </>}
    </footer>
  </Modal>;
}
