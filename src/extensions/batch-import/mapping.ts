import { itemId } from "../../core/itemId.ts";
import type { Candidate } from "../product";

export interface BatchMappingEntry { file: string; url: string }
export interface FileMatch { path: string; version: string; matches: Candidate[]; blocked?: string[] }

export function alreadyManaged(top: Candidate | undefined, known: Set<string>) {
  return !!top?.confident && known.has(top.id);
}
export interface Row {
  edited?: boolean;
  path: string;
  files: FileMatch[];
  matches: Candidate[];
  choice: string;
  link?: string;
  result?: string;
  summary?: string;
  error?: string;
}

const slash = (s: string) => s.replaceAll("\\", "/").replace(/\/+$/, "");
const fold = (s: string) => s.normalize("NFC").toLowerCase();
const leaf = (s: string) => s.slice(s.lastIndexOf("/") + 1);

export function mappingKeys(paths: readonly string[], root?: string) {
  const keys = new Map<string, string>();
  const counts = new Map<string, number>();
  const base = root && slash(root).split("/");
  // Count only suffixes still shared by multiple paths at each depth.
  let pending = paths.map(path => ({ path, parts: slash(path).split("/") }));
  for (let depth = 1; pending.length; depth++) {
    counts.clear();
    const candidates = pending.map(({ parts }) => parts.slice(-depth).join("/"));
    for (const name of candidates) counts.set(fold(name), (counts.get(fold(name)) ?? 0) + 1);
    pending = pending.filter(({ path, parts }, i) => {
      let key = candidates[i];
      if (counts.get(fold(key))! > 1 && depth === 1 && parts.length === 1) key = "./" + key;
      else if (counts.get(fold(key))! > 1 && depth < parts.length) {
        if (base && base.every((part, j) => fold(part) === fold(parts[j] ?? ""))) {
          const relative = parts.slice(base.length);
          // Distinguish the file directly under root from an ambiguous bare name.
          key = (relative.length === 1 ? "./" : "") + relative.join("/");
        } else return true;
      }
      keys.set(path, key);
      return false;
    });
  }
  return keys;
}

export type Match = { id: string; url: string };
export function applyBatchMapping(paths: readonly string[], entries: readonly BatchMappingEntry[], root?: string, mode: "import" | "adopt" = "import") {
  const exact = new Map<string, string | null>();
  const folded = new Map<string, string | null>();
  const leaves = new Map<string, string | null>();
  function add(index: Map<string, string | null>, key: string, path: string) {
    index.set(key, index.has(key) ? null : path);
  }
  for (const [path, key] of mappingKeys(paths, root)) {
    // Discovery paths are library-relative. Accept them as well as exported short keys.
    const relative = slash(path);
    if (!root && !/^(?:[a-z]:|\/)/i.test(relative) && relative !== key) {
      add(exact, relative, path);
      if (fold(relative) !== fold(key)) add(folded, fold(relative), path);
    }
    add(exact, key, path);
    add(folded, fold(key), path);
    add(leaves, fold(leaf(slash(path))), path);
  }

  const matched = new Map<string, Match>();
  let empty = 0, invalid = 0, unmatched = 0, ambiguous = 0;
  for (const entry of entries) {
    const url = entry.url.trim();
    if (!url) { empty++; continue; }
    const key = slash(entry.file);
    const name = fold(leaf(key));
    const path = !key.includes("/") && leaves.get(name) === null ? null
      : exact.has(key) ? exact.get(key)
      : folded.has(fold(key)) ? folded.get(fold(key)) : leaves.get(name);
    if (path === null) { ambiguous++; continue; }
    if (!path) { unmatched++; continue; }
    // Last non-empty entry wins. An invalid correction must not apply an earlier URL.
    const id = itemId(url);
    if (!id || (mode === "adopt" && !/^[1-9]\d{0,18}$/.test(id))) { invalid++; matched.delete(path); continue; }
    matched.set(path, { id, url });
  }
  return { matched, empty, invalid, unmatched, ambiguous };
}

export function fillRows(rows: readonly Row[], matched: ReadonlyMap<string, Match>): Row[] {
  function fill(row: Row, match: Match): Row {
    const choice = row.matches.some(m => m.id === match.id) ? match.id : "manual";
    return { ...row, choice, link: match.url, edited: true, error: undefined };
  }
  return rows.flatMap(row => {
    if (row.result) return [row];
    const hits = row.files.map(f => matched.get(f.path));
    if (!hits.some(Boolean)) return [row];
    const first = hits[0];
    if (first && hits.every(m => m?.id === first.id)) return [fill(row, first)];
    return row.files.map((file, i) => {
      const single = { path: file.path, files: [file], matches: file.matches, choice: "" };
      return hits[i] ? fill(single, hits[i]) : single;
    });
  });
}
