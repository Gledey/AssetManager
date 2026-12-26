import { invoke } from "@tauri-apps/api/core";
import type { Clues } from "./boothMatch";
import { validateProducts, type Product } from "./boothCatalog.ts";

interface Reply { state: string; title?: string; shop?: string }

export async function resolveFolderIds(source: string | undefined, groups: Clues[], products: Product[],
  active: () => boolean, notice: (message: string) => void,
  request = (url: string, ids: string[]) => invoke<Record<string, Reply>>("resolve_catalog_ids", {url, ids})) {
  const existing = new Set(products.map(p => p.id));
  const ids = [...new Set(groups.flatMap(c => c.folder_id && !existing.has(c.folder_id) ? [c.folder_id] : []))];
  const found: Product[] = [];
  if (!ids.length) return found;
  if (!source || !source.startsWith("https://") || !source.endsWith("/manifest.json")) {
    notice("有编号未收录。可在设置中同步支持核验的目录并开启编号核验。");
    return found;
  }
  const cache = new Map<string,Product>();
  let time=Date.now();
  try {
    const saved=JSON.parse(localStorage.getItem("booth-resolved-cache")??"null");
    if(saved?.source===source && Date.now()-saved.time<3600000) {
      validateProducts(saved.items);
      time=saved.time;
      for(const item of saved.items as Product[]) cache.set(item.id,item);
    }
  } catch { /* optional cache */ }
  for(const id of ids) {const item=cache.get(id);if(item)found.push(item);}
  const deadline = Date.now() + Math.min(1800000, 90000 + ids.length * 5000);
  try {
    let pending = ids.filter(id=>!cache.has(id));
    while (pending.length && active() && Date.now() < deadline) {
      const next: string[] = [];
      for (let start = 0; start < pending.length && active(); start += 250) {
        const block = pending.slice(start, start + 250);
        notice("正在核验文件夹编号，已找到 " + found.length + " / " + ids.length + "。只向目录服务器发送缺失编号。");
        let timer: ReturnType<typeof setInterval> | undefined;
        const cancelled=new Promise<null>(resolve=>{
          timer=setInterval(()=>{if(!active()) resolve(null);},150);
        });
        const reply = await Promise.race([request(source,block),cancelled]).finally(()=>clearInterval(timer));
        if (!reply) return found;
        if (!active()) return found;
        for (const id of block) {
          const item = reply[id];
          if (item?.state === "pending" || item?.state === "busy") next.push(id);
          if (item?.state === "found" && item.title && item.shop) {
            const product = { id, title: item.title, shop: item.shop, aliases: [] };
            try { validateProducts([product], existing); } catch { continue; }
            cache.set(id,product);
            found.push(product);
          }
        }
      }
      pending = next;
      if (pending.length) {
        for (let i = 0; active() && i < (pending.length > 10 ? 20 : 6); i++)
          await new Promise(resolve => setTimeout(resolve, 500));
      }
    }
    notice("核验通过 " + found.length + " 个编号，未确认 " + (ids.length - found.length) + " 个。");
  } catch (error) { if (active()) notice("保留本地结果，" + String(error)); }
  if (found.length && active()) {
    try {
      localStorage.setItem("booth-resolved-cache", JSON.stringify({source,time,items:[...cache.values()].slice(-2000)}));
    } catch { /* optional cache */ }
  }
  return found;
}
