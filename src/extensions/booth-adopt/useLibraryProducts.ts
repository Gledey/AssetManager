import { useEffect, useRef, useState, useMemo } from "react";
import { batchClues } from "../booth-picker/api";
import type { Scan } from "../../core/api";
import { catalogService as catalog } from "virtual:modules";
import { mergeProducts } from "../booth-picker/boothProducts";
import { matchProducts } from "../booth-picker/worker";
import { itemId } from "../../core/itemId";
import { useBoothAlias } from "../booth-picker/useBoothAlias";
import type { Candidate, Clues } from "../booth-picker/boothMatch";
import { libraryPlan } from "./libraryPlan";

export async function libraryClues(scan: Scan, signal: AbortSignal) {
  const dirs = scan.untracked_dirs;
  const detected: string[] = [];
  const groups: Clues[] = dirs.map(d => ({
    ids: [], names: [d.rel_path.split("/").at(-1)!], folder_id: d.folder_id || undefined
  }));
  for (let i = 0; i < dirs.length; i += 128) {
    const paths = dirs.slice(i, i + 128).map(d => d.rel_path);
    const info = await batchClues(paths, signal, scan.library_root);
    info.forEach(([clues, version], j) => {
      const entry = dirs[i + j];
      detected.push(version);
      groups[i + j] = { ...clues, primary: entry.rel_path.split("/").at(-1),
        folder_id: entry.folder_id || clues.folder_id };
    });
  }
  return {groups,detected};
}

export function useLibraryProducts(scan: Scan) {
  const { learned } = useBoothAlias(scan.library_root, "");
  const [matches, setMatches] = useState<Candidate[][]>();
  const [versions, setVersions] = useState<string[]>([]);
  const evidence=useRef(new Map<string,Clues>());
  const skip=useRef(false);
  const [notice, setNotice] = useState("");
  const dirs = scan.untracked_dirs;
  useEffect(() => {
    if (!dirs.length) return;
    let current = true;
    const controller = new AbortController();
    skip.current = false;
    setMatches(undefined);
    setNotice("");
    async function preview() {
      const saved = await catalog?.loadCatalog().catch(() => null);
      if (!current) return;
      const products = mergeProducts(scan.assets, saved ? Object.values(saved.parts).flat() : []);
      const {groups,detected}=await libraryClues(scan,controller.signal);
      if (!current) return;
      setVersions(detected);
      evidence.current=new Map(dirs.map((dir,i)=>[dir.rel_path,groups[i]]));
      const extra = catalog ? await catalog.resolveMissing(catalog.resolverSource(saved), groups, products,
        () => current && !skip.current, setNotice) : [];
      const data = await matchProducts({ products: [...products, ...extra], groups, learned }, controller.signal);
      if (current) setMatches(data);
    }
    preview().catch(e => { if (current) { setMatches([]); setNotice(String(e)); } });
    return () => { current = false; controller.abort(); };
  }, [scan,learned]);
  const plan=useMemo(()=>libraryPlan(dirs,matches??[],new Set(scan.assets.map(a=>itemId(a.url)).filter(Boolean))),[scan,dirs,matches]);
  return {versions,matches,evidence,learned, skip:()=>{skip.current=true; setNotice("已跳过核验");}, groups:plan, notice, loading:dirs.length > 0 && !matches};
}
