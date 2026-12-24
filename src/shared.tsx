import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { Box, X } from "lucide-react";
import type { Asset, Fields } from "./api";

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

export function Modal({ title, close, children, busy }: { busy?: boolean; title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return <dialog ref={ref} onCancel={e => { e.preventDefault(); if (!busy) close(); }} aria-label={title}>
    <header className="flex items-center justify-between mb-5">
      <h2>{title}</h2><button className="icon" title="关闭" disabled={busy} onClick={close}><X /></button>
    </header>
    {children}
  </dialog>;
}

export function Cover({ asset, revision }: { asset: Asset; revision: number }) {
  const [broken, setBroken] = useState("");
  const url = asset.cover_path ? convertFileSrc(asset.cover_path) + "?v=" + revision : "";
  return <div className="cover">
    {url && url !== broken ? <img draggable={false} src={url} alt={asset.name} loading="lazy" onError={() => setBroken(url)} />
      : <Box strokeWidth={1.35} />}
  </div>;
}

type Editable = Exclude<keyof Fields, "is_adult" | "tags" | "description">;

export function FieldInputs({ asset, edit, dirty }: {
  asset: Partial<Fields>;
  edit: (patch: Partial<Fields>) => void;
  dirty?: Set<keyof Fields>;
}) {
  // Keep delimiters as typed; a fresh Booth array replaces the displayed tag text.
  const [typed, setTyped] = useState<{ tags: string[]; text: string }>();
  function input(key: Editable) {
    return {
      name: key, value: asset[key] ?? "",
      onChange: (e: React.ChangeEvent<HTMLInputElement>) => edit({ [key]: e.target.value }),
    };
  }
  return <div className="fields">
    <label data-dirty={dirty?.has("name")}>名称<input {...input("name")} required placeholder="资源名称" /></label>
    <div className="grid grid-cols-2 gap-3">
      <label data-dirty={dirty?.has("author")}>作者<input {...input("author")} placeholder="作者或店铺名" /></label>
      <label data-dirty={dirty?.has("version")}>版本<input {...input("version")} placeholder="例如 1.02" /></label>
    </div>
    <label data-dirty={dirty?.has("published_at")}>发布时间<input {...input("published_at")} placeholder="例如 2026-01-02T12:00:00+09:00" /></label>
    <label data-dirty={dirty?.has("is_adult")} className="adult-field">
      <input type="checkbox" name="is_adult" checked={asset.is_adult ?? false}
        onChange={e => edit({ is_adult: e.target.checked })} />R-18 成人内容
    </label>
    <label data-dirty={dirty?.has("url")}>主链接<input {...input("url")} placeholder="https://" /></label>
    <label data-dirty={dirty?.has("tags")}>标签<input name="tags" placeholder="逗号分隔"
      value={typed && typed.tags === asset.tags ? typed.text : asset.tags?.join(", ") ?? ""}
      onChange={e => {
        const text = e.target.value;
        const tags = parseTags(text);
        setTyped({ tags, text });
        edit({ tags });
      }} /></label>
    <label data-dirty={dirty?.has("alias")}>备注名<input {...input("alias")} placeholder="可选，留空使用原标题" /></label>
    <label data-dirty={dirty?.has("description")}>简介<textarea rows={3} name="description" value={asset.description ?? ""}
      onChange={e => edit({ description: e.target.value })} placeholder="添加简短说明" /></label>
  </div>;
}

const parseTags = (text: string) => text.split(/[,，]/).map(s => s.trim()).filter(Boolean);

export function fields(form: HTMLFormElement): Fields {
  const data = new FormData(form);
  const get = (key: string) => String(data.get(key) ?? "").trim();
  return { name: get("name"), alias: get("alias"), url: get("url"), description: get("description"), tags: parseTags(get("tags")),
    author: get("author"), version: get("version"), published_at: get("published_at"), is_adult: data.has("is_adult") };
}
