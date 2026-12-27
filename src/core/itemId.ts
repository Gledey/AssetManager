export function itemId(input: string) {
  try {
    const url = new URL(input.trim());
    if (!/^https?:$/.test(url.protocol) || !/(^|\.)booth\.pm$/.test(url.hostname)) return "";
    const match = url.pathname.match(/^\/+(?:([a-zA-Z-]+)\/)?items\/([0-9]+)\/*$/);
    if (!match) return "";
    return match[2];
  } catch {
    return "";
  }
}

type ProductAsset = { url: string; rel_path: string };

function sameCategory(asset: ProductAsset, target: string) {
  return asset.rel_path.split("/").slice(0, -1).join("/").toLowerCase() === target.toLowerCase();
}

export function findDuplicateInCategory<T extends ProductAsset>(assets: readonly T[], id: string, target: string) {
  return assets.find(asset => !!id && itemId(asset.url) === id && sameCategory(asset, target));
}

export function findOtherDuplicates<T extends ProductAsset>(assets: readonly T[], id: string, target: string) {
  return assets.filter(asset => !!id && itemId(asset.url) === id && !sameCategory(asset, target));
}

export function duplicateTarget(assets: readonly ProductAsset[], id: string, target: string) {
  return !!findDuplicateInCategory(assets, id, target);
}

export const conflictMessage = "同一分类已有该商品，请更换目标分类或切到本地录入改名。";
