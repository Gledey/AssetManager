import { productCards } from "./libraryPlan";
import { itemId } from "./useBoothPreview";
import { cleanCardTitle } from "./titleFormat";
import { useState } from "react";
import { ChevronRight, Copy, FolderInput, FolderOpen, Link2, PackageOpen, Plus, RefreshCw } from "lucide-react";
import { api, leaf, parent, type Asset, type Run } from "./api";
import { ContextMenu, Cover, useClipboard } from "./shared";
import { useCardDrag, type CategoryHover } from "./useCardDrag";

export type SortKey = "created_at" | "published_at" | "name";
export type AdultFilter = "all" | "hide" | "only";
interface Props {
  assets: Asset[];
  sync: (total: number, items: Asset[]) => void;
  libraryRoot: string;
  preferAlias: boolean;
  cleanTitle: boolean;
  onHoverCategory: (row?: CategoryHover) => void;
  requestMove: (asset: Asset, target: string) => void;
  path: string;
  select: (path: string) => void;
  selected?: string;
  view: (path: string) => void;
  include: boolean;
  toggle: (value: boolean) => void;
  search: string;
  adult: AdultFilter;
  sort: SortKey;
  descending: boolean;
  create: () => void;
  run: Run;
  revision: number;
}

function localPath(root: string, rel: string) {
  const base = root.replace(/\//g, "\\").replace(/\\+$/, "");
  return base + "\\" + rel.replace(/^[\\/]+/, "").replace(/[\\/]+/g, "\\");
}

export function AssetGrid(p: Props) {
  const [menu, setMenu] = useState<{ asset: Asset; x: number; y: number }>();
  const { copy, feedback } = useClipboard();
  const drag = useCardDrag(p.onHoverCategory, p.requestMove);
  function cardTitle(asset: Asset) {
    if (p.preferAlias && asset.alias.trim()) return asset.alias.trim();
    return p.cleanTitle ? cleanCardTitle(asset.name) : asset.name;
  }
  const query = p.search.trim().toLowerCase();
  const segments = p.path ? p.path.split("/") : [];
  const filtered = p.assets.filter(a =>
    (p.adult === "all" || a.is_adult === (p.adult === "only")) &&
    (parent(a.rel_path) === p.path || (p.include && (!p.path || a.rel_path.startsWith(p.path + "/")))) &&
    (!query || [a.name, a.alias, leaf(a.rel_path), a.description, a.url, a.author, a.version, ...a.tags]
      .some(s => s.toLowerCase().includes(query))));
  const counts=new Map<string,number>();
  for(const a of filtered) {
    const id=itemId(a.url);
    if(id) counts.set(id,(counts.get(id)??0)+1);
  }
  const visible = productCards(filtered,itemId,p.selected);
  visible.sort((a, b) => {
    if (p.sort === "published_at") {
      const left = Date.parse(a.published_at), right = Date.parse(b.published_at);
      if (Number.isNaN(left) || Number.isNaN(right)) return Number(Number.isNaN(left)) - Number(Number.isNaN(right));
      return p.descending ? right - left : left - right;
    }
    const diff = p.sort === "name" ? a.name.localeCompare(b.name, "zh-CN", { numeric: true })
      : (Date.parse(a[p.sort]) || 0) - (Date.parse(b[p.sort]) || 0);
    return p.descending ? -diff : diff;
  });
  const boothVisible = visible.filter(asset => itemId(asset.url));
  return <main className="flex flex-col min-w-0 min-h-0">
    <div ref={drag.ghost} className="card-ghost" hidden aria-hidden="true" />
    <div className="flex justify-between items-center gap-3 px-6 py-5">
      <nav className="flex items-center gap-1 overflow-x-auto">
        <button onClick={() => p.select("")}>全部资源</button>
        {segments.map((s, i) => <div key={i} className="flex items-center gap-1">
          <ChevronRight /><button onClick={() => p.select(segments.slice(0, i + 1).join("/"))}>{s}</button>
        </div>)}
        <small className="ml-1">{visible.length}</small>
      </nav>
      <div className="flex shrink-0 items-center gap-3">
      <button className="outline-btn sync-booth" aria-label="同步 Booth" disabled={!boothVisible.length}
        title={boothVisible.length ? "同步当前视图 Booth 信息" : "当前视图无 Booth 资源"}
        onClick={() => p.sync(visible.length, boothVisible)}>
        <RefreshCw /><span>同步 Booth</span>
      </button>
      <label className="flex shrink-0 items-center gap-2 cursor-pointer text-xs muted">
        <input type="checkbox" checked={p.include} onChange={e => p.toggle(e.target.checked)} />包含子分类
      </label>
      </div>
    </div>
    <section key={p.path} className="grow min-h-0 overflow-auto px-6 pb-6">
      {visible.length ? <div className="cards">
        {visible.map(a => <article key={a.rel_path} className={p.selected === a.rel_path ? "selected" : ""}
          onContextMenu={e => {
            e.preventDefault();
            if (drag.ghost.current?.hidden) setMenu({ asset: a, x: e.clientX, y: e.clientY });
          }}>
          <button className="card-body block w-full text-left" title={a.rel_path}
            onPointerDown={e => { setMenu(undefined); drag.start(e, a); }}
            onClick={e => {
              if (e.detail !== 0 && drag.suppressClick.current) {
                e.preventDefault();
                e.stopPropagation();
                return;
              }
              p.view(a.rel_path);
            }}>
            <div className="relative">
              <Cover asset={a} revision={p.revision} />
              {(counts.get(itemId(a.url))??0)>1 && <span className="absolute right-2 bottom-2 rounded bg-black/70 text-white text-xs px-2 py-1">{counts.get(itemId(a.url))} 个目录</span>}
              {a.is_adult && <span className="adult-badge absolute left-2 bottom-2">R-18</span>}
            </div>
            <div className="p-3">
              <div className="truncate font-semibold text-sm" title={a.name}>{cardTitle(a)}</div>
              <div className="mt-2 flex items-center gap-1 overflow-hidden h-5">
                {a.tags.slice(0,3).map((t,i) => <span key={i} className="tag truncate">{t}</span>)}
                {!a.tags.length && <small>{a.item_count} 项本体</small>}
              </div>
            </div>
          </button>
          <div className="card-actions">
            <button className="icon" title="在资源管理器中打开" aria-label="在资源管理器中打开" onClick={e => {
              e.stopPropagation();
              p.run(() => api.explore(a.rel_path));
            }}><FolderOpen /></button>
            {a.url.trim() && <button className="icon" title={a.url} aria-label="打开主链接" onClick={e => {
              e.stopPropagation();
              p.run(() => api.url(a.url));
            }}><Link2 /></button>}
          </div>
        </article>)}
      </div> : <div className="empty">
        <PackageOpen /><h2>{query || p.adult !== "all" ? "没有匹配的资源" : "这里还没有资源"}</h2>
        {query || p.adult !== "all" ? <p>试试其他关键词、分类或筛选条件</p> :
          <button className="outline-btn" onClick={p.create}><Plus />新建资源</button>}
      </div>}
    </section>
    {menu && <ContextMenu x={menu.x} y={menu.y} close={() => setMenu(undefined)}>
      {menu.asset.url.trim() && <button role="menuitem" onClick={() => p.run(() => api.url(menu.asset.url))}>
        <Link2 />打开链接
      </button>}
      <button role="menuitem" onClick={() => p.run(() => api.explore(menu.asset.rel_path))}>
        <FolderOpen />在资源管理器中打开
      </button>
      {menu.asset.url.trim() && <button role="menuitem" onClick={() => copy(menu.asset.url, "已复制链接")}>
        <Copy />复制链接
      </button>}
      <button role="menuitem" onClick={() => copy(localPath(p.libraryRoot, menu.asset.rel_path), "已复制本地路径")}>
        <FolderInput />复制本地路径
      </button>
    </ContextMenu>}
    {feedback && <div className="copy-toast" role="status">{feedback.message}</div>}
  </main>;
}
