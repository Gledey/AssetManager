import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";

export interface Tree {
  categories?: Record<string, Tree>;
  assets?: string[];
}
export interface Fields {
  name: string;
  author: string;
  version: string;
  published_at: string;
  is_adult: boolean;
  tags: string[];
  url: string;
  alias: string;
  description: string;
}
export interface ImportedMeta extends Fields {
  created_at: string;
  has_local_cover: boolean;
}
export interface Asset extends Fields {
  rel_path: string;
  created_at: string;
  cover_path: string | null;
  item_count: number;
}
export interface Detail extends Asset {
  items: { name: string; rel_path: string; is_dir: boolean }[];
}
export interface Scan {
  cli_path?: string;
  library_root: string;
  tree: Tree;
  assets: Asset[];
  untracked_dirs: { rel_path: string; is_dir: boolean; has_direct_files: boolean; folder_id?: string | null }[];
  missing_toml_dirs: string[];
  ignored_count: number;
}
export interface CreateResult { rel_path: string; source_delete_failures: string[] }
export type ConflictAction = "overwrite" | "skip" | "rename";
export interface MergeConflict {
  source: string;
  name: string;
  existing_name: string;
  incoming_is_dir: boolean;
  existing_is_dir: boolean;
  suggested_name: string;
  existing_stamp: string | null;
}
export interface MergeRequest {
  in_library?: boolean;
  source_stamps?: string[];
  root: string;
  asset_rel_path: string;
  item_id: string;
  sources: string[];
  conflicts: MergeConflict[];
  resolutions: Record<string, ConflictAction>;
  version_source?: string;
  delete_sources: boolean;
}
export interface MergeResult extends CreateResult {
  added: string[];
  overwritten: string[];
  renamed: [string, string][];
  skipped: string[];
}
export type Patch = Partial<Fields> & { cover_path?: string; clear_cover?: boolean };
export interface Create extends Omit<Fields, "alias" | "description"> {
  alias?: string;
  description?: string;
  category_rel_path: string;
  booth_item_id?: string;
  version_source?: string;
  clear_cover?: boolean;
  existing_rel_path?: string;
  existing_is_dir?: boolean;
  delete_sources?: boolean;
  sources: string[];
  cover_path?: string;
}

export interface BoothPreview {
  item_id: string;
  tags: string[];
  name: string;
  author: string;
  url: string;
  published_at: string;
  is_adult: boolean;
  booth_category: string;
  has_cover: boolean;
}

export const api = {
  purchases: <T>(request: { action: string; page?: number; items?: {id:string;title:string;shop:string}[]; missing?: number }) =>
    invoke<T>("booth_library", { request }),
  readScriptFile: (path: string) => invoke<string>("read_script_file", { path }),
  metaInfo: (paths: string[]) => invoke<(ImportedMeta | null)[]>("read_meta_info", { paths }),
  version: (sources: string[], existing?: string) => invoke<string>("detect_version", { sources, existing }),
  preview: (url: string, fresh = false) => invoke<BoothPreview>("fetch_booth_preview", { url, fresh }),
  adoptBoothGroup: (root: string, itemId: string, relPaths: string[], categoryRelPath: string, versionSource?: string) =>
    invoke<Asset>("adopt_booth_group", { root, itemId, relPaths, categoryRelPath, versionSource }),
  checkMergeConflicts: (assetRelPath: string, sources: string[], root: string, itemId: string, inLibrary?: boolean) =>
    invoke<MergeConflict[] | { conflicts: MergeConflict[]; source_stamps: string[] }>(
      "check_merge_conflicts", { assetRelPath, sources, root, itemId, inLibrary }),
  mergeIntoAsset: (request: MergeRequest) => invoke<MergeResult>("merge_into_asset", { request }),
  booth: (item_id: string, sources: string[], category: string, version_source?: string, extra?: {
    existing_rel_path?: string; existing_is_dir?: boolean; delete_sources?: boolean
  }) => invoke<CreateResult>("import_booth", { request: { item_id, sources, category, version_source, ...extra } }),
  root: () => invoke<string | null>("get_library_root"),
  setRoot: (path: string) => invoke<void>("set_library_root", { path }),
  scan: (regroup = false) => invoke<Scan>("scan_library",{regroup}),
  detail: (relPath: string) => invoke<Detail>("get_asset_detail", { relPath }),
  confirm: (relPath: string) => invoke<void>("confirm_as_category", { relPath }),
  ignoreMany: (relPaths: string[]) => invoke<void>("ignore_dirs", { relPaths }),
  clearIgnored: () => invoke<void>("clear_ignored"),
  unregisteredItems: (relPath: string) => invoke<{ name: string; rel_path: string; is_dir: boolean }[]>("get_unregistered_items", { relPath }),
  createCategory: (parentRelPath: string, name: string) => invoke<string>("create_category", { parentRelPath, name }),
  rename: (relPath: string, newName: string) => invoke<string>("rename_category", { relPath, newName }),
  deleteCategory: (relPath: string) => invoke<void>("delete_category", { relPath }),
  create: (input: Create) => invoke<CreateResult>("create_asset", { input }),
  update: (relPath: string, patch: Patch, boothItemId?: string) => invoke<void>("update_asset", { relPath, patch, boothItemId }),
  syncBooth: (relPath: string) => invoke<"updated" | "unchanged">("sync_booth_asset", { relPath }),
  move: (relPath: string, targetCategoryRelPath: string) => invoke<string>("move_asset", { relPath, targetCategoryRelPath }),
  delete: (relPath: string) => invoke<void>("delete_asset", { relPath }),
  explore: (relPath: string) => invoke<void>("open_in_explorer", { relPath }),
  open: (relPath: string) => invoke<void>("open_path", { relPath }),
  url: (url: string) => invoke<void>("open_url", { url }),
};
export const chooseCover = () => open({ title: "选择封面", filters: [
  { name: "图片", extensions: ["jpg", "jpeg", "png", "webp", "gif", "bmp"] },
] });
export const leaf = (path: string) => path.split(/[\\/]/).at(-1) ?? "";
export const parent = (path: string) => path.split("/").slice(0, -1).join("/");
export const join = (path: string, name: string) => path ? path + "/" + name : name;
export function categories(tree: Tree, path = ""): string[] {
  return [path, ...Object.entries(tree.categories ?? {}).flatMap(([name, child]) =>
    categories(child, join(path, name)))];
}
export type Run = (action: () => Promise<void>) => void;
