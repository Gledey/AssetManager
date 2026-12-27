import { compareVersions } from "./compareVersions.ts";
export { compareVersions };

export interface VersionItem {
  path: string;
  version: string;
  id: string;
  scope?: string;
}

// Only confirmed rows are submitted. Never infer identity from the version string.
export function groupKey(id: string, scope = "") {
  return scope ? JSON.stringify([scope, id]) : id;
}

export function groupVersions(items: VersionItem[], preferred = new Map<string, string>()) {
  const groups = new Map<string, VersionItem[]>();
  for (const row of items) {
    if (!row.id) continue;
    const key = groupKey(row.id, row.scope);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(row);
  }
  return [...groups].map(([key, members]) => {
    members.sort((a, b) => compareVersions(b.version, a.version));
    const source = members.find(m => m.path === preferred.get(key)) ?? members[0];
    const paths = members.map(m => m.path);
    const leaves = paths.map(path => path.replace(/[\\/]+$/,"").split(/[\\/]/).at(-1)!.normalize("NFC").toLowerCase());
    return { key, id: source.id, sourceCategory: source.scope ?? "", paths, members, source, collision: new Set(leaves).size < paths.length };
  });
}
