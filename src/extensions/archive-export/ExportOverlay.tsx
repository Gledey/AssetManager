import { useSyncExternalStore } from "react";
import { LoaderCircle } from "lucide-react";
import { getActivePacking, subscribe } from "./state";

export function ExportOverlay() {
  const list = useSyncExternalStore(subscribe, getActivePacking);
  if (!list.length) return null;
  return <div role="status" aria-atomic="true"
    className="pointer-events-none fixed right-6 bottom-6 z-30 flex max-w-[min(22rem,calc(100vw-3rem))] items-center rounded-full border border-(--popover-border) bg-(--popover) px-4 py-2 text-[13px] text-(--ink) shadow-(--popover-shadow) [&:has(~.copy-toast)]:bottom-20">
    <LoaderCircle aria-hidden="true" size={16} className="mr-2 shrink-0 animate-spin" />
    <span className="truncate">正在导出 {list[0].fileName}</span>
    <span className="shrink-0">{list.length > 1 ? ` 等 ${list.length} 项…` : "…"}</span>
  </div>;
}
