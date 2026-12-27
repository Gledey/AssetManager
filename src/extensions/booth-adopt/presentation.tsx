import { ClipboardList } from "lucide-react";
import type { Scan } from "../../core/api";
import type { HostProps } from "../../core/extension";
import { DisclosureCard, ActionBar } from "../../ui";

export function discoverySummary(scan: Scan) {
  const loose = scan.untracked_dirs.filter(d => !d.is_dir).length;
  const missing = scan.missing_toml_dirs.length;
  const groups = new Set(scan.untracked_dirs.filter(d => d.is_dir).map(d => d.folder_id || "path:" + d.rel_path)).size;
  return [groups && groups + " 组", loose && loose + " 散文件", missing && missing + " 缺标记"].filter(Boolean).join(missing && groups && loose ? "+" : " + ");
}

export function ToolbarAction({ host }: HostProps) {
  const { busy } = host;
  const open = () => host.openModal("booth-adopt:tasks");
  return <button className="outline-btn toolbar-action" title="任务中心" aria-label="任务中心" disabled={busy} onClick={open}>
    <ClipboardList/><span>任务中心</span>
  </button>;
}

export function RegroupSettings({ host }: HostProps) {
  const { busy } = host;
  const regroup = () => host.run(async () => {
    await host.refresh("", undefined, true);
    host.openDiscover();
  });
  return <DisclosureCard title="重新识别旧版下载库">
    <p>将旧索引中未明确指定的编号目录和单包目录列为待纳管商品。已纳管记录和素材文件保持原样。</p>
    <ActionBar><button className="outline-btn" disabled={busy} onClick={regroup}>确认重新识别并查看新发现</button></ActionBar>
  </DisclosureCard>;
}
