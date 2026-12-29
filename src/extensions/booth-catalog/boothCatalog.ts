import type { Descriptor, Product } from "../product";
export type { Descriptor, Product } from "../product";
export const layerMedia = "application/vnd.assetmanager.products.v1+json";
export const catalogMedia = "application/vnd.assetmanager.catalog.v2+json";
export interface Transfer { search?: boolean; detail?: boolean; resolve?: boolean; version: number; downloaded: number; reused: number; bytes: number }

function descriptor(d: Descriptor, max: number) {
  return d && typeof d.digest === "string" && /^sha256:[a-f0-9]{64}$/.test(d.digest)
    && Number.isSafeInteger(d.size) && d.size > 0 && d.size <= max;
}

export type Catalog = Record<string, Product[]>;

function label(value: unknown) {
  return typeof value === "string" && value.trim() && value.length <= 512;
}

export function validateProducts(rows: unknown, seen = new Set<string>(), layered = false): asserts rows is Product[] {
  if (!Array.isArray(rows)) throw Error("商品目录应为数组");
  for (const row of rows) {
    if (!row || typeof row.id !== "string" || !/^[1-9]\d{0,18}$/.test(row.id)
      || seen.has(row.id) || !label(row.title) || !label(row.shop)
      || !Array.isArray(row.aliases) || row.aliases.length > 64 || !row.aliases.every(label)
      || ("detail" in row && (!layered || !descriptor(row.detail, 128 * 1024)))
      || Object.keys(row).some(key => !["id", "title", "shop", "aliases", "detail"].includes(key))) {
      throw Error("商品字段无效或 ID 重复");
    }
    seen.add(row.id);
  }
}

interface Checkpoints {
  manifest?: ArrayBuffer;
  load?: (hash:string)=>Promise<Product[] | undefined>;
  save?: (hash:string,rows:Product[])=>Promise<void>;
  progress?: (done:number,total:number,bytes:number)=>void;
}
export async function updateCatalog(source: string, previous: Catalog, request = fetch, report?: (stats: Transfer) => void, cache:Checkpoints={}): Promise<Catalog> {
  const url = new URL(source);
  if (url.protocol !== "https:" || !url.pathname.endsWith("/manifest.json")
      || url.username || url.password || url.search || url.hash) throw Error("请填写 HTTPS 商品清单地址");
  const checksum = async (bytes: ArrayBuffer) => {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    return Array.from(digest, n => n.toString(16).padStart(2, "0")).join("");
  };
  const validator = cache.manifest ? await checksum(cache.manifest) : "";
  async function read(address: URL) {
    const res = await request(address, { headers: address === url ? {Accept:catalogMedia,...(validator ? {"If-None-Match":'"'+validator+'"'} : {})} : {}, cache: "no-store", credentials: "omit", redirect: "error",
      referrerPolicy: "no-referrer", signal: AbortSignal.timeout(15000) });
    if (address===url && res.status===304 && cache.manifest) return cache.manifest;
    if (!res.ok) throw Error("目录请求失败 " + res.status);
    const reader = res.body?.getReader();
    if (!reader) throw Error("目录无内容");
    let size = 0;
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 4 * 1024 * 1024) {
        await reader.cancel();
        throw Error("目录分片过大");
      }
      chunks.push(value);
    }
    return new Blob(chunks).arrayBuffer();
  }
  const decode = (bytes: ArrayBuffer) => JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  const raw = await read(url);
  const manifest = decode(raw);
  const layered = manifest?.version === 2;
  const parts = layered ? manifest.layers : manifest?.parts;
  if (!Array.isArray(parts) || parts.length > (layered ? 4096 : 64)
    || (layered ? manifest.mediaType !== catalogMedia || !Number.isSafeInteger(manifest.count)
      || manifest.count < 0 : manifest?.version !== 1)) throw Error("目录清单格式错误");
  const next: Catalog = {};
  const seen = new Set<string>();
  const stats = {search:manifest.capabilities?.search==="resolve",detail:manifest.capabilities?.detail === "resolve",resolve:manifest.capabilities?.resolve === "resolve", version:manifest.version, downloaded:0, reused:0, bytes:0};
  let total = 0;
  const hashes = new Set<string>();
  const layers = parts.map(part=>{
    if (layered && (!descriptor(part, 4 * 1024 * 1024) || part.mediaType !== layerMedia
      || !Number.isSafeInteger(part.count) || part.count < 1)) throw Error("目录层描述错误");
    const hash = layered ? part.digest.slice(7) : part;
    if (typeof hash !== "string" || !/^[a-f0-9]{64}$/.test(hash) || hashes.has(hash)) throw Error("分片名称错误");
    if (layered && (total += part.size) > 256 * 1024 * 1024) throw Error("目录总量过大");
    hashes.add(hash);
    return {part,hash};
  });
  let cursor=0;
  let stopped=false;
  async function pull(index:number) {
    const {part,hash}=layers[index];
    let rows:Product[] | undefined = previous[hash];
    if (rows && layered) {
      // Server layers are compact UTF-8 JSON. Re-check cached data before reusing it.
      const encoded = new TextEncoder().encode(JSON.stringify(rows));
      if (encoded.length !== part.size || await checksum(encoded.buffer) !== hash) rows = undefined;
    }
    if (!rows && layered && cache.load) {
      const staged=await cache.load(hash);
      if(staged) {
        const encoded=new TextEncoder().encode(JSON.stringify(staged));
        if(encoded.length===part.size && await checksum(encoded.buffer)===hash) rows=staged;
      }
    }
    const downloaded=!rows;
    if (!rows) {
      const bytes = await read(new URL(hash + ".json", url));
      if ((layered && bytes.byteLength !== part.size) || await checksum(bytes) !== hash) throw Error("目录校验失败");
      rows = decode(bytes);
      stats.downloaded++;
      stats.bytes += bytes.byteLength;
    } else stats.reused++;
    validateProducts(rows, seen, layered);
    if (layered && part.count !== rows.length) throw Error("目录层条数错误");
    next[hash] = rows;
    if(layered && downloaded) await cache.save?.(hash,rows);
    if(!stopped) cache.progress?.(stats.reused+stats.downloaded,layers.length,stats.bytes);
  }
  async function worker() {
    while (!stopped && cursor<layers.length) {
      try {await pull(cursor++);}
      catch(e){stopped=true;throw e;}
    }
  }
  const workers=await Promise.allSettled(Array.from({length:Math.min(4,layers.length)},worker));
  for(const result of workers) if(result.status==="rejected") throw result.reason;
  if (layered && seen.size !== manifest.count) throw Error("目录总条数错误");
  if(layered) cache.manifest=raw;
  else delete cache.manifest;
  report?.(stats);
  return Object.fromEntries(layers.map(({hash})=>[hash,next[hash]]));
}

type IndexSnapshot = {source:string; parts:Record<string,unknown>};
export function catalogDiffers(before:IndexSnapshot, after:IndexSnapshot) {
  const keys=Object.keys(before.parts);
  return before.source!==after.source || keys.length!==Object.keys(after.parts).length ||
    keys.some(hash=>!Object.hasOwn(after.parts,hash));
}
