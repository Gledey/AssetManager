import { compareVersions } from "../booth-picker/compareVersions.ts";
export { compareVersions };

export interface VersionItem {
  path: string;
  version: string;
  id: string;
}

// Only confirmed rows are submitted. Never infer identity from the version string.
export function groupVersions(items: VersionItem[], preferred = new Map<string, string>()) {
  const groups = new Map<string, VersionItem[]>();
  for (const row of items) {
    if (!row.id) continue;
    if (!groups.has(row.id)) groups.set(row.id, []);
    groups.get(row.id)!.push(row);
  }
  return [...groups].map(([id, members]) => {
    members.sort((a, b) => compareVersions(b.version, a.version));
    const source = members.find(m => m.path === preferred.get(id)) ?? members[0];
    const paths = members.map(m => m.path);
    const leaves = paths.map(path => path.replace(/[\\/]+$/,"").split(/[\\/]/).at(-1)!.normalize("NFC").toLowerCase());
    return { id, paths, members, source, collision: new Set(leaves).size < paths.length };
  });
}
