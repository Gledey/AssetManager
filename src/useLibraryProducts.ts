import { useEffect, useRef, useState, useMemo } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Scan } from "./api";
import { loadCatalog, resolverSource } from "./catalogStore";
import { mergeProducts } from "./boothProducts";
import { resolveFolderIds } from "./resolveFolderIds";
import { itemId } from "./useBoothPreview";
import { useBoothAlias } from "./useBoothAlias";
import type { Candidate, Clues } from "./boothMatch";
import { libraryPlan } from "./libraryPlan";

export function useLibraryProducts(scan: Scan) {
  const { learned } = useBoothAlias(scan.library_root, "");
  const [matches, setMatches] = useState<Candidate[][]>();
  const [source,setSource] = useState("");
  const evidence=useRef(new Map<string,Clues>());
  const skip=useRef(false);
  const [notice, setNotice] = useState("");
  const dirs = useMemo(()=>scan.untracked_dirs.filter(d => d.is_dir),[scan]);
  useEffect(() => {
    if (!dirs.length) return;
    let current = true;
    const worker = new Worker(new URL("./boothWorker.ts", import.meta.url), {type:"module"});
    worker.onmessage = ({data}) => { if (current) setMatches(data); worker.terminate(); };
    worker.onerror = () => { worker.terminate(); if(!current)return; setMatches([]); setNotice("匹配失败，可手动纳管或刷新重试。"); };
    async function preview() {
      const saved = await loadCatalog().catch(() => null);
      if (!current) return;
      setSource(saved?.source ?? "");
      const products = mergeProducts(scan.assets, saved ? Object.values(saved.parts).flat() : []);
      const groups: Clues[] = dirs.map(d => ({
        ids: [], names: [d.rel_path.split("/").at(-1)!], folder_id: d.folder_id || undefined
      }));
      const other = dirs.flatMap((d,i) => d.folder_id ? [] : [i]);
      for (let i = 0; current && i < other.length; i += 128) {
        const block = other.slice(i,i+128);
        const paths = block.map(j => {
          const path = scan.library_root + "/" + dirs[j].rel_path;
          return scan.library_root.includes("\\") ? path.replaceAll("/", "\\") : path;
        });
        const info = await invoke<[Clues,string][]>("batch_clues", {paths});
        info.forEach(([c],j) => { groups[block[j]] = {...c,primary:dirs[block[j]].rel_path.split("/").at(-1)}; });
      }
      if (!current) return;
      evidence.current=new Map(dirs.map((dir,i)=>[dir.rel_path,groups[i]]));
      const extra = await resolveFolderIds(resolverSource(saved), groups, products, () => current && !skip.current, setNotice);
      if (current) worker.postMessage({products:[...products,...extra],groups,learned});
    }
    preview().catch(e => { worker.terminate(); if (current) { setMatches([]); setNotice(String(e)); } });
    return () => { current = false; worker.terminate(); };
  }, [scan,learned]);
  const plan=useMemo(()=>libraryPlan(dirs,matches??[],new Set(scan.assets.map(a=>itemId(a.url)).filter(Boolean))),[scan,dirs,matches]);
  return {source,evidence,learned, skip:()=>{skip.current=true; setNotice("已跳过核验");}, groups:plan, notice, loading:dirs.length > 0 && !matches};
}
