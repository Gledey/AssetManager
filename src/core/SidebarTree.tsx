import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Folder, FolderOpen, FolderPlus, LayoutGrid, Pencil, Plus, Search, Trash2 } from "lucide-react";
import { api, join, type Run, type Tree } from "./api";
import { ContextMenu, MenuGroups } from "../ui";
import { registry } from "./registry";
import { useCoreHost } from "./host";
import { menuGroups, type CategoryMenu, type MenuItem } from "./extension";
import type { CategoryHover } from "./useCardDrag";

export type CategoryAction = "create" | "delete";
type Menu = { path: string; empty: boolean; x: number; y: number };
interface Props {
  tree: Tree;
  run: Run;
  dropCategory?: CategoryHover;
  active: string;
  select: (path: string) => void;
  action: (kind: CategoryAction, path: string) => void;
  rename: (path: string, name: string) => void;
}

function RenameInput({ name, finish }: { name: string; finish: (next?: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const finished = useRef(false);
  useLayoutEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  function end(save: boolean) {
    if (finished.current) return;
    finished.current = true;
    const next = input.current?.value.trim();
    finish(save && next && next !== name ? next : undefined);
  }
  return <input ref={input} className="tree-rename" aria-label="重命名分类" defaultValue={name}
    onBlur={() => end(true)}
    onKeyDown={e => {
      if (e.nativeEvent.isComposing || (e.key !== "Enter" && e.key !== "Escape")) return;
      e.preventDefault();
      end(e.key === "Enter");
    }} />;
}

export function SidebarTree({ tree, active, select, action, rename, dropCategory, run }: Props) {
  const [editing, setEditing] = useState<string>();
  const [menu, setMenu] = useState<Menu>();
  const press = useRef<{ timer: number; x: number; y: number } | null>(null);

  function stopPress() {
    if (press.current) window.clearTimeout(press.current.timer);
    press.current = null;
  }

  useEffect(() => {
    window.addEventListener("blur", stopPress);
    return () => {
      stopPress();
      window.removeEventListener("blur", stopPress);
    };
  }, []);

  const [query, setSearch] = useState("");
  const keyword = query.trim().toLowerCase();
  // Filtering and drag-to-expand during a search must not change the saved branch state.
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const [searchFolded, setSearchFolded] = useState<Set<string>>(new Set());
  const collapsed = keyword ? searchFolded : folded;
  const setCollapsed = keyword ? setSearchFolded : setFolded;
  const [hideEmpty, setHideEmpty] = useState(() => localStorage.getItem("hideEmpty") === "true");
  const hovered = dropCategory?.path;
  const target = dropCategory?.valid ? hovered : undefined;
  useEffect(() => {
    if (!hovered || !collapsed.has(hovered)) return;
    const timer = window.setTimeout(() => {
      setCollapsed(previous => {
        const next = new Set(previous);
        next.delete(hovered);
        return next;
      });
    }, 500);
    return () => window.clearTimeout(timer);
  }, [hovered, collapsed, setCollapsed]);

  const counts = new Map<Tree, number>();
  const matches = new Set<Tree>();
  function count(node: Tree, name = ""): number {
    let total = node.assets?.length ?? 0;
    let hit = !keyword || name.toLowerCase().includes(keyword);
    for (const [childName, child] of Object.entries(node.categories ?? {})) {
      total += count(child, childName);
      if (matches.has(child)) hit = true;
    }
    counts.set(node, total);
    if (hit && (!hideEmpty || total > 0)) matches.add(node);
    return total;
  }
  const total = count(tree);
  const visible = (node: Tree) => matches.has(node);
  const selected = active.split("/").reduce<Tree | undefined>((node, name) => node?.categories?.[name], tree);
  const hiddenSelection = hideEmpty && !!active && !!selected && !counts.get(selected);
  useEffect(() => {
    if (hiddenSelection) select("");
  }, [hiddenSelection, select]);

  function branch(node: Tree, path = ""): React.ReactNode {
    return Object.entries(node.categories ?? {}).map(([name, sub]) => {
      if (!visible(sub)) return null;
      const rel = join(path, name);
      const closed = collapsed.has(rel);
      const children = Object.values(sub.categories ?? {}).some(visible);
      return <div key={rel}>
        <div data-drop-category={rel} data-drop-active={target === rel}
          className={"tree-row " + (active === rel ? "active" : "")}
          onContextMenu={e => {
            e.preventDefault();
            stopPress();
            const empty = !sub.assets?.length && !Object.keys(sub.categories ?? {}).length;
            setMenu({ path: rel, empty, x: e.clientX, y: e.clientY });
          }}>
          <button className={children ? "toggle" : "toggle invisible"} title={closed ? "展开" : "折叠"} onClick={() => {
            const next = new Set(collapsed);
            if (closed) next.delete(rel); else next.add(rel);
            setCollapsed(next);
          }}>{closed ? <ChevronRight /> : <ChevronDown />}</button>
          {editing === rel ? <RenameInput name={name} finish={next => {
            setEditing(undefined);
            if (next) rename(rel, next);
          }} /> : <>
            <button className="tree-name flex-1 min-w-0" title={rel} onClick={() => select(rel)}
              onPointerDown={e => {
                stopPress();
                if (e.button !== 0 || e.buttons !== 1 || !e.isPrimary) return;
                const timer = window.setTimeout(() => {
                  press.current = null;
                  setEditing(rel);
                }, 450);
                press.current = { timer, x: e.clientX, y: e.clientY };
              }}
              onPointerMove={e => {
                const start = press.current;
                if (start && (e.buttons !== 1 || Math.hypot(e.clientX - start.x, e.clientY - start.y) > 6)) stopPress();
              }}
              onPointerUp={stopPress} onPointerLeave={stopPress} onPointerCancel={stopPress}>
              {active === rel ? <FolderOpen /> : <Folder />}<span className="truncate">{name}</span>
            </button>
            <small className="tree-count">{counts.get(sub)}</small>
          </>}
        </div>
        {!closed && children && <div className="tree-children">{branch(sub, rel)}</div>}
      </div>;
    });
  }
  const host = useCoreHost();
  const context = menu && { host, path: menu.path, empty: menu.empty };
  const entries: MenuItem<CategoryMenu>[] = [
    { id: "folder", group: "open", label: menu?.path === "" ? "在资源管理器中打开库目录" : "在资源管理器中打开", Icon: FolderOpen,
      action: ({ path }) => run(() => api.explore(path)) },
    { id: "new", group: "edit", order: 10, label: "新建子分类", Icon: Plus, when: ({ path }) => !!path,
      action: ({ path }) => action("create", path) },
    { id: "rename", group: "edit", order: 20, label: "重命名", Icon: Pencil, when: ({ path }) => !!path,
      action: ({ path }) => setEditing(path) },
    { id: "delete", group: "danger", label: "删除空分类", Icon: Trash2, when: ({ path, empty }) => !!path && empty,
      action: ({ path }) => action("delete", path) },
    ...(menu?.path ? registry.categoryContextMenu : []),
  ];
  return <aside className="sidebar">
    <button data-drop-category="" data-drop-active={target === ""} className={"tree-row w-full px-3 " + (!active ? "active" : "")} onClick={() => select("")}
      onContextMenu={e => {
        e.preventDefault();
        stopPress();
        setMenu({ path: "", empty: false, x: e.clientX, y: e.clientY });
      }}>
      <LayoutGrid />{target === "" ? "移动到根目录" : "全部资源"}<small className="ml-auto">{total}</small>
    </button>
    <div className="flex justify-between items-center mt-5 mb-2 pl-3">
      <h3>分类目录</h3>
      <label className="hide-empty">
        <input type="checkbox" checked={hideEmpty} onChange={e => {
          setHideEmpty(e.target.checked);
          localStorage.setItem("hideEmpty", String(e.target.checked));
        }} />隐藏空分类
      </label>
      <button className="icon" title="新建分类" onClick={() => action("create", "")}><FolderPlus /></button>
    </div>
    <label className="category-search">
      <Search aria-hidden="true" />
      <input type="search" placeholder="查找分类" aria-label="查找分类" value={query}
        onChange={e => { setSearch(e.target.value); setSearchFolded(new Set()); }} />
    </label>
    {branch(tree)}
    {keyword && !matches.has(tree) && <small className="block px-3 py-2">没有匹配的分类</small>}
    {!keyword && !Object.keys(tree.categories ?? {}).length && <button className="text-link ml-3" onClick={() => action("create", "")}><Plus />新建分类</button>}
    {menu && context && <ContextMenu x={menu.x} y={menu.y} close={() => setMenu(undefined)}>
      <MenuGroups groups={menuGroups(entries, context)} context={context} />
    </ContextMenu>}
  </aside>;
}
