import { useRef, useState } from "react";
import { Check, Link2, File, FileArchive, FileImage, FileText, Folder, FolderOpen, ImagePlus, PanelRight, Pencil, RefreshCw, Trash2, X } from "lucide-react";
import { api, chooseCover, parent, type Detail, type Fields, type Patch, type Run } from "./api";
import { CategoryTreePicker, categoryLabel } from "./CategoryTreePicker";
import { Modal, useClipboard } from "../ui";
import { Cover, FieldInputs } from "./shared";

import { useCoreHost } from "./host";
import { registry, renderSlots } from "./registry";
import { openAssetItem } from "./extension";
import { itemId } from "./itemId";

interface Props {
  asset: Detail;
  paths: string[];
  run: Run;
  close: () => void;
  refresh: (category?: string, selection?: string) => Promise<void>;
  revision: number;
}
const date = (s: string) => Number.isNaN(Date.parse(s)) ? s : new Date(s).toLocaleString("zh-CN");

function ItemIcon({ name, is_dir }: Detail["items"][number]) {
  if (is_dir) return <Folder />;
  const ext = name.includes(".") ? name.split(".").pop()?.toLowerCase() : "";
  if (ext === "unitypackage") {
    const face = "M11.25.5v4.15L6.7 7.28 12 10.34l5.3-3.06-4.55-2.63V.5l9.2 5.31v.98L12 12.53 2.05 6.79v-.98Z";
    return <svg viewBox="0 0 24 24" fill="currentColor" aria-label="Unity" role="img">
      <path d={face} />
      <path d={face} transform="rotate(120 12 12)" />
      <path d={face} transform="rotate(240 12 12)" />
    </svg>;
  }
  if (/^(png|jpe?g|webp|gif|bmp|psd|tga|tiff?|svg)$/.test(ext ?? "")) return <FileImage />;
  if (/^(zip|7z|rar|tar|gz|bz2|xz)$/.test(ext ?? "")) return <FileArchive />;
  if (/^(txt|md|pdf|docx?|rtf|csv|json|toml|ya?ml|ini|log)$/.test(ext ?? "")) return <FileText />;
  return <File />;
}

export function EmptyDetail() {
  return <aside className="detail empty"><PanelRight /><p>选择资源查看详情</p></aside>;
}

export function AssetDetail(props: Props) {
  const { asset, close, revision } = props;
  const [editing, setEditing] = useState(false);
  const ctx = { host: useCoreHost(), editing, asset };
  const sections = (placement: "top" | "bottom") =>
    renderSlots(registry.detailSections.filter(item => item.placement === placement), ctx);
  return <aside className="detail">
    <header className="flex justify-between items-center mb-3">
      <h2>{editing ? "编辑信息" : "资源详情"}</h2>
      <button className="icon" title="关闭详情" onClick={close}><X /></button>
    </header>
    {sections("top")}
    <Cover asset={asset} revision={revision} />
    {editing
      ? <EditInfo {...props} cancel={() => setEditing(false)} />
      : <ReadInfo {...props} edit={() => setEditing(true)} />}
    {sections("bottom")}
  </aside>;
}

function DetailActions({ asset, editing }: { asset: Detail; editing: boolean }) {
  const placement = editing ? "edit-toolbar" : "read";
  return renderSlots(registry.detailActions.filter(item => item.placement === placement),
    { host: useCoreHost(), editing, asset });
}

function ReadInfo({ asset, run, edit }: Props & { edit: () => void }) {
  const rel = asset.rel_path;
  const host = useCoreHost();
  const fileSections = renderSlots(registry.detailSections.filter(s=>s.placement==="files"),
    {host,asset,editing:false});
  const { copy, feedback } = useClipboard();
  const copyTitle = feedback?.ok ? "已复制链接" : "复制链接";
  return <>
    <div className="reading">
      <div className="flex items-center gap-2 flex-wrap">
        <h2>{asset.name}</h2>
        {asset.is_adult && <span className="adult-badge">R-18</span>}
        {asset.version && <span className="tag">{asset.version}</span>}
      </div>
      {asset.alias.trim() && <p className="font-medium"><span className="tag mr-2">备注名</span>{asset.alias.trim()}</p>}
      {asset.author && <p className="muted">{asset.author}</p>}
      {asset.url.trim() ? <div className="flex items-center gap-1 min-w-0">
        <button type="button" className="icon copy-link shrink-0" aria-label={copyTitle} title={copyTitle}
          onClick={() => copy(asset.url, "已复制链接")}>
          {feedback?.ok ? <Check /> : <Link2 />}
        </button>
        <button className="text-link min-w-0" title={asset.url} onClick={() => run(() => api.url(asset.url))}>
          <span className="truncate">{asset.url}</span>
        </button>
      </div> : <small>主链接未设置</small>}
      {feedback && !feedback.ok && <small role="status">{feedback.message}</small>}
      {!!asset.tags.length && <div className="flex gap-1 flex-wrap">
        {asset.tags.map((tag, i) => <span className="tag" key={i}>{tag}</span>)}
      </div>}
      {asset.description && <p className="whitespace-pre-wrap leading-relaxed">{asset.description}</p>}
      <div className="leading-6 text-xs muted">
        {asset.published_at && <p>发布时间　{date(asset.published_at)}</p>}
        <p>入库时间　{date(asset.created_at)}</p>
      </div>
    </div>
    <section className="part">
      <h3>所属分类</h3>
      <p className="category-path">{categoryLabel(parent(rel))}</p>
    </section>
    {fileSections}
    <section className="part">
      <h3>本体内容 · {asset.items.length}</h3>
      {asset.items.map(item => <button key={item.name} title={"双击打开 " + item.name} className="item"
        onDoubleClick={() => run(() => openAssetItem(registry.itemOpened,{host,asset},item.rel_path))}>
        <ItemIcon {...item} /><span className="truncate">{item.name}</span>
      </button>)}
      <button className="outline-btn w-full mt-3" title={rel} onClick={() => run(() => api.explore(rel))}><FolderOpen />在资源管理器中打开</button>
    </section>
    <DetailActions asset={asset} editing={false} />
    <button className="subtle mt-5" onClick={edit}><Pencil />编辑信息</button>
  </>;
}

function EditInfo({ asset, paths, run, refresh, cancel }: Props & { cancel: () => void }) {
  const rel = asset.rel_path;
  const [category, setCategory] = useState(parent(rel));
  const [deleting, setDeleting] = useState(false);
  // Batch refreshes replace untouched values without losing local edits.
  const [overrides, setOverrides] = useState<Partial<Fields>>({});
  const draft: Fields = { ...asset, ...overrides };
  const [cover, setCover] = useState<Patch>({});
  const [firstImage, setFirstImage] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");
  const id = itemId(draft.url);
  const dirty = new Set<keyof Fields>();
  const patch: Patch = { ...cover };
  const keys: (keyof Fields)[] = ["name", "author", "version", "published_at", "is_adult", "url", "tags", "alias", "description"];
  for (const key of keys) {
    const changed = key === "tags"
      ? draft.tags.length !== asset.tags.length || draft.tags.some((tag, i) => tag !== asset.tags[i])
      : draft[key] !== asset[key];
    if (changed) {
      dirty.add(key);
      Object.assign(patch, { [key]: draft[key] });
    }
  }
  const [versionItem, setVersionItem] = useState("");
  const versionRequest = useRef(0);
  async function detectVersion(name: string) {
    const ticket = ++versionRequest.current;
    setVersionItem(name);
    try {
      const version = await api.version([name]);
      if (ticket !== versionRequest.current) return;
      if (version) edit({ version });
      else setMessage("未从「" + name + "」识别出版本号");
    } catch (error) {
      if (ticket === versionRequest.current) setMessage(String(error));
    }
  }
  const pendingImage = firstImage === id ? firstImage : undefined;
  const coverChanged = !!(cover.cover_path || cover.clear_cover || pendingImage);
  const move = category !== parent(rel);

  function edit(values: Partial<Fields>) {
    if (values.url !== undefined && itemId(values.url) !== firstImage) setFirstImage(undefined);
    setOverrides(previous => {
      const next = { ...previous, ...values };
      for (const key of keys) {
        if (JSON.stringify(next[key]) === JSON.stringify(asset[key])) delete next[key];
      }
      return next;
    });
    setMessage("");
  }

  async function sync() {
    if (!id || loading) return;
    setLoading(true);
    setMessage("");
    try {
      const item = await api.preview(draft.url, true);
      const { name, url, author, published_at, is_adult, tags } = item;
      edit({ name, url, author, published_at, is_adult, tags });
      if (item.has_cover) setCover({});
      setFirstImage(item.has_cover ? item.item_id : undefined);
      setMessage("已拉取最新信息，确认保存后生效。");
    } catch (e) {
      setMessage("同步失败：" + String(e));
    } finally {
      setLoading(false);
    }
  }

  function save() {
    if (loading) return;
    const update = dirty.size > 0 || coverChanged;
    if (!update && !move) return cancel();
    run(async () => {
      if (update) await api.update(rel, patch, pendingImage);
      let next = rel;
      if (move) {
        try {
          next = await api.move(rel, category);
        } catch (error) {
          if (!update) throw error;
          cancel();
          await refresh(undefined, rel);
          throw new Error("信息已保存，分类移动失败。" + String(error));
        }
      }
      cancel();
      await refresh(move ? parent(next) : undefined, next);
    });
  }

  return <>
    <form data-asset-editor="" onSubmit={e => { e.preventDefault(); save(); }}>
      <div className="flex items-center justify-between gap-2 my-3">
        <button type="button" className="outline-btn" title={id ? "重新同步 Booth 信息" : "仅支持 Booth 商品链接"}
          disabled={!id || loading} onClick={sync}>
          <RefreshCw className={loading ? "animate-spin" : ""} />{loading ? "同步中…" : "重新同步 Booth 信息"}
        </button>
        <DetailActions asset={asset} editing />
        {dirty.size + Number(move) + Number(coverChanged) > 0 && <small>未保存</small>}
      </div>
      {message && <p role="status" className="note mb-3 break-all">{message}</p>}
      <fieldset disabled={loading}>
        <div className="cover-edit mb-3" data-dirty={coverChanged}>
          <div className="flex items-center gap-3">
            <button type="button" className="text-link" onClick={() => run(async () => {
              const path = await chooseCover();
              if (path) {
                setFirstImage(undefined);
                setCover(path === asset.cover_path ? {} : { cover_path: path });
              }
            })}><ImagePlus />{asset.cover_path || pendingImage || cover.cover_path ? "更换封面" : "选择封面"}</button>
            {(asset.cover_path || cover.cover_path || pendingImage) && !cover.clear_cover &&
              <button type="button" className="subtle" onClick={() => {
                setFirstImage(undefined);
                setCover(asset.cover_path ? { clear_cover: true } : {});
              }}>清除封面</button>}
            {coverChanged && <button type="button" className="subtle" onClick={() => {
              setFirstImage(undefined);
              setCover({});
            }}>还原</button>}
          </div>
          {coverChanged && <p className="truncate mt-1 text-xs" title={cover.cover_path}>
            {pendingImage ? "待保存 · Booth 最新首图" : cover.cover_path ? "待保存 · " + cover.cover_path : "保存后清除封面"}
          </p>}
        </div>
        <FieldInputs asset={draft} edit={values => {
          if (values.version !== undefined) {
            versionRequest.current++;
            setVersionItem("");
          }
          edit(values);
        }} dirty={dirty} />
        <section className="part">
          <h3>本体内容 · 点击识别版本</h3>
          {asset.items.map(item => <button type="button" className="item source-row" key={item.rel_path}
            title={item.name} data-selected={versionItem === item.name} aria-pressed={versionItem === item.name}
            onClick={() => detectVersion(item.name)}>
            <ItemIcon {...item} /><span className="truncate">{item.name}</span>
          </button>)}
        </section>
        <section className="part" data-dirty={move}>
          <h3>所属分类</h3>
          <CategoryTreePicker paths={paths} original={parent(rel)} value={category} change={setCategory} />
        </section>
      </fieldset>
      <footer className="edit-actions">
        <button type="submit" className="primary" disabled={loading}>确认保存</button>
        <button type="button" className="outline-btn" onClick={cancel}>取消</button>
        <button type="button" className="icon delete-asset" title="删除资源（移入回收站）" disabled={loading}
          aria-label="删除资源（移入回收站）" onClick={() => setDeleting(true)}><Trash2 /></button>
      </footer>
    </form>
    {deleting && <Modal title="删除资源" close={() => setDeleting(false)}>
      <p className="break-all">确认将「{rel}」整个目录及其全部内容移入回收站？</p>
      <footer>
        <button className="outline-btn" onClick={() => setDeleting(false)}>取消</button>
        <button className="destructive" onClick={() => run(async () => { await api.delete(rel); await refresh(); })}>移入回收站</button>
      </footer>
    </Modal>}
  </>;
}
