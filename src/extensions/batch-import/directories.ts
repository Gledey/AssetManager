import { groupKey, groupVersions } from "./versionGroups.ts";
import { itemId } from "../../core/itemId.ts";
import type { Scan } from "../../core/api";
import type { Candidate } from "../product";
import type { Match, Row } from "./mapping";

type Entry = Scan["untracked_dirs"][number];
export interface DirectoryRow extends Row {
  entries: Entry[];
  checked: boolean;
  recommended: boolean;
}

export function directoryRow(entries: Entry[], matches: Candidate[] = [], ready = false, automatic = false): DirectoryRow {
  const top = matches[0];
  const locked = entries.find(e => e.folder_id)?.folder_id;
  const verified = top && top.title !== "BOOTH #" + top.id;
  const checked = automatic && !!verified && ready && (!locked || locked === top.id);
  return {
    path: entries[0].rel_path, entries, matches,
    files: entries.map(e => ({ path: e.rel_path, matches, version: "" })),
    choice: !automatic ? "manual" : locked || (verified ? top.id : ""),
    checked, recommended: checked,
  };
}

// Manual rows are one-to-one with the current scan, even after a category or ignore action.
export function syncManualRows(rows: DirectoryRow[], dirs: Entry[]) {
  const previous = new Map(rows.map(row => [row.path, row]));
  return dirs.map(entry => {
    const row = previous.get(entry.rel_path);
    return row ? { ...row, entries: [entry] } : directoryRow([entry]);
  });
}

export function directoryId(row: DirectoryRow) {
  const id = row.choice === "manual" ? (row.link && itemId(row.link)) : row.choice;
  if (!id || !/^[1-9]\d{0,18}$/.test(id)) return "";
  return row.entries.some(e => e.folder_id && e.folder_id !== id) ? "" : id;
}

export function directoryPlan(rows: DirectoryRow[]) {
  return rows.flatMap(row => {
    const id = !row.result && row.checked && directoryId(row);
    return id ? row.entries.map(e => ({ path: e.rel_path, id })) : [];
  });
}

// Mapping is an explicit confirmation, but never overrides a numbered directory.
export function mapDirectories(rows: DirectoryRow[], matched: ReadonlyMap<string, Match>) {
  let conflicts = 0, filled = 0;
  function bind(row: DirectoryRow, hit: Match) {
    const candidate = row.matches.find(m => m.id === hit.id && m.title !== "BOOTH #" + hit.id);
    const locked = row.entries.some(e => e.folder_id);
    const choice = locked && row.choice !== "manual" ? hit.id : candidate?.id ?? "manual";
    return { ...row, choice, error: undefined, link: choice === "manual" ? hit.url : "", checked: true, edited: true };
  }
  const result = rows.flatMap(row => {
    if (row.result) return [row];
    const hits = row.entries.map(entry => {
      const hit = matched.get(entry.rel_path);
      if (!hit) return;
      if (entry.folder_id && entry.folder_id !== hit.id) { conflicts++; return; }
      filled++;
      return hit;
    });
    if (!hits.some(Boolean)) return [row];
    const first = hits[0];
    if (first && hits.every(hit => hit?.id === first.id)) return [bind(row, first)];
    return row.entries.map((entry, i) => {
      const single = { ...row, path: entry.rel_path, entries: [entry], files: [row.files[i]] };
      return hits[i] ? bind(single, hits[i]) : single;
    });
  });
  return { rows: result, conflicts, filled };
}

function sourceCategory(path: string) {
  return path.split("/").slice(0, -1).join("/");
}

export function selectionKey(row: DirectoryRow) {
  const id = !row.result && row.checked && directoryId(row);
  return id ? groupKey(id, sourceCategory(row.path)) : "";
}

export function discoveryGroups(rows: DirectoryRow[], preferred = new Map<string, string>()) {
  return groupVersions(rows.flatMap(row => {
    const id = !row.result && row.checked && directoryId(row);
    return id ? row.files.map(f => ({
      id, path: f.path, version: f.version, scope: sourceCategory(f.path),
    })) : [];
  }), preferred);
}
