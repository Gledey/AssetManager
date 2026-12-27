import { ImagePlus, X } from "lucide-react";
import { leaf, parent, type BoothPreview } from "./api";
import type { ImportContext, ImportMethodSpec, ImportExtras } from "./extension";
import { FieldInputs, fields } from "./shared";
import { conflictMessage, findDuplicateInCategory, itemId } from "./itemId";
import { commitMerge, prepareMerge } from "./merge";

function origin(ctx: ImportContext) {
  return {
    existing_rel_path: ctx.existing, existing_is_dir: ctx.existingIsDir,
    delete_sources: !ctx.existing && ctx.deleteSources,
  };
}

export function conflictFor(extras: ImportExtras[], item: BoothPreview, category: string) {
  for (const extra of extras) {
    const problem = extra.validate?.(item, category);
    if (problem) return problem;
  }
}

export const submitBooth: ImportMethodSpec["submit"] = async (ctx, _form, extras) => {
  const item = await ctx.lookup.load();
  const category = ctx.chosen ?? (ctx.existing ? parent(ctx.existing) : ctx.host.suggestCategory(item) ?? ctx.target);
  const same = findDuplicateInCategory(ctx.host.scan?.assets ?? [], item.item_id, category);
  const conflict = conflictFor(extras, item, category);
  if (conflict) throw Error(conflict);
  if (same && ctx.existing) {
    if (!ctx.lookup.preview) return;
    throw Error(conflictMessage);
  }
  let result;
  if (same) {
    // If submit won the blur race, let the user see the target and explicitly choose merge first.
    if (!ctx.lookup.preview || !ctx.sources.length) return;
    const plan = await prepareMerge(ctx.host, same.rel_path, item.item_id, ctx.sources, ctx.versionSource, ctx.deleteSources);
    const decisions = await ctx.host.resolveMergeConflicts([plan]);
    if (!decisions) return;
    result = await commitMerge(ctx.host, plan, decisions);
  } else {
    result = await ctx.host.api.booth(item.item_id, ctx.sources, category, ctx.versionSource, origin(ctx));
  }
  for (const extra of extras) extra.confirmed?.(item);
  return result;
};

function LinkInput({ lookup, summary, changeUrl }: ImportContext) {
  return <label className="field">Booth 商品链接
    <input autoFocus value={lookup.url} onChange={e => changeUrl(e.target.value)}
      onBlur={lookup.blur} placeholder="https://booth.pm/zh-cn/items/…" />
    <small className="preview-line" aria-live="polite" title={summary}>
      {lookup.state.status === "loading" ? "正在读取 Booth 商品…" : summary || "离开输入框后自动读取商品信息"}
    </small>
  </label>;
}

function ManualInput({ host, lookup, defaults, edit, cover, setCover, attempt }: ImportContext) {
  return <>
    {lookup.state.status === "loading" && <p className="muted mb-3" role="status">正在同步 Booth 信息…</p>}
    <FieldInputs asset={defaults} edit={edit} />
    <div>
      <button className="outline-btn" type="button" onClick={() => attempt(async () => {
        const file = await host.pickCover();
        if (file) setCover(file);
      })}><ImagePlus />选择封面</button>
      {(cover || (cover === undefined && lookup.preview?.has_cover)) &&
        <button type="button" title="清除封面" className="item mt-2" onClick={() => setCover(null)}>
          <span className="truncate">封面 · {cover ? leaf(cover) : "Booth 默认首图"}</span><X />
        </button>}
    </div>
  </>;
}

export const builtins: ImportMethodSpec[] = [
  {
    id: "booth-link", label: "手填链接", order: 20, supportsAdopt: true,
    title: "Booth 导入", submitLabel: "导入", Component: LinkInput, previewErrors: true,
    ready: ctx => !!itemId(ctx.lookup.url), submit: submitBooth,
  },
  {
    id: "manual", label: "本地录入", order: 30, supportsAdopt: true,
    title: "新建资源", submitLabel: "创建资源", Component: ManualInput,
    ready: ctx => ctx.lookup.state.status !== "loading" && !ctx.detecting,
    submit(ctx, form) {
      const preview = ctx.lookup.preview;
      const input = fields(form);
      if (preview && ctx.edits.tags === undefined) input.tags = preview.tags;
      return ctx.host.api.create({
        ...input, ...origin(ctx), category_rel_path: ctx.target, sources: ctx.sources,
        version_source: ctx.versionSource, clear_cover: ctx.cover === null,
        cover_path: ctx.cover ?? undefined,
        alias: ctx.edits.alias === undefined ? undefined : input.alias,
        description: ctx.edits.description === undefined ? undefined : input.description,
        booth_item_id: ctx.cover === undefined && preview?.has_cover ? preview.item_id : undefined,
      });
    },
  },
];
