import { registry, renderSlots } from "./registry";
import { matches, type Effect } from "./extension";
import { CoreHostProvider, files, useCoreHost, type CoreHost, type CreateOptions } from "./host";
import { UntrackedDrawer } from "./UntrackedDrawer";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, FolderOpen, FolderInput, Layers, Monitor, Moon, Plus, RefreshCw, Search, Settings, Sun } from "lucide-react";
import { api, categories, parent, type Asset, type Detail, type Scan } from "./api";
import { SidebarTree, type CategoryAction } from "./SidebarTree";
import { BoothSyncModal } from "./BoothSyncModal";
import { AssetGrid, type AdultFilter, type SortKey } from "./AssetGrid";
import { AssetDetail, EmptyDetail } from "./AssetDetail";
import { CreateAssetModal } from "./CreateAssetModal";
import { Modal, SegmentedControl, ToggleRow, SettingsSection } from "../ui";
import { categoryLabel } from "./CategoryTreePicker";
import type { CategoryHover } from "./useCardDrag";
import { mergeSources, useFileDrop } from "./useFileDrop";

type Popup = { kind: "extension"; id: string; payload?: unknown } | { kind: "sync"; total: number; items: Asset[] } | { kind: "settings" } | ({ kind: "asset"; sources: string[] } & CreateOptions) |
  { kind: "move"; asset: Asset; target: string } | { kind: "discover" } |
  { kind: "category"; action: CategoryAction; path: string };

const labels = { create: "新建分类", delete: "删除空分类" };
const discoveries = (s: Scan) => s.untracked_dirs.length + s.missing_toml_dirs.length;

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

function BackgroundEffect({ effect }: { effect: Effect }) {
  const host = useCoreHost();
  const current = useRef(host);
  useLayoutEffect(() => { current.current = host; });
  useEffect(() => effect.start(() => current.current), [effect]);
  return null;
}

export default function App() {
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
  const [query, setSearch] = useState("");
  const [adult, setAdult] = useState<AdultFilter>("all");
  const [preferAlias, setPreferAlias] = useState(() => localStorage.getItem("preferAlias") !== "false");
  const [cleanTitle, setCleanTitle] = useState(() => localStorage.getItem("cleanTitle") !== "false");
  const [deleteSourceDefault, setDeleteSourceDefault] = useState(() => localStorage.getItem("deleteSourceDefault") === "true");
  const [notice, setNotice] = useState<{ message: string; title: string }>();
  const [toast, setToast] = useState<{ message: string }>();
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(undefined), 2000);
    return () => window.clearTimeout(timer);
  }, [toast]);
  const [treeLines, setTreeLines] = useState(() => localStorage.getItem("treeLines") !== "false");
  const [include, setInclude] = useState(true);
  const [sort, setSort] = useState<SortKey>("created_at");
  const [descending, setDescending] = useState(true);
  const [popup, setPopup] = useState<Popup>();
  const [dropCategory, setDropCategory] = useState<CategoryHover>();
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const notify: CoreHost["notify"] = (message, { title, kind = "toast" } = {}) => {
    if (kind === "toast") setToast({ message });
    else setNotice({ message, title: title ?? (kind === "error" ? "操作未完成" : "操作结果") });
  };
  const showError = (message: string) => notify(message, { kind: "error" });

  function run(action: () => Promise<void>) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    Promise.resolve().then(action).catch(e => {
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
      const [folder] = await files.pickFiles({ directory: true, title: "选择本地资源库" });
      if (!folder) return;
      await api.setRoot(folder);
      close();
      setScan(undefined);
      select("");
      setSearch("");
      await refresh("");
    });
  }
  const host: CoreHost = {
    ...files, scan, root: scan?.library_root ?? "", activeCategory: path, selectedAsset: detail,
    busy, revision, deleteSourceDefault, run, refresh, notify,
    selectCategory: select,
    selectAsset: rel => run(async () => setDetail(await api.detail(rel))),
    openModal(id, payload) {
      if (!registry.modals.some(item => item.id === id && matches(item, { host, payload }))) {
        showError("当前无法打开此窗口");
        return;
      }
      setPopup({ kind: "extension", id, payload });
    },
    closeModal: close,
    openCreate: ({ sources = [], existing, forceSingle, category } = {}) =>
      setPopup({ kind: "asset", sources, existing, forceSingle, category }),
    openDiscover: () => setPopup({ kind: "discover" }),
    async finishImport(category, selection, message) {
      // Close before scanning: a refresh failure must never repeat a completed import.
      close();
      if (message) notify(message, { kind: "modal", title: "导入结果" });
      setSearch("");
      setAdult("all");
      run(() => refresh(category, selection));
    },
  };
  const create = () => host.openCreate();
  const destination = !scan || busy || notice ? null : !popup ? "main" :
    popup.kind === "asset" && !popup.existing ? "create" : null;
  const drop = useFileDrop(host, destination, () => locked.current, incoming => {
    setPopup(current => current?.kind === "asset" && !current.existing
      ? { ...current, sources: mergeSources(current.sources, incoming) } : current);
  });
  const paths = scan ? categories(scan.tree) : [];
  const count = scan ? discoveries(scan) : 0;
  const summary = scan && registry.summaries.find(item => matches(item, { host }))?.format(scan) || String(count);
  const dialog = popup?.kind === "extension" ? { host, id: popup.id, payload: popup.payload } : undefined;
  const ExtensionModal = dialog && registry.modals.find(item => item.id === dialog.id && matches(item, dialog))?.Component;
  useEffect(() => {
    if (popup?.kind === "extension" && !ExtensionModal) close();
  }, [popup, ExtensionModal]);
  return <CoreHostProvider value={host}>
    {registry.effects.filter(effect => matches(effect, { host })).map(effect =>
      <BackgroundEffect key={effect.id} effect={effect} />)}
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
            <Search /><input type="search" value={query} onChange={e => setSearch(e.target.value)} placeholder="搜索名称、备注名、作者、版本、标签、简介…" />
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
          <button className="outline-btn toolbar-action" aria-label="刷新" title="刷新" onClick={() => run(() => refresh(path, detail?.rel_path))}>
            <RefreshCw className={busy ? "animate-spin" : ""}/><span>刷新</span>
          </button>
          {renderSlots(registry.toolbarActions, { host })}
          {count > 0 && <button className="badge" aria-label={"新发现 (" + summary + ")"} title={"新发现 (" + summary + ")"} onClick={host.openDiscover}>
            <span className="truncate">新发现 ({summary})</span>
          </button>}
          <button className="primary" onClick={create}><Plus />新建资源</button>
          <ThemeButton mode={theme} change={setTheme} />
          <button className="icon shrink-0" title="设置" aria-label="设置" onClick={() => setPopup({kind: "settings"})}>
            <Settings />
          </button>
        </header>
        <div className="panes">
          <SidebarTree run={run} dropCategory={dropCategory} key={scan.library_root} tree={scan.tree} active={path} select={select}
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
            view={host.selectAsset} include={include} toggle={setInclude}
            query={query} adult={adult} sort={sort} descending={descending} create={create} run={run} revision={revision} />
          {detail ? <AssetDetail key={detail.rel_path} asset={detail} paths={paths} run={run}
            close={() => setDetail(undefined)} refresh={refresh} revision={revision} /> : <EmptyDetail />}
        </div>
        {destination === "main" && drop && <div className="window-drop" role="status">
          <span><FolderInput />{drop.hint ?? "松开以新建资源"}{drop.count > 0 && <b>导入 {drop.count} 项</b>}</span>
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
          {renderSlots(registry.settingsSections, { host })}
          <SettingsSection title="主题模式">
            <SegmentedControl label="主题模式" options={modes.map(({ value, label, Icon }) => ({
              value, label: <><Icon />{label}</>,
            }))} value={theme} onChange={setTheme} />
            <h3 className="mt-5">配色方案</h3>
            <div className="palette-options" role="group" aria-label="配色方案">
              {palettes.map(({ value, label, color }) =>
                <button key={value} aria-pressed={palette === value} onClick={() => setPalette(value)}>
                  <span aria-hidden="true" style={{ backgroundColor: color }} />{label}
                </button>)}
            </div>
          </SettingsSection>
          <SettingsSection title="界面显示">
            <ToggleRow checked={deleteSourceDefault} onChange={value => {
              setDeleteSourceDefault(value); localStorage.setItem("deleteSourceDefault", String(value));
            }}>导入后默认删除源资源（移入回收站）</ToggleRow>
            <ToggleRow checked={preferAlias} onChange={value => {
              setPreferAlias(value); localStorage.setItem("preferAlias", String(value));
            }}>卡片优先显示备注名</ToggleRow>
            <ToggleRow checked={cleanTitle} onChange={value => {
              setCleanTitle(value); localStorage.setItem("cleanTitle", String(value));
            }}>卡片标题净化</ToggleRow>
            <ToggleRow checked={treeLines} onChange={value => {
              setTreeLines(value); localStorage.setItem("treeLines", String(value));
            }}>树状指示线</ToggleRow>
          </SettingsSection>
        </Modal>}
        {popup?.kind === "asset" && <CreateAssetModal forceSingle={!!popup.forceSingle} category={popup.category}
          existingIsDir={popup.existing ? scan.untracked_dirs.find(d => d.rel_path === popup.existing)?.is_dir ?? true : undefined}
          existing={popup.existing} paths={paths}
          sources={popup.sources} dropHint={destination === "create" && drop ? drop.hint ?? "" : undefined}
          changeSources={update => setPopup(current => current?.kind === "asset"
            ? { ...current, sources: update(current.sources) } : current)}
          initial={path} />}
        {dialog && ExtensionModal && <ExtensionModal key={dialog.id} {...dialog} />}
        {popup?.kind === "discover" && <UntrackedDrawer key={revision} report={message => notify(message, { kind: "modal", title: "纳管结果" })} scan={scan} run={run} close={close}
          create={existing => host.openCreate({ existing })} refresh={refresh} busy={busy} />}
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
    {toast && <div className="copy-toast" role="status">{toast.message}</div>}
    {notice && <Modal title={notice.title} close={() => setNotice(undefined)}>
      <p className="break-all whitespace-pre-wrap max-h-64 overflow-auto">{notice.message}</p>
      <footer><button className="primary" onClick={() => setNotice(undefined)}>知道了</button></footer>
    </Modal>}
  </CoreHostProvider>;
}
