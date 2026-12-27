import { invoke } from "@tauri-apps/api/core";

interface Resolution { state: string; title?: string; shop?: string }
export const hasToken = (url: string) => invoke<boolean>("catalog_has_token", { url });
export const saveToken = (url: string, token: string) => invoke<void>("save_catalog_token", { url, token });
export const resolveIds = (url: string, ids: string[]) =>
  invoke<Record<string, Resolution>>("resolve_catalog_ids", { url, ids });
export const fetchPart = (url: string, token: string | null, validator: string | null) =>
  invoke<ArrayBuffer>("fetch_catalog_part", { url, token, validator });
