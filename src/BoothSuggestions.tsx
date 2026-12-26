import { useEffect, useMemo, useRef, useState } from "react";
import { api, leaf, type Asset } from "./api";
import { mergeProducts } from "./boothProducts";
import { itemId } from "./useBoothPreview";
import { loadCatalog, resolverSource } from "./catalogStore";
import type { Candidate, Clues } from "./boothMatch";
import type { Product } from "./boothCatalog";
import { resolveFolderIds } from "./resolveFolderIds";

interface Props {
  assets: Asset[];
  sources: string[];
  existing?: string;
  url: string;
  auto: boolean;
  select: (url: string, automatic?:boolean) => void;
  learned: [string, string][];
}

export function BoothSuggestions({ auto, assets, sources, existing, url, select, learned }: Props) {
  const skip=useRef(false);
  const [query, setQuery] = useState("");
  const [clues, setClues] = useState<Clues>();
  const [results, setResults] = useState<Candidate[]>();
  const [catalog, setCatalog] = useState<Product[]>();
  const [notice, setNotice] = useState("");
  const [source, setSource] = useState("");
  const selected = itemId(url);
  const duplicate = useMemo(() => selected && assets.find(a => itemId(a.url) === selected), [selected, assets]);
  const products = useMemo(() => mergeProducts(assets, catalog ?? []), [assets, catalog]);

  useEffect(() => {
    let current = true;
    loadCatalog().then(saved => {
      if (!current) return;
      setSource(resolverSource(saved));
      setCatalog(Object.values(saved.parts).flat());
    }).catch(() => { if (current) { setCatalog([]); setNotice("目录缓存不可用，仍可检索当前库"); } });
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
    if (!catalog || !clues || url.trim()) return;
    if (!query.trim() && !existing && !sources.length) {setResults([]);return;}
    skip.current=false;
    let worker: Worker | undefined;
    let current = true;
    const timer = setTimeout(async () => {
      try {
        const extra = !query.trim() ? await resolveFolderIds(source, [clues], products, () => current && !skip.current, setNotice) : [];
        if (!current) return;
        worker = new Worker(new URL("./boothWorker.ts", import.meta.url), { type: "module" });
        worker.onmessage = e => {
          if (!current) return;
          setResults(e.data);
          if (auto && !query.trim() && sources.length <= 1 && e.data[0]?.confident)
            select("https://booth.pm/ja/items/" + e.data[0].id,true);
          worker?.terminate();
        };
        worker.onerror = () => { if(current) setResults([]); worker?.terminate(); };
        const text = query.trim();
        worker.postMessage({ products: [...products,...extra], learned, clues: text ? { query:text,names: [text], ids: [] } : clues });
      } catch { if(current) setResults([]); worker?.terminate(); }
    }, 180);
    return () => { current = false; clearTimeout(timer); worker?.terminate(); };
  }, [products, query, clues, learned, url, catalog, auto, source]);

  if (url.trim()) return duplicate
    ? <p className="note break-all">库中已有该商品 · {duplicate.rel_path}，同分类请切到本地录入改名，或选择其他分类。</p> : null;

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
          </span><span className="muted">填入并预览</span>
        </button>) : <small>{products.length ? "未找到候选，可更换关键词或切换到手填链接。" : "请先到设置中同步商品数据库，也可切换到手填链接。"}</small>}
    </div>
    {!results && notice && <button type="button" className="text-link" onClick={()=>{skip.current=true;setNotice("已跳过核验");}}>不等核验，先看本地结果</button>}
    {notice && <small>{notice}</small>}
  </section>;
}
