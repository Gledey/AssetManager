import type { Product } from "./boothCatalog";

export interface Clues { names: string[]; ids: string[] }
export interface Candidate extends Product {
  reason: string;
  score: number;
  confident: boolean;
}

export function normalize(input: string) {
  return input.normalize("NFKC").toLowerCase()
    .replace(/\.(?:unitypackage|zip|7z|rar|fbx|prefab|unity|vrm|txt|md|url|png|jpg)$/u, "")
    .replace(/【[^】]*(?:対応|セール|割引)[^】]*】/gu, " ")
    .replace(/(?:^|[^\p{L}\p{N}])(?:v(?:er(?:sion)?)?\.?[\s_-]*\d+(?:\.\d+)*|20\d{2}[-_.]?\d{2}[-_.]?\d{2}|[248]k|unity(?:\s*20\d\d(?:\.\d+)*)?|sdk\d*|vrchat|vrc|readme|booth)(?![\p{L}\p{N}])/gu, " ")
    .replace(/[^\p{L}\p{N}]/gu, "");
}

export function distinctive(key: string) {
  return key.length >= (/[^\x00-\x7f]/.test(key) ? 2 : 4)
    && /\p{L}/u.test(key) && !/^(?:model\d*|dress|avatar|texture[s]?|sample|prefab|material[s]?|衣服|説明書)$/.test(key);
}

export function rank(products: Product[], clues: Clues, learned: [string, string][] = []): Candidate[] {
  const rows = new Map(products.map(p => [p.id, p]));
  const keys = [...new Set(clues.names.map(normalize).filter(distinctive))];
  const direct = new Set(clues.ids.filter(id => /^[1-9]\d{0,18}$/.test(id)));
  const known = new Map<string, string>();
  for (const [key, id] of learned) {
    if (keys.includes(key) && /^[1-9]\d{0,18}$/.test(id)) known.set(id, key);
  }
  for (const id of [...direct, ...known.keys()]) {
    if (!rows.has(id)) rows.set(id, { id, title: "BOOTH #" + id, aliases: [], shop: "" });
  }
  const results: Candidate[] = [];
  for (const product of rows.values()) {
    let score = 0;
    let reason = "";
    if (direct.has(product.id)) {
      score = 110;
      reason = "素材中的商品链接或 ID";
    } else if (known.has(product.id)) {
      score = 100;
      reason = "本机确认过的名称";
    } else if (keys.length) {
      for (const raw of [product.title, ...product.aliases]) {
        const name = normalize(raw);
        if (!distinctive(name)) continue;
        for (const key of keys) {
          const value = key === name ? 90 :
            key.includes(name) && name.length >= 5 ? 76 :
            name.includes(key) && key.length >= 5 && key.length >= name.length * 0.55 ? 64 : 0;
          if (value > score) {
            score = value;
            reason = (raw === product.title ? "商品名" : "别名") + (value === 90 ? "一致" : "部分相符");
          }
        }
      }
      const shop = normalize(product.shop);
      if (score && distinctive(shop) && keys.some(key => key.includes(shop))) {
        score += 9;
        reason += " · 店铺相符";
      }
    }
    if (score) results.push({ ...product, score, reason, confident: false });
  }
  results.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const best = results[0];
  if (best && best.score >= 85 && best.score - (results[1]?.score ?? 0) >= 9) best.confident = true;
  return results.slice(0, 3);
}
