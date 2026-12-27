import { ClipboardList } from "lucide-react";
import { itemId } from "../../core/itemId";
import type { Scan } from "../../core/api";
import type { AssetPresentation, SettingsProps } from "../../core/slots";
import { DisclosureCard, ActionBar } from "../../ui";
import { productCards } from "./libraryPlan";

export const presentation: AssetPresentation = {
  key: asset => itemId(asset.url) || "path:" + asset.rel_path,
  cards(filtered, selected) {
    const counts = new Map<string, number>();
    for (const asset of filtered) {
      const id = itemId(asset.url);
      if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return {
      visible: productCards(filtered, itemId, selected),
      badge(asset) {
        const count = counts.get(itemId(asset.url)) ?? 0;
        return count > 1 && <span className="absolute right-2 bottom-2 rounded bg-black/70 text-white text-xs px-2 py-1">{count} 个目录</span>;
      },
    };
  },
  Locations({ scan, asset, open, select }) {
    const id = itemId(asset.url);
    const related = id ? scan.assets.filter(a => itemId(a.url) === id) : [];
    const root = scan.product_roots[asset.rel_path];
    return <>
      {root && <button className="outline-btn mb-3" onClick={() => open(root)}>打开商品总目录</button>}
      {related.length > 1 && <DisclosureCard title={"同一商品 · " + related.length + " 处记录"}>
        <small>编辑、移动和删除只作用于当前目录。</small>
        {related.map(a => <button key={a.rel_path} className="item text-left break-all" disabled={a.rel_path === asset.rel_path}
          onClick={() => select(a.rel_path)}>{a.rel_path === asset.rel_path ? "当前 · " : ""}{a.rel_path} {a.version}</button>)}
      </DisclosureCard>}
    </>;
  },
};

export function discoverySummary(scan: Scan) {
  const loose = scan.untracked_dirs.filter(d => !d.is_dir).length;
  const missing = scan.missing_toml_dirs.length;
  const groups = new Set(scan.untracked_dirs.filter(d => d.is_dir).map(d => d.folder_id || "path:" + d.rel_path)).size;
  return [groups && groups + " 组", loose && loose + " 散文件", missing && missing + " 缺标记"].filter(Boolean).join(missing && groups && loose ? "+" : " + ");
}

export function ToolbarAction({ open, busy }: { open: () => void; busy: boolean }) {
  return <button className="outline-btn toolbar-action" title="任务中心" aria-label="任务中心" disabled={busy} onClick={open}>
    <ClipboardList/><span>任务中心</span>
  </button>;
}

export function RegroupSettings({ busy, regroup }: SettingsProps) {
  return <DisclosureCard title="重新识别旧版下载库">
    <p>将旧索引中未明确指定的编号目录和单包目录列为待纳管商品。已纳管记录和素材文件保持原样。</p>
    <ActionBar><button className="outline-btn" disabled={busy} onClick={regroup}>确认重新识别并查看新发现</button></ActionBar>
  </DisclosureCard>;
}
