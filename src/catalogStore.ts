import { invoke } from "@tauri-apps/api/core";
import { updateCatalog, type Catalog, type Transfer } from "./boothCatalog";

interface Snapshot { source: string; parts: Catalog; checked?: number; transfer?: Transfer }

function snapshot(write?: Snapshot): Promise<Snapshot> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("booth-catalog", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("catalog");
    open.onerror = () => reject(open.error);
    open.onblocked = () => reject(Error("目录缓存被占用"));
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction("catalog", write ? "readwrite" : "readonly");
      const store = tx.objectStore("catalog");
      const request = write ? store.put(write, "active") : store.get("active");
      tx.oncomplete = () => resolve(write ?? request.result ?? { source: "", parts: {} });
      tx.onabort = () => reject(tx.error);
      db.close();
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
export function syncCatalog(source: string, automatic = false, token = "") {
  const task = queue.then(async () => {
    const current = await loadCatalog();
    if (automatic && (automaticSource() !== source || source !== current.source ||
      Date.now() - (current.checked ?? 0) < 86400000)) return current;
    let transfer: Transfer | undefined;
    const parts = await updateCatalog(source, source === current.source ? current.parts : {}, async address => {
      const bytes = await invoke<ArrayBuffer>("fetch_catalog_part", { url: String(address), token: token || null });
      return new Response(bytes);
    }, stats => { transfer = stats; });
    if (automatic && automaticSource() !== source) return current;
    if (token) await invoke('save_catalog_token', { url: source, token });
    return snapshot({ source, parts, transfer, checked: Date.now() });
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
