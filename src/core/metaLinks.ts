import type { ImportedMeta } from "./api";
import { itemId } from "./itemId.ts";

export function pickSingleMeta(metas: (ImportedMeta | null)[]) {
  const records = metas.filter((meta): meta is ImportedMeta => !!meta);
  let selected: { meta: ImportedMeta; boothId: string } | undefined;
  for (const meta of records) {
    const boothId = itemId(meta.url);
    if (!boothId) continue;
    if (selected && selected.boothId !== boothId) return undefined;
    selected ??= { meta, boothId };
  }
  return selected ?? (records.length === 1 ? { meta: records[0], boothId: "" } : undefined);
}

export function metaBoothLinks(paths: string[], metas: (ImportedMeta | null)[]) {
  const links = new Map<string, { id: string; url: string; meta: ImportedMeta }>();
  paths.forEach((path, i) => {
    const meta = metas[i];
    const id = meta && itemId(meta.url);
    if (meta && id) links.set(path, { id, url: meta.url, meta });
  });
  return links;
}
