import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

interface ExportStarted {
  request_id: string;
  rel_path: string;
  file_name: string;
}

export function onExportStarted(handler: (event: ExportStarted) => void) {
  return listen<ExportStarted>("archive-export-started", ({ payload }) => handler(payload));
}

export function exportAssetArchive(relPath: string, requestId: string) {
  return invoke<string | null>("export_asset_archive", { relPath, requestId });
}

export function revealExportedArchive(requestId: string) {
  return invoke<void>("reveal_exported_archive", { requestId });
}
