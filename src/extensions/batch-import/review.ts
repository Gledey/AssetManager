import type { DirectoryRow } from "./directories";
import { groupKey } from "./versionGroups.ts";

export const labels = { all:"待处理", changed:"有变化", ready:"高置信", weak:"低置信",
  unknown:"未识别", conflict:"候选冲突", existing:"库内已有", failed:"失败", later:"稍后处理" };

export function reviewKind(row: DirectoryRow, known: Set<string>) {
  if (row.error) return "failed";
  const top = row.matches[0];
  if (row.matches.filter(c=>c.score>=82).length > 1 && !top.confident) return "conflict";
  if (!top || top.title === "BOOTH #" + top.id) return "unknown";
  if (!top.confident) return "weak";
  return known.has(top.id) ? "existing" : "ready";
}

// Use stable evidence, independent of checkboxes or a partially typed link.
export function reviewKey(row: DirectoryRow) {
  const top = row.matches[0];
  const id = row.entries[0].folder_id || (top?.confident && top.id);
  return id ? groupKey(id,row.path.split("/").slice(0,-1).join("/")) : "path:" + row.path;
}

export function partitionRows(rows: DirectoryRow[], deferred: Set<string>) {
  const keys = new Set(rows.filter(r=>deferred.has(r.path)).map(reviewKey));
  const active: DirectoryRow[] = [], later: DirectoryRow[] = [];
  for (const row of rows) (keys.has(reviewKey(row)) ? later : active).push(row);
  return { active, later };
}

export function readPaths(key:string): Set<string> {
  try {
    const paths:unknown = JSON.parse(localStorage.getItem(key) || "[]");
    if (Array.isArray(paths) && paths.every(p=>typeof p==="string")) return new Set(paths);
  } catch { /* Storage may be unavailable. */ }
  return new Set();
}
