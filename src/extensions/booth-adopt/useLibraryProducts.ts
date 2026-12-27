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
    const controller = new AbortController();
    skip.current = false;
    setMatches(undefined);
    setNotice("");
    async function preview() {
      const saved = await catalog?.loadCatalog().catch(() => null);
      if (!current) return;
      setSource(saved?.source ?? "");
      const products = mergeProducts(scan.assets, saved ? Object.values(saved.parts).flat() : []);
      const groups: Clues[] = dirs.map(d => ({
        ids: [], names: [d.rel_path.split("/").at(-1)!], folder_id: d.folder_id || undefined
      }));
      const other = dirs.flatMap((d,i) => d.folder_id ? [] : [i]);
      for (let i = 0; current && i < other.length; i += 128) {
        const block = other.slice(i,i+128);
        const paths = block.map(j => dirs[j].rel_path);
        const info = await batchClues(paths, controller.signal, scan.library_root);
        if (!current) return;
        info.forEach(([c],j) => { groups[block[j]] = {...c,primary:dirs[block[j]].rel_path.split("/").at(-1)}; });
      }
      if (!current) return;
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
  return {source,evidence,learned, skip:()=>{skip.current=true; setNotice("已跳过核验");}, groups:plan, notice, loading:dirs.length > 0 && !matches};
}
