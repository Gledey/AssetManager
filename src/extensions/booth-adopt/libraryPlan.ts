import { groupKey } from "../batch-import/versionGroups.ts";
import type { Scan } from "../../core/api";
import type { Candidate } from "../booth-picker/boothMatch";

type Entry = Scan["untracked_dirs"][number];
export interface ProductGroup {
  key: string;
  entries: Entry[];
  match?: Candidate;
  candidates: Candidate[];
  existing: boolean;
  ready: boolean;
}

export function libraryPlan(items: Entry[], matches: Candidate[][], known: Set<string>) {
  const groups = new Map<string,ProductGroup>();
  items.forEach((item,i) => {
    const match = matches[i]?.[0];
    const verified = !!match?.confident && match.title !== "BOOTH #" + match.id
      && (!item.folder_id || item.folder_id === match.id);
    const id = item.folder_id || (verified ? match.id : "");
    const scope = item.rel_path.split("/").slice(0, -1).join("/");
    const key = id ? groupKey(id, scope) : "path:" + item.rel_path;
    const existing = known.has(id);
    const ready = verified && !existing;
    const group = groups.get(key);
    if (group) {
      group.entries.push(item);
      group.ready &&= ready;
    } else groups.set(key,{key,entries:[item],match,candidates:matches[i]??[],existing,ready});
  });
  return [...groups.values()];
}

export function adoptionRows(groups: ProductGroup[], confirmed = new Set<string>()) {
  return groups.flatMap(group => {
    const match = group.match;
    if (!match || (!group.ready && !confirmed.has(group.key)) || match.title === "BOOTH #" + match.id ||
        group.entries.some(e => e.folder_id && e.folder_id !== match.id)) return [];
    return group.entries.map(entry => ({
      path: entry.rel_path, id: match.id
    }));
  });
}

export function changedMatches(entries:Entry[], before:Candidate[][], after:Candidate[][]) {
  const signature=(rows:Candidate[])=>JSON.stringify(rows.map(c=>[c.id,c.title,c.shop,c.score,c.confident,c.reason]));
  return entries.flatMap((entry,i)=>signature(before[i])===signature(after[i])?[]:[entry.rel_path]);
}
