import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { HostProps } from "../../core/extension";
import type { Scan } from "../../core/api";
import type { Product } from "../product";
import { catalogService } from "virtual:modules";
import { readPaths } from "../batch-import/review";
import { mergeProducts } from "../booth-picker/boothProducts";
import { readFeedback } from "../booth-picker/recognitionFeedback";
import { matchProducts } from "../booth-picker/worker";
import { changedMatches } from "./libraryPlan";
import { libraryClues } from "./useLibraryProducts";

type Parts = Record<string,Product[]>;
type Update = { previous: Parts; latest: Parts };
const listeners = new Set<()=>void>();
function subscribe(listener:()=>void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
let status = { epoch:0, pending:false, error:"", root:"", paths:new Set<string>() };
function publish(next: Partial<typeof status>) {
  status = {...status,...next};
  listeners.forEach(listener=>listener());
}

function save(root:string, paths:Set<string>) {
  let error="";
  try { localStorage.setItem("review-changes:"+root, JSON.stringify([...paths])); }
  catch { error="变化标记仅在本次运行中有效。"; }
  publish({root,paths,error,pending:false});
}

export function useReview(scan?:Scan) {
  const state=useSyncExternalStore(subscribe,()=>status);
  const changed=useMemo(()=>{
    if(!scan) return new Set<string>();
    const paths=state.root===scan.library_root ? state.paths : readPaths("review-changes:"+scan.library_root);
    return new Set(scan.untracked_dirs.filter(d=>paths.has(d.rel_path)).map(d=>d.rel_path));
  },[scan,state]);
  return { ...state, changed, dismiss:()=>{ if(scan && !status.pending) save(scan.library_root,new Set()); } };
}

// Runs independently of any open preview. Never send keywords, resolve IDs or submit a plan.
export function ReviewMonitor({host}:HostProps) {
  const {scan}=host;
  const [update,setUpdate]=useState<Update>();
  useEffect(()=>catalogService?.observeCatalog((previous,latest)=>{
    setUpdate(old=>({previous:old?.previous ?? previous,latest}));
    publish({epoch:status.epoch+1,pending:true,error:""});
  }),[]);
  useEffect(()=>{
    if(!scan || !update) return;
    const library=scan;
    const controller=new AbortController();
    const {signal}=controller;
    async function compare({previous,latest}:Update) {
      const dirs=library.untracked_dirs;
      if(!dirs.length) return save(library.library_root,new Set());
      const {groups}=await libraryClues(library,signal);
      signal.throwIfAborted();
      const learned=readFeedback(library.library_root);
      const match=(parts:Parts)=>matchProducts({
        products:mergeProducts(library.assets,Object.values(parts).flat()),groups,learned
      },signal);
      const before=await match(previous);
      const after=await match(latest);
      signal.throwIfAborted();
      const paths=readPaths("review-changes:"+library.library_root);
      for(const path of changedMatches(dirs,before,after)) paths.add(path);
      save(library.library_root,new Set(dirs.filter(d=>paths.has(d.rel_path)).map(d=>d.rel_path)));
    }
    void compare(update).catch(()=>{
      if(!signal.aborted) publish({pending:false,error:"复查失败，请重新打开待处理中心检查候选。"});
    }).finally(()=>{
      if(!signal.aborted) setUpdate(current=>current===update ? undefined : current);
    });
    return ()=>controller.abort();
  },[scan,update]);
  return null;
}
