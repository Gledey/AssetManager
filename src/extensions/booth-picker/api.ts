import { invoke } from "@tauri-apps/api/core";
import { emit } from "@tauri-apps/api/event";
import type { Clues } from "./boothMatch";

export const collectClues = (sources: string[], existing?: string) =>
  invoke<Clues>("booth_clues", { sources, existing });

export async function batchClues(paths: string[], signal: AbortSignal, root?: string) {
  signal.throwIfAborted();
  const requestId = crypto.randomUUID();
  const cancel = () => { void emit("cancel-batch-clues", requestId).catch(() => {}); };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const rows = await invoke<[Clues, string][]>("batch_clues", { paths, requestId, root });
    signal.throwIfAborted();
    return rows;
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

export interface FileHints { path: string; members: string[]; notes: string[] }
export interface Inventory { files: FileHints[]; partial: boolean }

export async function inspectAssetFiles(root: string, relPath: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const requestId = crypto.randomUUID();
  const cancel = () => { void emit("cancel-asset-files", requestId).catch(() => {}); };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const result = await invoke<Inventory>("inspect_asset_files", { root, relPath, requestId });
    signal.throwIfAborted();
    return result;
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}
