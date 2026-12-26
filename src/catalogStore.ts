import { updateCatalog, type Catalog } from "./boothCatalog";

interface Snapshot { source: string; parts: Catalog }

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

export async function syncCatalog(source: string) {
  const current = await loadCatalog();
  const parts = await updateCatalog(source, current.parts);
  return snapshot({ source, parts });
}
