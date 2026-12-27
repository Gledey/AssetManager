import { compareVersions } from "../booth-picker/compareVersions.ts";
import type { Scan } from "../../core/api";
import type { Candidate } from "../booth-picker/boothMatch";

export function productCards<T extends {rel_path:string; url:string; version?:string; cover_path?:string|null; created_at?:string}>(assets:T[], idOf:(url:string) => string, selected?:string) {
  const cards = new Map<string,T>();
  for (const a of assets) {
    const key = idOf(a.url) || "path:" + a.rel_path;
    const prior=cards.get(key);
    if (!prior || a.rel_path===selected || (prior.rel_path!==selected &&
      (compareVersions(a.version??"",prior.version??"") || Number(!!a.cover_path)-Number(!!prior.cover_path) ||
        (a.created_at??"").localeCompare(prior.created_at??""))>0)) cards.set(key,a);
  }
  return [...cards.values()];
}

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
    const key = id || "path:" + item.rel_path;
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
