import type { Clues } from "../booth-picker/boothMatch";

// A version-only filename often sits inside the product folder. Never use a
// directory above the selected root, or the store name for an already named file.
export function addParentClue(clues: Clues, path: string, root?: string): Clues {
  if (!root) return clues;
  const prefix = root.replace(/[\\/]+$/, "") + "/";
  const normalized = path.replaceAll("\\", "/");
  if (!normalized.toLowerCase().startsWith(prefix.replaceAll("\\", "/").toLowerCase())) return clues;
  const parts = normalized.slice(prefix.length).split("/");
  const name = parts.pop()!;
  const parent = parts.pop();
  if (!parent || !/^(?:v(?:er(?:sion)?)?\.?[ _-]*)?\d+(?:\.\d+){0,3}[a-z]?(?:\.(?:zip|7z|rar|unitypackage))?$/i.test(name)) return clues;
  return { ...clues, names: [...clues.names, parent] };
}
