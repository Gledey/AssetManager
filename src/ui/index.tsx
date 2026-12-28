import { Fragment, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ChevronRight, CircleAlert, Inbox, Info, X } from "lucide-react";
import "./primitives.css";

export function ContextMenu({ x, y, close, children }: {
  x: number; y: number; close: () => void; children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const panel = ref.current!;
    const position = () => {
      panel.style.left = Math.max(6, Math.min(x, window.innerWidth - panel.offsetWidth - 6)) + "px";
      panel.style.top = Math.max(6, Math.min(y, window.innerHeight - panel.offsetHeight - 6)) + "px";
    };
    const outside = (e: PointerEvent) => {
      if (!panel.contains(e.target as Node)) close();
    };
    const dismiss = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    position();
    window.addEventListener("resize", position);
    window.addEventListener("blur", close);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", dismiss);
    return () => {
      window.removeEventListener("resize", position);
      window.removeEventListener("blur", close);
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", dismiss);
    };
  }, [x, y, close]);

  return <div ref={ref} className="tree-menu" role="menu" onContextMenu={e => e.preventDefault()}
    onClick={e => {
      e.stopPropagation();
      if ((e.target as Element).closest("button")) close();
    }}>
    {children}
  </div>;
}

type MenuEntry<C> = {
  id: string;
  label: string;
  group: string;
  Icon?: React.ComponentType;
  action: (ctx: C) => void;
};

export function MenuGroups<C>({ groups, context }: { groups: MenuEntry<C>[][]; context: C }) {
  return groups.map((group, i) => <Fragment key={group[0].group}>
    {i > 0 && <div className="menu-divider" role="separator" />}
    {group.map(({ id, label, Icon, action, group }) =>
      <button key={id} role="menuitem" className={group === "danger" ? "tree-delete" : undefined}
        onClick={() => action(context)}>{Icon && <Icon />}{label}</button>)}
  </Fragment>);
}

export function useClipboard() {
  const [feedback, setFeedback] = useState<{ ok: boolean; message: string }>();
  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(undefined), 1500);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  async function copy(text: string, message: string) {
    try {
      await navigator.clipboard.writeText(text);
      setFeedback({ ok: true, message });
    } catch {
      setFeedback({ ok: false, message: "复制失败，请检查剪贴板权限" });
    }
  }
  return { copy, feedback };
}

export function Modal({ title, close, children, busy, size = "default" }: { size?: "default" | "wide"; busy?: boolean; title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return <dialog data-size={size} ref={ref} onCancel={e => { e.preventDefault(); if (!busy) close(); }} aria-label={title}>
    <header className="flex items-center justify-between mb-5">
      <h2>{title}</h2><button className="icon" title="关闭" disabled={busy} onClick={close}><X /></button>
    </header>
    {children}
  </dialog>;
}


type Content = { children: ReactNode };

export function SegmentedControl<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: readonly { value: T; label: ReactNode }[]; onChange: (value: T) => void;
}) {
  if (options.length < 2) return null;
  return <div className="theme-modes" role="group" aria-label={label}>
    {options.map(option => <button key={option.value} type="button" aria-pressed={value === option.value}
      onClick={() => onChange(option.value)}>{option.label}</button>)}
  </div>;
}

export function SettingsSection({ title, children }: Content & { title: string }) {
  return <section className="part"><h3>{title}</h3>{children}</section>;
}

export function ToggleRow({ children, checked, disabled, onChange }: Content & {
  checked: boolean; disabled?: boolean; onChange: (checked: boolean) => void;
}) {
  return <label className="settings-row cursor-pointer"><span>{children}</span>
    <input type="checkbox" role="switch" className="settings-switch" checked={checked}
      disabled={disabled} onChange={e => onChange(e.target.checked)} />
  </label>;
}

export function DisclosureCard({ title, children, onOpen }: Content & { title: ReactNode; onOpen?: () => void }) {
  return <details className="disclosure" onToggle={e => { if (e.currentTarget.open) onOpen?.(); }}>
    <summary><ChevronRight aria-hidden="true"/><span>{title}</span></summary>
    <div className="disclosure-body">{children}</div>
  </details>;
}

export function StatusBanner({ children, error = false }: Content & { error?: boolean }) {
  if (!children) return null;
  const Icon = error ? CircleAlert : Info;
  return <div className="status-banner" role={error ? "alert" : "status"}>
    <Icon aria-hidden="true"/><div>{children}</div>
  </div>;
}

async function browserScript(file: File) {
  const limit = 256 * 1024;
  const tooBig = "文件过大，仅支持 256 KB 以内的文本文件";
  if (file.size > limit) throw Error(tooBig);
  const bytes = new Uint8Array(await file.slice(0, limit + 1).arrayBuffer());
  if (bytes.length > limit) throw Error(tooBig);
  if (bytes.includes(0)) throw Error("不支持二进制文件，请拖入 UTF-8 文本文件");
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { throw Error("文件编码不受支持，请使用 UTF-8 文本文件"); }
}

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function RuleScriptEditor<T>({ label, value, defaults, parse, save, help, preview,
  presets, activeId, select, saveAs, remove, readFile, notify }: {
  label: string;
  value: string;
  defaults: string;
  parse: (script: string) => T;
  save: (script: string) => void;
  presets: readonly { id: string; name: string; script: string; builtin: boolean }[];
  activeId: string;
  select: (id: string) => void;
  saveAs: (name: string, script: string) => void;
  remove: (id: string) => void;
  readFile: (path: string) => Promise<string>;
  notify: (text: string, options: { kind: "toast"; duration: number }) => void;
  help: ReactNode;
  preview: (rules: T) => ReactNode;
}) {
  const [draft, setDraft] = useState(value);
  const [failure, setFailure] = useState("");
  const [modal, setModal] = useState<"name" | "delete">();
  const [name, setName] = useState("");
  const [modalError, setModalError] = useState("");
  const editor = useRef<HTMLTextAreaElement>(null);
  const revision = useRef(0);
  const active = presets.find(p => p.id === activeId);
  const dirty = draft !== value;
  let result: ReactNode;
  let error = "";
  try { result = preview(parse(draft)); }
  catch (e) { error = message(e); }

  function change(text: string) {
    revision.current++;
    setDraft(text);
    setFailure("");
  }
  function apply() {
    try { save(draft); change(draft); }
    catch (e) { setFailure("保存失败，原规则仍生效。" + message(e)); }
  }
  function choose(id: string) {
    const next = presets.find(p => p.id === id);
    if (!next) return;
    try { select(id); change(next.script); }
    catch (e) { setFailure(message(e)); }
  }
  function openDialog(kind: "name" | "delete") {
    revision.current++;
    setModalError("");
    setName(active && !active.builtin ? active.name : "");
    setModal(kind);
  }
  const close = () => setModal(undefined);
  async function load(count: number, read: () => Promise<string>) {
    const ticket = ++revision.current;
    const toast = (text: string) => notify(text, { kind: "toast", duration: 3500 });
    if (count !== 1) return toast("一次只能拖入一个脚本文本文件");
    try {
      const text = await read();
      if (ticket !== revision.current) return;
      change(text);
      toast("已载入脚本文件");
    } catch (e) {
      if (ticket === revision.current) toast(message(e));
    }
  }
  const desktopDrop = useEffectEvent((event: Event) => {
    const { paths } = (event as CustomEvent<{ paths: string[] }>).detail;
    void load(paths.length, () => readFile(paths[0]));
  });
  useEffect(() => {
    const element = editor.current!;
    element.addEventListener("assetmanager:script-drop", desktopDrop);
    return () => {
      revision.current++;
      element.removeEventListener("assetmanager:script-drop", desktopDrop);
    };
  }, []);

  return <section className="rule-editor">
    <h4>{label}</h4>
    <p>{help}</p>
    <div className="rule-presets">
      <select aria-label="选择脚本" value={activeId} onChange={e => choose(e.target.value)}>
        {!activeId && <option value="" disabled>未命名脚本（当前生效）</option>}
        {presets.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
      {active && !active.builtin && <button type="button" className="icon" title="删除脚本"
        aria-label="删除脚本" onClick={() => openDialog("delete")}><X /></button>}
    </div>
    <textarea ref={editor} data-script-drop="true" className="rule-script" aria-label={label} aria-invalid={!!error}
      value={draft} spellCheck={false} wrap="off" rows={8} onChange={e => change(e.target.value)}
      onDragOver={e => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        e.currentTarget.dataset.dropActive = "true";
      }}
      onDragLeave={e => { delete e.currentTarget.dataset.dropActive; }}
      onDrop={e => {
        delete e.currentTarget.dataset.dropActive;
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        e.stopPropagation();
        const files = e.dataTransfer.files;
        const file = files[0];
        const directory = e.dataTransfer.items[0]?.webkitGetAsEntry?.()?.isDirectory;
        void load(files.length, async () => {
          if (directory) throw Error("请拖入普通文本文件");
          return browserScript(file);
        });
      }} />
    <p>可拖入一个 UTF-8 文本文件（最大 256 KB）替换草稿。应用或命名保存后生效。</p>
    {error ? <StatusBanner error>{error}。原规则仍生效。</StatusBanner> : result}
    {failure && <StatusBanner error>{failure}</StatusBanner>}
    <ActionBar>
      <button type="button" className="outline-btn" disabled={draft === defaults}
        title="将默认脚本载入编辑区，点击应用后保存" onClick={() => change(defaults)}>恢复默认</button>
      <span className="ml-auto" role="status">{error ? "请修正规则" : dirty ? "校验通过 · 待应用" : "已保存"}</span>
      <button type="button" className="outline-btn" disabled={!!error} onClick={() => openDialog("name")}>命名并保存</button>
      <button type="button" className="primary" disabled={!dirty || !!error} onClick={apply}>应用</button>
    </ActionBar>
    {modal === "name" && <Modal title="命名并保存脚本" close={close}>
      <form onSubmit={e => {
        e.preventDefault();
        try { saveAs(name, draft); change(draft); close(); }
        catch (e) { setModalError(message(e)); }
      }}>
        <label className="field">脚本名称
          <input autoFocus placeholder="请输入名称（1 至 40 个字符）" value={name}
            onChange={e => { setName(e.target.value); setModalError(""); }} />
        </label>
        {presets.some(p => !p.builtin && p.name === name.trim()) &&
          <p className="mt-2">保存将覆盖同名自定义脚本。</p>}
        {modalError && <StatusBanner error>{modalError}</StatusBanner>}
        <footer>
          <button type="button" className="outline-btn" onClick={close}>取消</button>
          <button type="submit" className="primary">保存</button>
        </footer>
      </form>
    </Modal>}
    {modal === "delete" && active && !active.builtin && <Modal title="删除脚本" close={close}>
      <p className="break-all">确定删除「{active.name}」并切换到默认脚本？</p>
      {modalError && <StatusBanner error>{modalError}</StatusBanner>}
      <footer>
        <button type="button" className="outline-btn" onClick={close}>取消</button>
        <button type="button" className="destructive" onClick={() => {
          try { remove(active.id); change(defaults); close(); }
          catch (e) { setModalError(message(e)); }
        }}>确认删除</button>
      </footer>
    </Modal>}
  </section>;
}

export function ProgressPanel({ label, value, total, children }: {
  label: string; value?: number; total?: number; children?: ReactNode;
}) {
  return <section className="progress-panel" role="status">
    <div><strong>{label}</strong>{!!total && value != null && <small>{value} / {total}</small>}</div>
    <progress aria-label={label} max={total || 1} value={total ? value : undefined} />
    {children}
  </section>;
}

export function EmptyState({ children }: Content) {
  return <div className="empty-state"><Inbox aria-hidden="true"/><span>{children}</span></div>;
}

export function ActionBar({ children }: Content) {
  return <div className="action-bar">{children}</div>;
}
