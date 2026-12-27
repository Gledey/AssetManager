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
