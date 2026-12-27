import type { Asset } from "../../core/api";
import type { Product } from "../product";
import { itemId, duplicateTarget, conflictMessage } from "../../core/itemId.ts";
export { itemId, duplicateTarget, conflictMessage };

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
