import { invoke } from "@tauri-apps/api/core";
import type { Product } from "../booth-catalog/boothCatalog";

export const searchNamesOnline = (url: string, names: string[]) =>
  invoke<Record<string, { state: string; items: Product[] }>>("search_catalog_names", { url, names });
