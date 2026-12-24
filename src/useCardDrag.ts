import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from "react";
import { parent, type Asset } from "./api";

export interface CategoryHover {
  path: string;
  valid: boolean;
}

function categoryAt(event: PointerEvent) {
  // Pointer capture keeps events on the card, so event.target cannot identify the row.
  const row = document.elementsFromPoint(event.clientX, event.clientY)
    .find(element => element.hasAttribute("data-drop-category"));
  return row?.getAttribute("data-drop-category") ?? undefined;
}

export function useCardDrag(
  hover: (row?: CategoryHover) => void,
  requestMove: (asset: Asset, target: string) => void,
) {
  const ghost = useRef<HTMLDivElement>(null);
  const cancelCurrent = useRef<(() => void) | null>(null);
  const suppressClick = useRef(false);
  useEffect(() => () => cancelCurrent.current?.(), []);

  function start(event: ReactPointerEvent<HTMLButtonElement>, asset: Asset) {
    if (event.button !== 0 || !event.isPrimary) return;
    suppressClick.current = false;
    if (!ghost.current || event.pointerType !== "mouse" || document.querySelector("[data-asset-editor], .tree-rename, dialog[open]")) return;
    const label = ghost.current;
    cancelCurrent.current?.();
    const button = event.currentTarget;
    const { pointerId, clientX, clientY } = event;
    const original = parent(asset.rel_path);
    const controller = new AbortController();
    const options = { signal: controller.signal };
    let dragging = false;
    let last: string | undefined;
    let width = 0, height = 0;
    button.setPointerCapture(pointerId);

    function cancel() {
      controller.abort();
      cancelCurrent.current = null;
      if (button.hasPointerCapture(pointerId)) button.releasePointerCapture(pointerId);
      if (dragging) {
        label.hidden = true;
        hover(undefined);
      }
    }

    function move(e: PointerEvent) {
      if (e.pointerId !== pointerId) return;
      if (!(e.buttons & 1)) return cancel();
      if (!dragging) {
        if (Math.hypot(e.clientX - clientX, e.clientY - clientY) <= 6) return;
        dragging = true;
        suppressClick.current = true;
        label.textContent = "移动 · " + asset.name;
        label.hidden = false;
        width = label.offsetWidth;
        height = label.offsetHeight;
      }
      e.preventDefault();
      // Move only the ghost on each frame; re-render the tree only when the hit row changes.
      const x = Math.max(6, Math.min(e.clientX + 14, window.innerWidth - width - 6));
      const y = Math.max(6, Math.min(e.clientY + 14, window.innerHeight - height - 6));
      label.style.transform = "translate3d(" + x + "px," + y + "px,0)";
      const path = categoryAt(e);
      if (last !== path) {
        last = path;
        hover(path === undefined ? undefined : { path, valid: path !== original });
      }
    }

    function up(e: PointerEvent) {
      if (e.pointerId !== pointerId) return;
      const target = dragging && e.button === 0 ? categoryAt(e) : undefined;
      cancel();
      if (target !== undefined && target !== original) requestMove(asset, target);
    }

    cancelCurrent.current = cancel;
    window.addEventListener("pointermove", move, options);
    window.addEventListener("pointerup", up, options);
    window.addEventListener("pointercancel", e => { if (e.pointerId === pointerId) cancel(); }, options);
    button.addEventListener("lostpointercapture", cancel, options);
    window.addEventListener("blur", cancel, options);
    window.addEventListener("keydown", e => { if (e.key === "Escape") cancel(); }, options);
  }
  return { ghost, start, suppressClick };
}
