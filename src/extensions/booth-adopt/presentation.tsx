import { useReview } from "./recheck";
import { ClipboardList } from "lucide-react";
import type { Scan } from "../../core/api";
import type { HostProps } from "../../core/extension";
import { ActionBar, SettingsSection } from "../../ui";

export function discoverySummary(scan: Scan) {
  const count = scan.untracked_dirs.length;
  const missing = scan.missing_toml_dirs.length;
  return [count && count + " 项", missing && missing + " 缺标记"].filter(Boolean).join(" + ");
}

export function ToolbarAction({ host }: HostProps) {
  const summary = host.scan && discoverySummary(host.scan);
  const { pending, error, changed } = useReview(host.scan);
  const suffix = pending ? " · 复查中" : error ? " · 提示" : changed.size ? " · " + changed.size + " 项变化" : "";
  const label = "待处理中心" + (summary ? " (" + summary + ")" : "") + suffix;
  return <button className={summary ? "badge" : "outline-btn toolbar-action"} title={label} aria-label={label}
    disabled={host.busy} onClick={host.openDiscover}>
    <ClipboardList/><span className="truncate">{label}</span>
  </button>;
}

export function RegroupSettings({ host }: HostProps) {
  const { busy } = host;
  const regroup = () => host.run(async () => {
    await host.refresh("", undefined, true);
    host.openDiscover();
  });
  return <SettingsSection title="重新识别旧版下载库">
    <p>将旧索引中未明确指定的编号目录和单包目录列为待纳管商品。已纳管记录和素材文件保持原样。</p>
    <ActionBar><button className="outline-btn" disabled={busy} onClick={regroup}>确认重新识别并查看新发现</button></ActionBar>
  </SettingsSection>;
}
