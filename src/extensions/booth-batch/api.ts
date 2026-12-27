import { invoke } from "@tauri-apps/api/core";

export function splitFolder(root: string, depth: number, automatic = false) {
  return invoke<string[]>("split_booth_folder", { root, depth, automatic });
}
