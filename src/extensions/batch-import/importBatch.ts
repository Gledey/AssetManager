import type { CoreHost } from "../../core/host.ts";
import type { MergeResult } from "../../core/api.ts";
import { findDuplicateInCategory } from "../../core/itemId.ts";
import { commitMerge, prepareMerge, type MergePlan } from "../../core/merge.ts";
import type { groupVersions } from "./versionGroups.ts";

type Group = ReturnType<typeof groupVersions>[number];
type Prepared = { group: Group; url: string; target: string; plan?: MergePlan };
type Saved = { url: string; rel_path: string };
export type BatchProgress = {
  status: (message: string, processed: number) => void;
  preview: (key: string, target: string) => void;
  success: (key: string, path: string, merge?: MergeResult) => void;
  failure: (key: string, message: string) => void;
  stopped: () => boolean;
  writing?: () => void;
};

// Keep new assets across retries until the final refresh. Progress is keyed by source category and ID.
export async function importBatch(host: CoreHost, groups: Group[], category: string | undefined,
  created: Saved[], progress: BatchProgress, mode: "import" | "adopt" = "import") {
  const prepared: Prepared[] = [];
  const moving = mode === "adopt";
  const reserved = new Set<string>();
  const assets = [...(host.scan?.assets ?? []), ...created];
  let failed = 0;
  function fail(id: string, error: unknown) {
    failed++;
    progress.failure(id, error instanceof Error ? error.message : String(error));
  }

  // No group may write before the single, batch-wide decision.
  for (const [index, group] of groups.entries()) {
    if (progress.stopped()) break;
    const { id, paths, source } = group;
    progress.status("正在预检 #" + id, index);
    try {
      const url = "https://booth.pm/ja/items/" + id;
      const item = await host.api.preview(url, !moving);
      if (item.item_id !== id) throw Error("返回的商品编号不一致");
      const target = moving ? host.suggestCategory(item) ?? group.sourceCategory
        : category ?? host.suggestCategory(item) ?? host.activeCategory;
      progress.preview(group.key, target);
      const same = findDuplicateInCategory(assets, id, target);
      const destination = JSON.stringify([target.toLowerCase(), id]);
      if (reserved.has(destination)) throw Error("同批次另一分类的同商品已指向该目标分类，请分批处理或跳过");
      if (!same && group.collision) throw Error("新建资源的来源重名，请展开拆分并跳过其中一项。");
      const plan = same ? await prepareMerge(host, same.rel_path, id, paths, source.path, false, moving) : undefined;
      reserved.add(destination);
      prepared.push({ group, url, target, plan });
    } catch (error) { fail(group.key, error); }
  }
  if (progress.stopped()) return "已停止预检，未写入任何文件。";
  const plans = prepared.flatMap(row => row.plan ? [row.plan] : []);
  const decisions = await host.resolveMergeConflicts(plans);
  if (!decisions) return "已取消，本批次未写入任何文件。";

  let added = 0, merged = 0, overwritten = 0, renamed = 0, skipped = 0;
  for (const [index, { group, target, plan, url }] of prepared.entries()) {
    if (progress.stopped()) break;
    const { id, paths, source } = group;
    progress.status((plan ? "正在合并 #" : "正在新建 #") + id, groups.length + index);
    try {
      progress.writing?.();
      if (plan) {
        const result = await commitMerge(host, plan, decisions);
        merged++;
        overwritten += result.overwritten.length;
        renamed += result.renamed.length;
        skipped += result.skipped.length;
        progress.success(group.key, result.rel_path, result);
      } else {
        const result = moving ? await host.api.adoptBoothGroup(host.root, id, paths, target, source.path)
          : await host.api.booth(id, paths, target, source.path, { delete_sources: false });
        created.push({ rel_path: result.rel_path, url });
        added++;
        progress.success(group.key, result.rel_path);
      }
    } catch (error) { fail(group.key, error); }
  }
  return (progress.stopped() ? "已停止。 " : "") + "新建 " + added + " 组 · 合并 " + merged +
    " 组（覆盖 " + overwritten + "、重命名 " + renamed + "、跳过 " + skipped + " 项） · 失败 " + failed + " 组";
}
