import type { Asset } from "../../core/api";
import type { Product } from "../product";
import { itemId } from "../../core/itemId.ts";
export { itemId };

export function mergeProducts(assets: Asset[], catalog: Product[]) {
  const rows = new Map(catalog.map(p => [p.id, p]));
  for (const asset of assets) {
    const id = itemId(asset.url);
    if (!id) continue;
    const row = rows.get(id) ?? { id, title: asset.name, shop: asset.author, aliases: [] };
    rows.set(id, { ...row, aliases: [...new Set([...row.aliases, asset.alias, asset.name].filter(Boolean))] });
  }
  return [...rows.values()];
}

export function duplicateTarget(assets: Asset[], id: string, target: string) {
  return assets.some(asset => itemId(asset.url)===id &&
    asset.rel_path.split("/").slice(0,-1).join("/").toLowerCase()===target.toLowerCase());
}
export const conflictMessage="同一分类已有该商品，请更换目标分类或切到本地录入改名。";
