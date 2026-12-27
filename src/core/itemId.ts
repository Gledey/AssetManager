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

export function duplicateTarget(assets: readonly { url: string; rel_path: string }[], id: string, target: string) {
  return assets.some(asset => itemId(asset.url) === id &&
    asset.rel_path.split("/").slice(0, -1).join("/").toLowerCase() === target.toLowerCase());
}

export const conflictMessage = "同一分类已有该商品，请更换目标分类或切到本地录入改名。";
