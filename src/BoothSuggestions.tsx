import { useEffect, useMemo, useState } from "react";
import { api, leaf, type Asset } from "./api";
import { itemId } from "./useBoothPreview";
import { automaticSource, loadCatalog, setAutomaticSource, syncCatalog } from "./catalogStore";
import type { Candidate, Clues } from "./boothMatch";
import type { Product } from "./boothCatalog";

interface Props {
  assets: Asset[];
  sources: string[];
  existing?: string;
  url: string;
  select: (url: string) => void;
  learned: [string, string][];
}

export function BoothSuggestions({ assets, sources, existing, url, select, learned }: Props) {
  const [query, setQuery] = useState("");
  const [clues, setClues] = useState<Clues>();
  const [results, setResults] = useState<Candidate[]>();
  const [source, setSource] = useState("");
  const [activeSource, setActiveSource] = useState("");
  const [automatic, setAutomatic] = useState(false);
  const [catalog, setCatalog] = useState<Product[]>([]);
  const [notice, setNotice] = useState("");
  const [updating, setUpdating] = useState(false);
  const selected = itemId(url);
  const duplicate = useMemo(() => selected && assets.find(a => itemId(a.url) === selected), [selected, assets]);
  const products = useMemo(() => {
    const rows = new Map(catalog.map(p => [p.id, p]));
    for (const asset of assets) {
      const id = itemId(asset.url);
      if (!id) continue;
      const row = rows.get(id) ?? { id, title: asset.name, shop: asset.author, aliases: [] };
      rows.set(id, { ...row, aliases: [...new Set([...row.aliases, asset.alias, asset.name].filter(Boolean))] });
    }
    return [...rows.values()];
  }, [assets, catalog]);

  useEffect(() => {
    let current = true;
    loadCatalog().then(saved => {
      if (!current) return;
      setSource(old => old || saved.source);
      setCatalog(Object.values(saved.parts).flat());
      setActiveSource(saved.source);
      setAutomatic(Boolean(saved.source && automaticSource() === saved.source));
    }).catch(() => { if (current) setNotice("目录缓存不可用，仍可检索当前库"); });
    return () => { current = false; };
  }, []);

  useEffect(() => {
    let current = true;
    setClues(undefined);
    if (existing || sources.length) {
      api.clues(sources, existing).then(value => { if (current) setClues(value); })
        .catch(() => { if (current) setClues({ names: existing ? [leaf(existing)] : sources.map(leaf), ids: [] }); });
    } else setClues({ names: [], ids: [] });
    return () => { current = false; };
  }, [existing, sources]);

  useEffect(() => {
    setResults(undefined);
    if (!clues || url.trim()) return;
    let worker: Worker | undefined;
    const timer = setTimeout(() => {
      try {
        worker = new Worker(new URL("./boothWorker.ts", import.meta.url), { type: "module" });
        worker.onmessage = e => { setResults(e.data); worker?.terminate(); };
        worker.onerror = () => { setResults([]); worker?.terminate(); };
        const text = query.trim();
        worker.postMessage({ products, learned, clues: text ? { names: [text], ids: [] } : clues });
      } catch { setResults([]); worker?.terminate(); }
    }, 180);
    return () => { clearTimeout(timer); worker?.terminate(); };
  }, [products, query, clues, learned, url]);

  async function sync() {
    setUpdating(true);
    setNotice("");
    try {
      const saved = await syncCatalog(source.trim());
      const rows = Object.values(saved.parts).flat();
      setCatalog(rows);
      setActiveSource(saved.source);
      setAutomatic(automaticSource() === saved.source);
      setNotice("已更新 " + rows.length + " 项");
    } catch (error) { setNotice("未更换目录 · " + String(error)); }
    finally { setUpdating(false); }
  }

  if (url.trim()) return duplicate
    ? <p className="note break-all">库中已有该商品 · {duplicate.rel_path}，仍可另存版本。</p> : null;
  if (!sources.length && !existing) return null;
  return <section className="field" aria-label="本地商品识别">
    <div className="flex items-center justify-between">
      <strong>本地商品识别</strong><small>{products.length} 件可检索</small>
    </div>
    <input aria-label="商品关键词" placeholder="按素材名称识别，也可输入商品关键词" value={query}
      onKeyDown={e => { if (e.key === "Enter") e.preventDefault(); }}
      onChange={e => setQuery(e.target.value)} />
    <div aria-live="polite">
      {!results ? <small>正在识别…</small> : results.length ? results.map(p =>
        <button className="item w-full text-left" type="button" key={p.id}
          onClick={() => select("https://booth.pm/ja/items/" + p.id)}>
          <span className="min-w-0 flex-1">
            <span className="block truncate" title={p.title}>{p.title}</span>
            <small className="block truncate">{p.shop && p.shop + " #" + p.id + " · "}{p.confident && "优先推荐 · "}{p.reason}</small>
          </span><span className="text-link">预览</span>
        </button>) : <small>未找到候选，可修改关键词、更新目录或直接填写链接。</small>}
    </div>
    <details>
      <summary className="cursor-pointer">扩展商品目录 · 已缓存 {catalog.length} 件</summary>
      <div className="flex gap-2 my-2">
        <input aria-label="商品目录清单地址" placeholder="https://example.org/catalog/manifest.json"
          disabled={updating} value={source} onChange={e => setSource(e.target.value)}
          onKeyDown={e => { if (e.key === "Enter") e.preventDefault(); }} />
        <button className="outline-btn" type="button" disabled={updating || !source.trim()} onClick={sync}>
          {updating ? "更新中…" : "更新目录"}</button>
      </div>
      {activeSource && <label className="delete-sources">
        <input type="checkbox" disabled={updating || activeSource !== source.trim()} checked={automatic && activeSource === source.trim()}
          onChange={e => {
            try {
              setAutomaticSource(e.target.checked ? activeSource : "");
              setAutomatic(e.target.checked);
            } catch { setNotice("无法保存自动更新设置"); }
          }} />每天自动检查此目录（仅在应用运行时）
      </label>}
      <small role="status" className="break-all">{notice || "仅使用可信发布者的目录。素材名称和路径保留在本机。"}</small>
    </details>
  </section>;
}
