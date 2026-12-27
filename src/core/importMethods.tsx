import { ImagePlus, X } from "lucide-react";
import { leaf, parent, type BoothPreview } from "./api";
import type { ImportContext, ImportMethodSpec, ImportExtras } from "./extension";
import { FieldInputs, fields } from "./shared";
import { conflictMessage, duplicateTarget, itemId } from "./itemId";

export const recommended = (preview: BoothPreview) => preview.existing_category ?? preview.suggested_category;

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

export function boothConflict(
  assets: readonly { url: string; rel_path: string }[],
  extras: ImportExtras[],
  item: BoothPreview,
  category: string,
) {
  if (duplicateTarget(assets, item.item_id, category)) return conflictMessage;
  return conflictFor(extras, item, category);
}

export const submitBooth: ImportMethodSpec["submit"] = async (ctx, _form, extras) => {
  const item = await ctx.lookup.load();
  const category = ctx.chosen ?? (ctx.existing ? parent(ctx.existing) : recommended(item));
  const conflict = boothConflict(ctx.host.scan?.assets ?? [], extras, item, category);
  if (conflict) throw Error(conflict);
  const result = await ctx.host.api.booth(item.item_id, ctx.sources, category, ctx.versionSource, origin(ctx));
  for (const extra of extras) extra.confirmed?.(item);
  return result;
};

function LinkInput({ lookup, summary, changeUrl }: ImportContext) {
  return <label className="field">Booth 商品链接
    <input autoFocus value={lookup.url} onChange={e => changeUrl(e.target.value)}
      onBlur={lookup.blur} placeholder="https://booth.pm/zh-cn/items/…" />
    <small className="preview-line" aria-live="polite" title={summary}>
      {lookup.state.status === "loading" ? "正在读取 Booth 商品…" : summary || "离开输入框后自动匹配商品与分类"}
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
        cover_path: ctx.cover ?? undefined,
        booth_item_id: ctx.cover === undefined && preview?.has_cover ? preview.item_id : undefined,
      });
    },
  },
];
