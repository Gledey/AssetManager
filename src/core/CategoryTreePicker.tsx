import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { Check, ChevronDown, ChevronRight, Folder, Plus, X } from "lucide-react";
import { join, leaf, parent } from "./api";

interface Props {
  paths: string[];
  value: string;
  original?: string;
  change: (path: string) => void;
  loading?: boolean;
  disabled?: boolean;
}

const rootLabel = "根目录（无分类）";
export const categoryLabel = (path: string) => path ? path.replaceAll("/", " / ") : rootLabel;
function branch(path: string) {
  const result = [path];
  while (path) {
    path = parent(path);
    result.unshift(path);
  }
  return result;
}

export function CategoryTreePicker({ paths, value, original, change, loading, disabled }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const selected = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<CSSProperties>({});
  const [expanded, setExpanded] = useState(() => new Set(branch(value)));
  const [query, setQuery] = useState("");
  const [drafts, setDrafts] = useState<string[]>([]);
  const [adding, setAdding] = useState<string>();
  const [name, setName] = useState("");
  const [error, setError] = useState("");

  const real = new Set(paths);
  const nodes = new Set([...paths, ...branch(value), ...drafts]);
  const children = new Map<string, string[]>();
  const visible = new Set([""]);
  const keyword = query.trim().toLowerCase();
  for (const path of nodes) {
    if (!path) continue;
    const base = parent(path);
    if (!children.has(base)) children.set(base, []);
    children.get(base)!.push(path);
    if (keyword && path.toLowerCase().includes(keyword)) branch(path).forEach(p => visible.add(p));
  }

  function close() {
    setOpen(false);
    setDrafts([]);
    setQuery("");
    setAdding(undefined);
  }

  useLayoutEffect(() => {
    if (!open) return;
    const hostEl = host.current!;
    const locate = () => {
      const bounds = hostEl.getBoundingClientRect();
      const below = window.innerHeight - bounds.bottom;
      const above = below < 300 && bounds.top > below;
      const width = Math.min(window.innerWidth - 24, Math.max(290, bounds.width));
      setPosition({
        width, left: Math.max(12, Math.min(bounds.left, window.innerWidth - width - 12)),
        maxHeight: Math.min(348, (above ? bounds.top : below) - 18),
        ...(above ? { bottom: window.innerHeight - bounds.top + 5 } : { top: bounds.bottom + 5 }),
      });
    };
    const outside = (event: PointerEvent) => {
      if (!hostEl.contains(event.target as Node)) close();
    };
    locate();
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("resize", locate);
    window.addEventListener("scroll", locate, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("resize", locate);
      window.removeEventListener("scroll", locate, true);
    };
  }, [open, value, loading]);

  useEffect(() => {
    if (!open) return;
    setExpanded(prev => new Set([...prev, ...branch(value)]));
    const frame = requestAnimationFrame(() => selected.current?.scrollIntoView({ block: "nearest" }));
    return () => cancelAnimationFrame(frame);
  }, [open, value]);

  function add(base: string) {
    const part = name.trim();
    if (!part || part.length > 255 || /[<>:"/\\|?*]|[. ]$/.test(part) ||
        /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part)) {
      setError("请使用有效的 Windows 文件夹名称");
      return;
    }
    const path = join(base, part);
    if ([...nodes].some(p => p.toLowerCase() === path.toLowerCase())) {
      setError("该分类已存在，请直接选择");
      return;
    }
    setAdding(undefined);
    setDrafts(prev => [...prev, ...branch(path).filter(p => !real.has(p) && !prev.includes(p))]);
    change(path);
  }

  function row(path: string): React.ReactNode {
    if (keyword && !visible.has(path)) return null;
    const items = children.get(path) ?? [];
    const show = !!keyword || expanded.has(path);
    const pending = !real.has(path);
    const active = path === value;
    const tone = active ? " chosen" : path === original ? " previous" : "";
    return <div key={path}>
      <div ref={active ? selected : undefined} className={"picker-row" + tone + (pending ? " pending" : "")}>
        <button type="button" className={items.length ? "icon" : "icon invisible"} aria-expanded={show}
          title={show ? "折叠" : "展开"} onClick={() => {
            const next = new Set(expanded);
            if (show) next.delete(path); else next.add(path);
            setExpanded(next);
          }}>{show ? <ChevronDown /> : <ChevronRight />}</button>
        <button type="button" className="picker-label min-w-0 grow" title={categoryLabel(path)} onDoubleClick={close} onClick={() => {
          setAdding(undefined);
          change(path);
        }}>
          <Folder /><span className="truncate">{leaf(path) || rootLabel}</span>
          {pending && <span className="pending-mark">新建</span>}
        </button>
        <button type="button" className="icon" title={"在" + categoryLabel(path) + "下新建分类"} onClick={() => {
          setQuery(""); setAdding(path); setName(""); setError("");
          setExpanded(new Set([...expanded, ...branch(path)]));
        }}><Plus /></button>
      </div>
      {adding === path && <div className="picker-new">
        <div className="flex items-center gap-1">
          <input autoFocus aria-label="子分类名称" placeholder="输入分类名，回车添加" value={name}
            onChange={e => { setName(e.target.value); setError(""); }}
            onKeyDown={e => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); add(path); }
            }} />
          <button type="button" className="icon shrink-0" title="添加待建分类" onClick={() => add(path)}><Check /></button>
          <button type="button" className="icon shrink-0" title="取消添加" onClick={() => setAdding(undefined)}><X /></button>
        </div>
        {error && <small role="alert">{error}</small>}
      </div>}
      {show && items.length > 0 && <div className="tree-children">{items.map(child => row(child))}</div>}
    </div>;
  }

  return <div className="picker" ref={host} onBlur={e => {
    if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) close();
  }}>
    <button type="button" aria-label={"所属分类 " + categoryLabel(value)} aria-expanded={open}
      className={"picker-trigger" + (!real.has(value) ? " pending" : "")}
      title={categoryLabel(value)} disabled={disabled} onClick={() => open ? close() : setOpen(true)}>
      <Folder /><span>{categoryLabel(value)}</span>{!real.has(value) && <span className="pending-mark">新建</span>}
      <ChevronDown className="ml-auto" />
    </button>
    {open && <div className="picker-panel" style={position}>
      {loading && <small>正在读取 Booth 商品…</small>}
      <input type="search" value={query} placeholder="查找分类" aria-label="查找分类"
        onChange={e => { setQuery(e.target.value); setAdding(undefined); }}
        onKeyDown={e => { if (e.key === "Enter") e.preventDefault(); }} />
      <div className="picker-list">{row("")}</div>
    </div>}
  </div>;
}
