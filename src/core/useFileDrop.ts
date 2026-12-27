import { useEffect, useEffectEvent, useState } from "react";
import type { CoreHost } from "./host";
import { registry } from "./registry";
import { matches, routeDrop } from "./extension";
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

export function useFileDrop(host: CoreHost, destination: Destination, locked: () => boolean, append: (paths: string[]) => void) {
  const [hover, setHover] = useState<{ count: number; hint?: string } | null>(null);
  const report = (message: string) => host.notify(message, { kind: "error" });

  // Listen once per WebView. The event callback always sees the current popup and busy state.
  const handle = useEffectEvent((event: DragDropEvent) => {
    if (event.type === "leave" || !destination || locked() ||
        (destination === "main" && document.querySelector("dialog[open], [data-asset-editor], .tree-rename, .tree-menu")) ||
        (destination === "create" && !document.querySelector("dialog[open] [data-source-form]:enabled"))) {
      setHover(null);
      return;
    }
    if (event.type === "drop") {
      setHover(null);
      const paths = mergeSources([], event.paths);
      if (!paths.length) return;
      try {
        routeDrop(registry.fileDropHandlers, { host, destination, paths }, () => {
          if (destination === "main") host.openCreate({ sources: paths });
          else append(paths);
        });
      } catch (error) { report(String(error)); }
    } else if (event.type === "enter") {
      const paths = mergeSources([], event.paths);
      const hint = registry.fileDropHandlers.find(item => matches(item, { host, destination, paths }))?.hint;
      setHover({ count: paths.length, hint });
    } else {
      // Tauri's over event contains coordinates only.
      setHover(previous => previous ?? { count: 0 });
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

  useEffect(() => { setHover(null); }, [destination]);
  return destination ? hover : null;
}
