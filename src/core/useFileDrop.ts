import { useEffect, useEffectEvent, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWebview, type DragDropEvent } from "@tauri-apps/api/webview";

// Keep the original absolute path for Rust; normalize only the Windows comparison key.
export function mergeSources(current: string[], incoming: string[]) {
  const unique = new Map<string, string>();
  for (const path of [...current, ...incoming]) {
    const key = path.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
    if (key && !unique.has(key)) unique.set(key, path);
  }
  return unique.size === current.length ? current : [...unique.values()];
}

type Destination = "main" | "create" | null;

export function useFileDrop(destination: Destination, receive: (paths: string[]) => void, report: (error: string) => void) {
  const [count, setCount] = useState<number | null>(null);

  // Listen once per WebView. The event callback always sees the current popup and busy state.
  const handle = useEffectEvent((event: DragDropEvent) => {
    if (event.type === "leave" || !destination ||
        (destination === "main" && document.querySelector("dialog[open], [data-asset-editor], .tree-rename, .tree-menu")) ||
        (destination === "create" && !document.querySelector("dialog[open] [data-source-form]:enabled"))) {
      setCount(null);
      return;
    }
    if (event.type === "drop") {
      setCount(null);
      if (event.paths.length) receive(event.paths);
    } else if (event.type === "enter") {
      setCount(mergeSources([], event.paths).length);
    } else {
      // Tauri's over event contains coordinates only.
      setCount(previous => previous ?? 0);
    }
  });
  const failed = useEffectEvent((error: unknown) => report("无法监听文件拖放，请使用浏览入口。" + String(error)));

  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (!disposed) handle(payload);
    }).then(stop => {
      if (disposed) stop();
      else unlisten = stop;
    }).catch(error => { if (!disposed) failed(error); });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => { setCount(null); }, [destination]);
  return destination ? count : null;
}
