import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { CoreHost } from "../../core/host";
import { metaBoothLinks } from "../../core/metaLinks";
import { itemId } from "../../core/itemId";
import { alreadyManaged, type Row } from "../batch-import/mapping";
import { useBoothAlias } from "../booth-picker/useBoothAlias";
import { mergeProducts } from "../booth-picker/boothProducts";
import { catalogService as catalog, searchService as nameSearch } from "virtual:modules";
import type { Candidate, Clues } from "../booth-picker/boothMatch";
import { addParentClue } from "./folderClues";
import { batchClues } from "../booth-picker/api";
import { fileClues, groupCandidates, productSets } from "./productSets";
import { matchProducts } from "../booth-picker/worker";

interface Props {
  host: CoreHost;
  paths: string[];
  root?: string;
  busy: boolean;
  ready: boolean;
  unresolved: Row[];
  known: Set<string>;
  setRows: Dispatch<SetStateAction<Row[]>>;
  setFailed: Dispatch<SetStateAction<boolean>>;
  setMessage: Dispatch<SetStateAction<string>>;
}

export function Matcher({ host, paths, root, busy, ready, unresolved, known, setRows, setFailed, setMessage }: Props) {
  const assets = host.scan!.assets;
  const { learned } = useBoothAlias(host.root, "");
  const search = nameSearch;
  const [lookup, setLookup] = useState("");
  const skip = useRef(false);
  const evidence=useRef(new Map<string,Clues>());
  useEffect(() => {
    let current = true;
    const versions: string[] = [];
    let links = metaBoothLinks([], []);
    const controller = new AbortController();
    function showResults(data: Candidate[][]) {
      if (!current) return;
      const existing = new Set(assets.map(a => itemId(a.url)));
      const inputs = paths.map((path, i) => {
        const hit = links.get(path);
        const matches = data[i] ?? [];
        if (!hit) return { path, version: versions[i], matches, blocked: evidence.current.get(path)?.dependency_ids };
        const { id, meta } = hit;
        const priority: Candidate = {
          id, title: meta.name || "BOOTH #" + id, shop: meta.author, aliases: [],
          score: 1000, confident: true, reason: "_meta.toml 链接",
        };
        return { path, version: versions[i] || meta.version,
          matches: [priority, ...matches.filter(candidate => candidate.id !== id)] };
      });
      // Metadata rows stay independently editable. Submission still groups by final ID.
      const sets = productSets(inputs, new Set(links.keys()));
      setRows(sets.map(files => {
        const {path} = files[0];
        const matches=groupCandidates(files);
        const top = matches[0];
        const hit = links.get(path);
        if (hit) return { path, files, matches, choice: hit.id, edited: true };
        return {path, files, matches, choice: top?.confident && !existing.has(top.id) ? top.id : ""};
      }));
      setMessage(links.size ? "已优先选中 " + links.size + " 项 _meta.toml 链接，请核对已有商品与合并目标。" : data.some(list => list.length) ? "已选中高置信商品，库内已有项已跳过。可直接导入已选商品。" : catalog ? "暂无匹配，可手填链接或返回设置同步数据库。" : "当前库暂无匹配，可手填 BOOTH 链接。");
    }
    async function run() {
      links = metaBoothLinks(paths, await host.api.metaInfo(paths).catch(() => []));
      if (!current) return;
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
    run().catch(e => {
      if (!current) return;
      // A failed matcher must not take the manual and mapping workflows down with it.
      setRows(paths.map((path, i) => ({
        path, files: [{ path, version: versions[i] || links.get(path)?.meta.version || "", matches: [] }],
        matches: [], choice: "manual", link: links.get(path)?.url, edited: links.has(path),
      })));
      setMessage((links.size ? "已保留 _meta.toml 链接。" : "") + "识别失败，可手填链接或导入映射表。" + String(e));
      setFailed(true);
    });
    return () => { current = false; controller.abort(); };
  }, [assets, learned, paths, root, host.api]);

  return <>
      {search && <search.NameLookup paths={unresolved.filter(r=>!r.choice&&!r.edited).map(r=>r.path)} busy={busy} apply={data=>{
        if(busy)return;
        setRows(old=>old.flatMap(row=>{
          if(row.result || row.choice || row.edited || alreadyManaged(row.matches[0],known)) return [row];
          const updated=row.files.map(f=>({...f,matches:search.rerank(f.path,f.matches,data,evidence.current.get(f.path),learned)}));
          if(updated.every((f,i)=>f.matches===row.files[i].matches))return [row];
          return productSets(updated).map(files=>{
            const matches=groupCandidates(files);
            const top=matches[0];
            return {...row,path:files[0].path,files,matches,choice:top?.confident&&!known.has(top.id)?top.id:""};
          });
        }));
      }}/>}
      {lookup && <p className="note">{lookup} {!ready && <button className="text-link" type="button"
        onClick={() => {skip.current=true;}}>不等核验，先看本地结果</button>}</p>}
  </>;
}
