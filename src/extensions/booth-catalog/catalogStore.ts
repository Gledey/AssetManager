import { fetchPart, saveToken } from "./api.ts";
import { catalogDiffers, updateCatalog, type Catalog, type Product, type Transfer } from "./boothCatalog.ts";

type Listener = (previous:Catalog, latest:Catalog) => void;
const listeners = new Set<Listener>();
export function observeCatalog(listener:Listener) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

interface Snapshot { manifest?:ArrayBuffer; source: string; parts: Catalog; checked?: number; transfer?: Transfer }

function snapshot(write?:Snapshot): Promise<Snapshot> {
  return record<Snapshot>("active",write).then(data=>data??{source:"",parts:{}});
}

function record<T>(key:string,write?:T): Promise<T|undefined> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("booth-catalog", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("catalog");
    open.onerror = () => reject(open.error);
    let blocked = false;
    open.onblocked = () => { blocked=true; reject(Error("目录缓存被占用")); };
    open.onsuccess = () => {
      const db = open.result;
      if (blocked) {db.close();return;}
      try {
        const tx = db.transaction("catalog", write ? "readwrite" : "readonly");
        const store = tx.objectStore("catalog");
        // Publish the new snapshot and retire staging entries in one transaction.
        if (write && key==="active") store.clear();
        const request = write ? store.put(write,key) : store.get(key);
        tx.oncomplete = () => {
          db.close();
          resolve(write ?? request.result);
        };
        tx.onerror = tx.onabort = () => { db.close(); reject(tx.error ?? Error("目录缓存事务失败")); };
      } catch (e) {db.close();reject(e);}
    };
  });
}

export const loadCatalog = () => snapshot();

const preference = "booth-auto-update-source";
export function automaticSource() {
  return localStorage.getItem(preference) || "";
}
export function setAutomaticSource(source: string) {
  localStorage.setItem(preference, source);
}

let queue: Promise<unknown> = Promise.resolve();
export function clearCatalog() {
  const task=queue.then(async () => {
    const result=await snapshot({source:"",parts:{}});
    setAutomaticSource("");
    localStorage.removeItem("booth-detail");
    localStorage.removeItem("booth-resolver");
    localStorage.removeItem("booth-resolved-cache");
    return result;
  });
  queue=task.catch(()=>undefined);
  return task;
}

export function demandEnabled(data?: Snapshot | null) {
  return !!data?.transfer?.detail && !!data.source && localStorage.getItem("booth-detail") === data.source;
}

export function resolverSource(data?: Snapshot | null) {
  return data?.transfer?.resolve && localStorage.getItem("booth-resolver") === data.source ? data.source : "";
}

export function syncCatalog(source: string, automatic = false, token = "", progress?:(done:number,total:number,bytes:number)=>void) {
  const task = queue.then(async () => {
    const current = await loadCatalog();
    if (automatic && (automaticSource() !== source || source !== current.source ||
      Date.now() - (current.checked ?? 0) < 86400000)) return current;
    let transfer: Transfer | undefined;
    const staging={
      manifest:source===current.source ? current.manifest : undefined,
      load:(hash:string)=>record<Product[]>(source+"#"+hash),
      save:async(hash:string,rows:Product[])=>{ await record(source+"#"+hash,rows); },
      progress
    };
    const parts = await updateCatalog(source, source === current.source ? current.parts : {}, async (address,options) => {
      const tag=new Headers(options?.headers).get("If-None-Match");
      const bytes = await fetchPart(String(address), token || null, tag?.slice(1,-1) ?? null);
      return tag && !bytes.byteLength ? new Response(null,{status:304}) : new Response(bytes);
    }, stats => { transfer = stats; },staging);
    if (automatic && automaticSource() !== source) return current;
    if (token) await saveToken(source, token);
    const data=await snapshot({ source, parts, manifest:staging.manifest, transfer, checked: Date.now() });
    localStorage.removeItem("booth-resolved-cache");
    if (!transfer?.detail || source!==current.source) localStorage.removeItem("booth-detail");
    if (!transfer?.resolve || source!==current.source) localStorage.removeItem("booth-resolver");
    if (catalogDiffers(current,data)) {
      for (const listener of listeners) listener(current.parts,data.parts);
    }
    return data;
  });
  queue = task.catch(() => undefined);
  return task;
}

export function monitorCatalog() {
  const check = async () => {
    const source = automaticSource();
    if (source) await syncCatalog(source, true);
  };
  const run = () => { void check().catch(() => { /* Keep the previous snapshot and retry next hour. */ }); };
  run();
  const timer = window.setInterval(run, 3600000);
  return () => window.clearInterval(timer);
}
