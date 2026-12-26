import { distinctive, normalize, type Candidate, type Clues } from "./boothMatch.ts";

export interface FileMatch {
  path: string;
  version: string;
  matches: Candidate[];
}

export function baseName(path: string) {
  const file = path.split(/[\\/]/).at(-1)!.normalize("NFKC");
  const stem = file.replace(/\.(?:zip|7z|rar|unitypackage|fbx|vrm|blend|png|jpg|jpeg|psd|pdf|txt|md)$/i, "")
    .replace(/(?:[ _.-]+(?:v(?:er(?:sion)?)?\.?\d+(?:\.\d+)*|[248]k|textures?|materials?|patch|update|extras?|manual|readme|psd|fbx|base|main|docs?|差分|本体|贴图|补丁|说明书|テクスチャ|説明書))+$/iu, "");
  const key = normalize(stem);
  return distinctive(key) && key.length >= 4 && !/^(?:download|package|common|unitypackage|accessories|original|default|folder|boothdownload|version|readme|update|衣装セット)$/.test(key) ? key : "";
}

export function fileClues(path: string, clues: Clues, root?: string) {
  const key = baseName(path);
  const normalized = path.replaceAll("\\", "/");
  const prefix = root?.replaceAll("\\", "/").replace(/\/+$/, "") + "/";
  const leaf = normalized.split("/").at(-1)!;
  clues={...clues,primary:leaf};
  if (root && normalized.toLowerCase().startsWith(prefix.toLowerCase()) && normalized.slice(prefix.length).includes("/") &&
      /^(textures?|materials?|patch|update|extras?|manual|readme|psd|fbx|base|main|docs?|差分|本体|贴图|补丁|说明书|テクスチャ|説明書)([ _.-]+(?:v?\d+|[248]k))*\.[a-z0-9]+$/iu.test(leaf)) {
    const folder = normalized.split("/").at(-2)!;
    if (baseName(folder)) return { ...clues, names: [...clues.names, folder] };
  }
  return key ? { ...clues, names: [...clues.names, key] } : clues;
}

export function productSets(files: FileMatch[]) {
  const grouped = new Map<string, FileMatch[]>();
  for (const file of files) {
    const top = file.matches[0];
    const stem = baseName(file.path);
    const parent = file.path.replace(/[^\\/]+$/, "").toLowerCase();
    // A conflict involving IDs or an explicit association must stay reviewable.
    const conflict = !top?.confident && file.matches.some(m => m.score >= 82);
    const sharedTitle = top?.titleContained && !conflict && (file.matches[1]?.score ?? 0) < 70 &&
      normalize(top.title).length >= 5 && stem.includes(normalize(top.title));
    const key = top?.confident ? "id:" + top.id
      : sharedTitle ? JSON.stringify(["review",parent,top.id])
      : stem && !conflict ? JSON.stringify([parent, stem, top?.id]) : "path:" + file.path;
    const list = grouped.get(key) ?? [];
    list.push(file);
    grouped.set(key, list);
  }
  return [...grouped.values()];
}
