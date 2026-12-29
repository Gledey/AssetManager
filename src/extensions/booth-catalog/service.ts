import { resolveFolderIds } from "./resolveFolderIds";
import { resolveIds } from "./api";
import type { Product } from "./boothCatalog";

export { observeCatalog, loadCatalog, resolverSource, demandEnabled } from "./catalogStore";

export function resolveMissing(source: string, groups: {folder_id?: string}[], products: Product[],
  active: () => boolean, notice: (message: string) => void) {
  return resolveFolderIds(source, groups, products, active, notice, resolveIds);
}
