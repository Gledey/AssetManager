import { FileArchive } from "lucide-react";
import { defineExtension, type AssetMenu } from "../../core/extension";
import { exportAssetArchive, onExportStarted, revealExportedArchive } from "./api";
import { ExportOverlay } from "./ExportOverlay";
import { beginExport, finishExport, isExporting, markStarted } from "./state";

async function exportArchive({ asset, host }: AssetMenu) {
  const relPath = asset.rel_path;
  if (isExporting(relPath)) {
    host.notify("该资源正在导出中", { kind: "toast" });
    return;
  }
  const requestId = crypto.randomUUID();
  if (!beginExport(requestId, relPath, asset.name)) return;
  let unlisten: (() => void) | undefined;
  try {
    unlisten = await onExportStarted(event => {
      if (event.request_id === requestId && event.rel_path === relPath) {
        markStarted(requestId, event.file_name);
      }
    });
    const saved = await exportAssetArchive(relPath, requestId);
    if (saved) {
      host.notify(`已导出压缩包：${saved}`, {
        kind: "toast",
        duration: 5000,
        action: {
          label: "打开导出目录",
          onClick: () => {
            revealExportedArchive(requestId).catch(error => {
              host.notify(String(error), { kind: "error", title: "打开导出目录失败" });
            });
          },
        },
      });
    }
  } catch (error) {
    host.notify(String(error), { kind: "error", title: "导出压缩包失败" });
  } finally {
    finishExport(requestId);
    unlisten?.();
  }
}

export default defineExtension({
  id: "archive-export",
  assetContextMenu: [{
    id: "archive-export:save", group: "extension", order: 10,
    label: "导出压缩包", Icon: FileArchive, action: exportArchive,
  }],
  overlays: [{ id: "archive-export:progress", Component: ExportOverlay }],
});
