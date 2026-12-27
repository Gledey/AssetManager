import type { ConflictAction, MergeConflict, MergeRequest, MergeResult } from "./api";
import type { CoreHost } from "./host";

export type MergePlan = Omit<MergeRequest, "resolutions">;
export type Decisions = Map<string, MergeRequest["resolutions"]>;
export type ResolveConflicts = (plans: MergePlan[]) => Promise<Decisions | null>;

export function mergeDecisions(plans: MergePlan[], action: ConflictAction): Decisions {
  return new Map(plans.map(plan => [plan.asset_rel_path,
    Object.fromEntries(plan.conflicts.map(({ source }) => [source, action]))]));
}

export function chooseConflict(current: Decisions, path: string, conflict: MergeConflict, action: ConflictAction) {
  return new Map(current).set(path, { ...current.get(path), [conflict.source]: action });
}

export async function prepareMerge(host: CoreHost, asset: string, id: string, sources: string[],
  versionSource: string | undefined, deleteSources: boolean, inLibrary = false): Promise<MergePlan> {
  const check = inLibrary ? await host.api.checkMergeConflicts(asset, sources, host.root, id, true)
    : await host.api.checkMergeConflicts(asset, sources, host.root, id);
  const conflicts = Array.isArray(check) ? check : check.conflicts;
  return { root: host.root, item_id: id, asset_rel_path: asset, sources, conflicts,
    ...(inLibrary && { in_library: true, source_stamps: Array.isArray(check) ? [] : check.source_stamps }),
    version_source: versionSource, delete_sources: deleteSources };
}

export function commitMerge(host: CoreHost, plan: MergePlan, decisions: Decisions) {
  const resolutions = decisions.get(plan.asset_rel_path);
  if (!resolutions || !plan.conflicts.every(c => Object.hasOwn(resolutions, c.source))) {
    throw Error("请先处理全部同名冲突");
  }
  return host.api.mergeIntoAsset({ ...plan, resolutions });
}

export function mergeSummary(result: MergeResult) {
  return "新增 " + result.added.length + " · 覆盖 " + result.overwritten.length +
    " · 重命名 " + result.renamed.length + " · 跳过 " + result.skipped.length;
}
