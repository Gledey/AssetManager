import { useMemo, useRef, useState, type ReactNode } from "react";
import { ActionBar, ProgressPanel, StatusBanner } from "../../ui";
import { leaf } from "../../core/api";
import { exportBatchMapping, importBatchMapping } from "./api";
import { applyBatchMapping, mappingKeys, type Match, type Row } from "./mapping";

interface Options<T extends Row> {
  mode: "import" | "adopt";
  paths: string[];
  root?: string;
  rows: T[];
  unresolved: T[];
  automatic: boolean;
  busy: boolean;
  confirming?: boolean;
  dialog: (open: boolean) => void;
  apply: (matched: Map<string, Match>) => { filled: number; conflicts?: number };
  clear: () => void;
  clearable: boolean;
  summary: ReactNode;
  tools?: ReactNode;
  status?: ReactNode;
  render: (row: T, editor: (id: string, update: (change: Partial<Row>) => void, locked?: boolean) => ReactNode,
    key: string) => ReactNode;
}

export function BatchTable<T extends Row>(props: Options<T>) {
  const { paths, root, rows, unresolved, automatic, busy, confirming, mode } = props;
  const keys = useMemo(() => mappingKeys(paths, root), [paths, root]);
  const [review, setReview] = useState(false);
  const [page, setPage] = useState(0);
  const [editing, setEditing] = useState("");
  const [notice, setNotice] = useState<{ message: string; error?: boolean }>();
  const locked = useRef(false);
  const pending = new Set(unresolved);
  // Keep the focused input mounted while typing the remaining digits of a valid ID.
  const visible = !review ? rows : editing ? rows.filter(r => r.path === editing || pending.has(r)) : unresolved;
  const last = Math.max(0, Math.ceil(visible.length / 40) - 1);
  const current = Math.min(page, last);
  async function mapping(save: boolean) {
    if (locked.current) return;
    locked.current = true;
    props.dialog(true);
    try {
      if (save) {
        const items = paths.map(path => keys.get(path)!);
        const file = await exportBatchMapping(items);
        if (!file) return;
        setNotice({ message: "已导出空链接映射表至 " + file + (items.some(k => k.includes("/")) ? " · 同名项已附带路径区分" : "") });
      } else {
        const entries = await importBatchMapping();
        if (!entries) return;
        const { matched, empty, invalid, unmatched, ambiguous } = applyBatchMapping(paths, entries, root, mode);
        const { filled, conflicts } = props.apply(matched);
        setReview(false);
        setPage(0);
        setNotice({ message: "已填入 " + filled + " 项链接 · 空链接跳过 " + empty + " 项 · 未匹配 " + unmatched +
          " 项 · 无效链接 " + invalid + " 项 · 同名歧义 " + ambiguous + " 项" +
          (conflicts ? " · 目录编号冲突 " + conflicts + " 项，已保留原选择" : "") });
      }
    } catch (error) {
      setNotice({ message: String(error), error: true });
    } finally {
      locked.current = false;
      props.dialog(false);
    }
  }
  function editor(row: T, id: string, update: (changes: Partial<Row>) => void, lockedId = false) {
    return <>
      {automatic && !lockedId && <select aria-label={leaf(row.path)} value={row.choice}
        onChange={e => update({ choice: e.target.value, edited: true, error: undefined })}>
        <option value="">{row.matches.length ? "跳过 · 候选 " + row.matches[0].title : "跳过 · 未找到匹配"}</option>
        {row.matches.map(p => <option key={p.id} value={p.id}>
          {p.confident && "推荐 · "}{p.title === "BOOTH #" + p.id ? p.title : [p.title, p.shop, "#" + p.id].filter(Boolean).join(" · ")} · {p.reason}
        </option>)}
        <option value="manual">手填 BOOTH 链接</option>
      </select>}
      {row.choice === "manual" && <input onFocus={() => setEditing(row.path)} onBlur={() => setEditing("")}
        aria-label={"BOOTH 商品链接 · " + keys.get(row.path)} placeholder="https://booth.pm/ja/items/…" value={row.link ?? ""}
        onChange={e => update({ link: e.target.value, edited: true, error: undefined })}/>}
      {!automatic && id && <small>BOOTH #{id}</small>}
      {row.choice === "manual" && row.link?.trim() && !id && <small>链接无效或编号不符，本项将跳过</small>}
    </>;
  }
  return <>
    {!confirming && <>
      <ActionBar>
        <button type="button" className="outline-btn" disabled={busy || !rows.length} onClick={() => mapping(true)}>导出映射表 (.toml)</button>
        <button type="button" className="outline-btn" disabled={busy || !rows.length} onClick={() => mapping(false)}>导入映射表 (.toml)</button>
      </ActionBar>
      <ActionBar>
        <strong>{props.summary} · 待核对 {unresolved.length} 组</strong>
        <button type="button" className="text-link" disabled={busy} onClick={() => { setReview(!review); setPage(0); }}>
          {review ? "显示全部" : automatic ? "只看待核对" : "只看未填或异常"}</button>
        {props.tools}
        <button type="button" disabled={busy || !props.clearable} className="text-link"
          onClick={() => { setNotice(undefined); props.clear(); }}>{automatic ? "清空选择" : "清空链接"}</button>
      </ActionBar>
      {notice && !busy && <StatusBanner error={notice.error}>{notice.message}</StatusBanner>}
      {props.status}
    </>}
    {last > 0 && <ActionBar>
      <button type="button" disabled={!current} onClick={() => setPage(current - 1)}>上一页</button>
      <span>{current + 1} / {last + 1}</span>
      <button type="button" disabled={current === last} onClick={() => setPage(current + 1)}>下一页</button>
    </ActionBar>}
    <fieldset key={String(review) + current} disabled={busy}
      className={"min-w-0 space-y-3 overflow-auto " + (mode === "adopt" ? "max-h-[40vh]" : "max-h-[48vh]")}>
      {visible.slice(current * 40, current * 40 + 40).map(row =>
        <div className="field batch-row" key={row.path}>
          {props.render(row, (id, update, locked) => editor(row, id, update, locked), keys.get(row.path)!)}
        </div>)}
    </fieldset>
  </>;
}

export function BatchProgress({ label, value, total, stop, children }: {
  label: string; value?: number; total?: number; children?: ReactNode;
  stop?: { text: string; action: () => void; disabled?: boolean };
}) {
  return <ProgressPanel label={label} value={value} total={total}>
    {children}
    {stop && <ActionBar><button className="outline-btn" disabled={stop.disabled} onClick={stop.action}>{stop.text}</button></ActionBar>}
  </ProgressPanel>;
}
