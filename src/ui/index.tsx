import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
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
