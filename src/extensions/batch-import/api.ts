import { invoke } from "@tauri-apps/api/core";
import type { BatchMappingEntry } from "./mapping";

export const exportBatchMapping = (items: string[]) => invoke<string | null>("export_batch_mapping", { items });
export const importBatchMapping = () => invoke<BatchMappingEntry[] | null>("import_batch_mapping");
