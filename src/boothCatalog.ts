export interface Product {
  id: string;
  title: string;
  shop: string;
  aliases: string[];
}
export type Catalog = Record<string, Product[]>;

function label(value: unknown) {
  return typeof value === "string" && value.trim() && value.length <= 512;
}

export function validateProducts(rows: unknown, seen = new Set<string>()): asserts rows is Product[] {
  if (!Array.isArray(rows)) throw Error("商品目录应为数组");
  for (const row of rows) {
    if (!row || typeof row.id !== "string" || !/^[1-9]\d{0,18}$/.test(row.id)
      || seen.has(row.id) || !label(row.title) || !label(row.shop)
      || !Array.isArray(row.aliases) || row.aliases.length > 64 || !row.aliases.every(label)
      || Object.keys(row).some(key => !["id", "title", "shop", "aliases"].includes(key))) {
      throw Error("商品字段无效或 ID 重复");
    }
    seen.add(row.id);
  }
}

export async function updateCatalog(source: string, previous: Catalog, request = fetch): Promise<Catalog> {
  const url = new URL(source);
  if (url.origin !== "https://raw.githubusercontent.com" || !url.pathname.endsWith("/manifest.json")
      || url.username || url.password || url.search || url.hash) throw Error("请填写 GitHub Raw 清单地址");
  async function read(address: URL) {
    const res = await request(address, { cache: "no-store", credentials: "omit", redirect: "error",
      referrerPolicy: "no-referrer", signal: AbortSignal.timeout(15000) });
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
  const manifest = decode(await read(url));
  if (manifest?.version !== 1 || !Array.isArray(manifest.parts) || manifest.parts.length > 64
    || new Set(manifest.parts).size !== manifest.parts.length) throw Error("目录清单格式错误");
  const next: Catalog = {};
  const seen = new Set<string>();
  for (const hash of manifest.parts) {
    if (typeof hash !== "string" || !/^[a-f0-9]{64}$/.test(hash)) throw Error("分片名称错误");
    let rows = previous[hash];
    if (!rows) {
      const bytes = await read(new URL(hash + ".json", url));
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
      if (Array.from(digest, n => n.toString(16).padStart(2, "0")).join("") !== hash) throw Error("目录校验失败");
      rows = decode(bytes);
    }
    validateProducts(rows, seen);
    next[hash] = rows;
  }
  return next;
}
