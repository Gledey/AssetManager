import type { PurchaseHistory } from "../../core/purchaseHistory";
import type { Watch } from "./versionWatch";
import { compare, labels } from "./versions.ts";

export const purchaseLabels = {
  ...labels, baseline: "已建立基准", advanced: "公开版本上升", unchanged: "公开版本未变", hidden: "已忽略",
};
export type PurchaseStatus = keyof typeof purchaseLabels;
export const needsReview = (status: PurchaseStatus) => ["new","advanced","possible"].includes(status);

export function purchaseResult(watch: Watch, history: PurchaseHistory, id: string) {
  if (watch.groups.has(id)) {
    const r = watch.result(id);
    return {
      status: r.hidden ? "hidden" as const : r.status, reason: r.reason,
      base: watch.locals.get(id)?.value, latest: r.latest?.version, at: watch.cache.get(id)?.at,
    };
  }
  const r = history.get(id);
  const result = (status: PurchaseStatus, reason: string) =>
    ({ status, reason, base: r?.base, latest: r?.latest, at: r?.at });
  if (!r) return result("pending", "尚未检查公开商品页");
  if (r.failed) return result("failed", "公开商品页读取失败，已保留原基准");
  if (!r.latest) return result("unknown", "没有找到可比较的公开版本号");
  if (r.initial) return result("baseline", "首次记录公开版本，后续与该版本比较");
  const diff = compare(r.latest, r.base);
  if (diff === undefined || diff < 0) return result("unknown", "无法确认版本顺序，保留原基准");
  if (!r.clear) return diff > 0 ? result("possible", "可能仅涉及特定款式或预发布版本") : result("unknown", "版本范围不明确");
  return diff > 0 ? result("advanced", "高于上次记录的公开版本，未核对本地文件") : result("unchanged", "与记录的公开版本一致");
}
