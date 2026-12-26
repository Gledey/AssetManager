import { itemId } from "./useBoothPreview";
import {FeedbackSettings} from "./Feedback";
import { CatalogSettings } from "./CatalogSettings";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { monitorCatalog } from "./catalogStore";
import { open } from "@tauri-apps/plugin-dialog";
import { ArrowDown, ArrowUp, FolderOpen, FolderInput, Layers, Monitor, Moon, Plus, RefreshCw, Search, Settings, Sun, X } from "lucide-react";
import { api, categories, parent, type Asset, type Detail, type Scan } from "./api";
import { SidebarTree, type CategoryAction } from "./SidebarTree";
import { BoothSyncModal } from "./BoothSyncModal";
import { AssetGrid, type AdultFilter, type SortKey } from "./AssetGrid";
import { AssetDetail, EmptyDetail } from "./AssetDetail";
import { CreateAssetModal } from "./CreateAssetModal";
import { TaskCenter } from "./TaskCenter";
import { UntrackedDrawer } from "./UntrackedDrawer";
import { Modal } from "./shared";
import { categoryLabel } from "./CategoryTreePicker";
import type { CategoryHover } from "./useCardDrag";
import { mergeSources, useFileDrop } from "./useFileDrop";

type Popup = {kind:"tasks"} | { kind: "sync"; total: number; items: Asset[] } | { kind: "settings" } | { kind: "asset"; existing?: string; sources: string[] } |
  { kind: "move"; asset: Asset; target: string } | { kind: "discover" } |
  { kind: "category"; action: CategoryAction; path: string };

const labels = { create: "新建分类", delete: "删除空分类" };
const discoveries = (s: Scan) => new Set(s.untracked_dirs.map(d => d.folder_id || "path:" + d.rel_path)).size + s.missing_toml_dirs.length;

function Brand() {
  return <div className="brand"><span><Layers /></span>AssetManager</div>;
}

const modes = [
  { value: "system", label: "跟随系统", Icon: Monitor },
  { value: "light", label: "浅色", Icon: Sun },
  { value: "dark", label: "暗色", Icon: Moon },
] as const;
const palettes = [
  { value: "forest", label: "森绿", color: "#288669" },
  { value: "teal", label: "青蓝绿", color: "#107e87" },
  { value: "ocean", label: "静蓝", color: "#397bc2" },
  { value: "iris", label: "暮紫", color: "#8061bc" },
  { value: "amber", label: "暖琥珀", color: "#bb782c" },
] as const;
type Theme = typeof modes[number]["value"];
type Palette = typeof palettes[number]["value"];

function ThemeButton({ mode, change }: { mode: Theme; change: (next: Theme) => void }) {
  const index = modes.findIndex(item => item.value === mode);
  const { label, Icon } = modes[index];
  const next = modes[(index + 1) % modes.length];
  const title = "当前" + label + "，点击切换到" + next.label;
  return <button className="icon shrink-0" title={title} aria-label={title}
    onClick={() => change(next.value)}><Icon /></button>;
}

export default function App() {
  useEffect(monitorCatalog, []);
  const [theme, setTheme] = useState<Theme>(() => {
    const stored = localStorage.getItem("theme");
    return stored === "light" || stored === "dark" ? stored : "system";
  });
  const [palette, setPalette] = useState<Palette>(() =>
    palettes.find(item => item.value === document.documentElement.dataset.palette)?.value ?? "forest");

  useLayoutEffect(() => {
    localStorage.setItem("theme", theme);
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      document.documentElement.dataset.theme = theme === "system" ? (media.matches ? "dark" : "light") : theme;
    };
    apply();
    if (theme !== "system") return;
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [theme]);

  useLayoutEffect(() => {
    document.documentElement.dataset.palette = palette;
    localStorage.setItem("palette", palette);
  }, [palette]);

  const [scan, setScan] = useState<Scan>();
  const [path, setPath] = useState("");
  const [detail, setDetail] = useState<Detail>();
  const [search, setSearch] = useState("");
  const [adult, setAdult] = useState<AdultFilter>("all");
  const [preferAlias, setPreferAlias] = useState(() => localStorage.getItem("preferAlias") !== "false");
  const [cleanTitle, setCleanTitle] = useState(() => localStorage.getItem("cleanTitle") !== "false");
  const [deleteSourceDefault, setDeleteSourceDefault] = useState(() => localStorage.getItem("deleteSourceDefault") === "true");
  const [warning, setWarning] = useState("");
  const [treeLines, setTreeLines] = useState(() => localStorage.getItem("treeLines") !== "false");
  const [include, setInclude] = useState(true);
  const [sort, setSort] = useState<SortKey>("created_at");
  const [descending, setDescending] = useState(true);
  const [popup, setPopup] = useState<Popup>();
  const [dropCategory, setDropCategory] = useState<CategoryHover>();
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const [error, setError] = useState("");
  const errorBox = useRef<HTMLDialogElement>(null);

  function showError(message: string) {
    setError(message);
    errorBox.current?.showModal();
  }
  const destination = !scan || busy ? null : !popup ? "main" :
    popup.kind === "asset" && !popup.existing ? "create" : null;
  const dropCount = useFileDrop(destination, paths => {
    if (locked.current || errorBox.current?.open) return;
    setPopup(current => {
      if (!current) return { kind: "asset", sources: mergeSources([], paths) };
      if (current.kind !== "asset" || current.existing) return current;
      return { ...current, sources: mergeSources(current.sources, paths) };
    });
  }, showError);

  function run(action: () => Promise<void>) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    action().catch(e => {
      showError(String(e));
    }).finally(() => {
      locked.current = false;
      setBusy(false);
    });
  }
  const close = () => setPopup(undefined);
  function select(next: string) {
    setPath(next);
    setDetail(undefined);
  }
  async function refresh(category = path, selection?: string, regroup = false) {
    const result = await api.scan(regroup);
    setScan(result);
    setRevision(r => r + 1);
    select(categories(result.tree).includes(category) ? category : "");
    if (selection && result.assets.some(a => a.rel_path === selection)) {
      setDetail(await api.detail(selection));
    }
    if (!discoveries(result) && popup?.kind === "discover") close();
  }
  useEffect(() => {
    run(async () => { if (await api.root()) await refresh(""); });
  }, []);
  function choose() {
    run(async () => {
      const folder = await open({ directory: true, title: "选择本地资源库" });
      if (!folder) return;
      await api.setRoot(folder);
      close();
      setScan(undefined);
      select("");
      setSearch("");
      await refresh("");
    });
  }
  const create = () => setPopup({ kind: "asset", sources: [] });
  const paths = scan ? categories(scan.tree) : [];
  const count = scan ? discoveries(scan) : 0;
  const loose = scan?.untracked_dirs.filter(d => !d.is_dir).length ?? 0;
  const missing=scan?.missing_toml_dirs.length ?? 0;
  const summary=[count>loose+missing && (count-loose-missing)+" 组",loose && loose+" 散文件",missing && missing+" 缺元数据"].filter(Boolean).join(" + ");
  return <>
    <div className="workspace" data-tree-lines={treeLines} inert={busy} aria-busy={busy}>
      {!scan ? <div className="welcome">
        <div className="flex justify-between"><Brand /><ThemeButton mode={theme} change={setTheme} /></div>
        <div className="welcome-body">
          <div className="folder-art" aria-hidden="true"><i /><i /><i /><Layers /></div>
          <h1>{busy ? "正在读取资源库…" : "选择本地资源库"}</h1>
          <p>选择一个文件夹作为资源库。已有文件夹会保留在原处，<br />含 _meta.toml 的目录将自动识别为资源。</p>
          <button className="primary" onClick={choose} disabled={busy}><FolderOpen />选择文件夹</button>
        </div>
      </div> : <>
        <header className="toolbar">
          <Brand />
          <label className="search">
            <Search /><input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="搜索名称、备注名、作者、版本、标签、简介…" />
          </label>
          <select aria-label="R-18 筛选" value={adult} onChange={e => {
            const next = e.target.value as AdultFilter;
            setAdult(next);
            if (detail && next !== "all" && detail.is_adult !== (next === "only")) setDetail(undefined);
          }}>
            <option value="all">全部</option><option value="hide">隐藏 R-18</option><option value="only">仅看 R-18</option>
          </select>
          <div className="flex gap-1 items-center">
            <select value={sort} aria-label="排序字段" onChange={e => setSort(e.target.value as SortKey)}>
              <option value="created_at">入库时间</option><option value="published_at">发布时间</option><option value="name">名称</option>
            </select>
            <button className="icon" title={descending ? "降序，点击切换为升序" : "升序，点击切换为降序"}
              onClick={() => setDescending(!descending)}>{descending ? <ArrowDown /> : <ArrowUp />}</button>
          </div>
          <button className="outline-btn" onClick={() => run(() => refresh(path, detail?.rel_path))}><RefreshCw className={busy ? "animate-spin" : ""} />刷新</button>
          <button className="outline-btn" disabled={busy} onClick={()=>setPopup({kind:"tasks"})}>任务中心</button>
          {count > 0 && <button className="badge" onClick={() => setPopup({kind: "discover"})}>新发现 ({summary})</button>}
          <button className="primary" onClick={create}><Plus />新建资源</button>
          <ThemeButton mode={theme} change={setTheme} />
          <button className="icon shrink-0" title="设置" aria-label="设置" onClick={() => setPopup({kind: "settings"})}>
            <Settings />
          </button>
        </header>
        <div className="panes">
          <SidebarTree keysByPath={new Map(scan.assets.map(a => [a.rel_path,itemId(a.url) || "path:" + a.rel_path]))} run={run} dropCategory={dropCategory} key={scan.library_root} tree={scan.tree} active={path} select={select}
            action={(action, path) => setPopup({kind: "category", action, path})}
            rename={(rel, name) => run(async () => {
              const next = await api.rename(rel, name);
              const renamed = (p: string) => p === rel || p.startsWith(rel + "/") ? next + p.slice(rel.length) : p;
              await refresh(renamed(path), detail && renamed(detail.rel_path));
            })} />
          <AssetGrid sync={(total, items) => setPopup({kind: "sync", total, items})}
            preferAlias={preferAlias} cleanTitle={cleanTitle} libraryRoot={scan.library_root} onHoverCategory={setDropCategory}
            requestMove={(asset, target) => setPopup({kind: "move", asset, target})}
            assets={scan.assets} path={path} select={select} selected={detail?.rel_path}
            view={rel => run(async () => setDetail(await api.detail(rel)))} include={include} toggle={setInclude}
            search={search} adult={adult} sort={sort} descending={descending} create={create} run={run} revision={revision} />
          {detail ? <AssetDetail related={scan.assets.filter(a => itemId(detail.url) && itemId(a.url) === itemId(detail.url))}
            productRoot={scan.product_roots[detail.rel_path]} switchTo={rel => run(async () => setDetail(await api.detail(rel)))} key={detail.rel_path} asset={detail} paths={paths} run={run}
            close={() => setDetail(undefined)} refresh={refresh} revision={revision} /> : <EmptyDetail />}
        </div>
        {destination === "main" && dropCount !== null && <div className="window-drop" role="status">
          <span><FolderInput />松开以新建资源{dropCount > 0 && <b>导入 {dropCount} 项</b>}</span>
        </div>}
        {popup?.kind === "sync" && <BoothSyncModal total={popup.total} items={popup.items} close={close}
          refresh={async () => {
            const result = await api.scan();
            setScan(result);
            setRevision(r => r + 1);
            if (detail) setDetail(result.assets.some(a => a.rel_path === detail.rel_path)
              ? await api.detail(detail.rel_path) : undefined);
          }} />}
        {popup?.kind === "move" && <Modal title="移动资源分类" close={close} busy={busy}>
          <p className="break-all">确认将「{popup.asset.name}」移动到分类「{categoryLabel(popup.target)}」？</p>
          <footer>
            <button className="outline-btn" disabled={busy} onClick={close}>取消</button>
            <button className="primary" disabled={busy} onClick={() => run(async () => {
              const rel = popup.asset.rel_path;
              const next = await api.move(rel, popup.target);
              close();
              const showing = detail?.rel_path === rel;
              await refresh(showing ? parent(next) : path, showing ? next : detail?.rel_path);
            })}>确认移动</button>
          </footer>
        </Modal>}
        {popup?.kind === "settings" && <Modal title="设置" close={close} busy={busy}>
          <section>
            <h3>当前资源库</h3>
            <div className="settings-row">
              <p className="break-all">{scan.library_root}</p>
              <button className="outline-btn" disabled={busy} onClick={choose}><FolderOpen />切换库</button>
            </div>
            <details className="my-3">
              <summary>重新识别旧版下载库</summary>
              <p>将旧索引中未明确指定的编号目录和单包目录从分类改列为待纳管商品。已纳管记录和素材文件保持原样。</p>
              <button className="outline-btn" disabled={busy} onClick={() => run(async () => {
                await refresh("", undefined, true);
                setPopup({kind:"discover"});
              })}>确认重新识别并查看新发现</button>
            </details>
            <div className="settings-row">
              <span>已忽略的未注册项 · {scan.ignored_count}</span>
              <button className="outline-btn" disabled={busy || !scan.ignored_count} onClick={() => run(async () => {
                await api.clearIgnored();
                const result = await api.scan();
                setScan(result);
                setRevision(r => r + 1);
                close();
              })}>清除忽略列表</button>
            </div>
          </section>
          <CatalogSettings />
          <FeedbackSettings root={scan.library_root}/>
          <section className="part">
            <h3>主题模式</h3>
            <div className="theme-modes" role="group" aria-label="主题模式">
              {modes.map(({ value, label, Icon }) =>
                <button key={value} aria-pressed={theme === value} onClick={() => setTheme(value)}>
                  <Icon />{label}
                </button>)}
            </div>
            <h3 className="mt-5">配色方案</h3>
            <div className="palette-options" role="group" aria-label="配色方案">
              {palettes.map(({ value, label, color }) =>
                <button key={value} aria-pressed={palette === value} onClick={() => setPalette(value)}>
                  <span aria-hidden="true" style={{ backgroundColor: color }} />{label}
                </button>)}
            </div>
          </section>
          <section className="part">
            <h3>界面显示</h3>
            <label className="settings-row cursor-pointer">导入后默认删除源资源（移入回收站）
              <input className="settings-switch" type="checkbox" role="switch" checked={deleteSourceDefault} onChange={e => {
                setDeleteSourceDefault(e.target.checked);
                localStorage.setItem("deleteSourceDefault", String(e.target.checked));
              }} />
            </label>
            <label className="settings-row cursor-pointer">卡片优先显示备注名
              <input className="settings-switch" type="checkbox" role="switch" checked={preferAlias} onChange={e => {
                setPreferAlias(e.target.checked);
                localStorage.setItem("preferAlias", String(e.target.checked));
              }} />
            </label>
            <label className="settings-row cursor-pointer">卡片标题净化
              <input className="settings-switch" type="checkbox" role="switch" checked={cleanTitle} onChange={e => {
                setCleanTitle(e.target.checked);
                localStorage.setItem("cleanTitle", String(e.target.checked));
              }} />
            </label>
            <label className="settings-row cursor-pointer">树状指示线
              <input className="settings-switch" type="checkbox" role="switch" checked={treeLines} onChange={e => {
                setTreeLines(e.target.checked);
                localStorage.setItem("treeLines", String(e.target.checked));
              }} />
            </label>
          </section>
        </Modal>}
        {warning && <Modal title="纳管结果" close={() => setWarning("")}>
          <p className="break-all whitespace-pre-wrap max-h-64 overflow-auto">{warning}</p>
          <footer><button className="primary" onClick={() => setWarning("")}>知道了</button></footer>
        </Modal>}
        {popup?.kind === "asset" && <CreateAssetModal deleteSourceDefault={deleteSourceDefault}
          assets={scan.assets} libraryRoot={scan.library_root}
          existingIsDir={popup.existing ? scan.untracked_dirs.find(d => d.rel_path === popup.existing)?.is_dir ?? true : undefined}
          existing={popup.existing} paths={paths}
          sources={popup.sources} dragging={destination === "create" && dropCount !== null}
          changeSources={update => setPopup(current => current?.kind === "asset"
            ? { ...current, sources: update(current.sources) } : current)}
          initial={path} close={close} done={async (category, rel, notice) => {
            // Publication has completed. A subsequent refresh error must not submit the asset twice.
            close(); if (notice) setWarning(notice); setSearch(""); setAdult("all");
            run(() => refresh(category, rel));
          }} />}
        {popup?.kind === "tasks" && <TaskCenter root={scan.library_root} run={run} busy={busy} close={close} refresh={()=>refresh()} /> }
        {popup?.kind === "discover" && <UntrackedDrawer key={revision} report={setWarning} scan={scan} run={run} close={close}
          create={existing => setPopup({kind: "asset", existing, sources: []})} refresh={refresh} busy={busy} />}
        {popup?.kind === "category" && <Modal title={labels[popup.action]} close={close}>
          <form onSubmit={e => {
            e.preventDefault();
            const name = String(new FormData(e.currentTarget).get("name") ?? "");
            run(async () => {
              const rel = popup.path;
              let next = path;
              if (popup.action === "create") next = await api.createCategory(rel, name);
              if (popup.action === "delete") {
                await api.deleteCategory(rel);
                if (path === rel) next = parent(rel);
              }
              close();
              await refresh(next);
            });
          }}>
            {popup.action === "delete" ? <p className="break-all">确认删除空分类「{popup.path}」？</p> :
              <label className="field">分类名称<input autoFocus required name="name" /></label>}
            <footer>
              <button type="button" className="outline-btn" onClick={close}>取消</button>
              <button className={popup.action === "delete" ? "destructive" : "primary"}>{labels[popup.action]}</button>
            </footer>
          </form>
        </Modal>}
      </>}
    </div>
    <dialog ref={errorBox} aria-label="操作失败">
      <header className="flex items-center justify-between mb-4"><h2>操作未完成</h2>
        <button className="icon" title="关闭" onClick={() => errorBox.current?.close()}><X /></button>
      </header>
      <p className="whitespace-pre-wrap break-all">{error}</p>
      <footer><button className="primary" onClick={() => errorBox.current?.close()}>知道了</button></footer>
    </dialog>
  </>;
}
