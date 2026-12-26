import { useEffect, useRef, useState } from "react";
import { api, type BoothPreview } from "./api";

type PreviewState =
  | { status: "idle" }
  | { status: "loading"; id: string; promise: Promise<BoothPreview> }
  | { status: "ready"; id: string; preview: BoothPreview }
  | { status: "error"; id: string; message: string };

export function itemId(input: string) {
  try {
    const url = new URL(input.trim());
    if (!/^https?:$/.test(url.protocol) || !/(^|\.)booth\.pm$/.test(url.hostname)) return "";
    const match = url.pathname.match(/^\/+(?:([a-zA-Z-]+)\/)?items\/([0-9]+)\/*$/);
    if (!match || (url.hostname === "booth.pm" && !match[1])) return "";
    return match[2];
  } catch {
    return "";
  }
}

export function useBoothPreview() {
  const [url, setUrl] = useState("");
  const [state, setState] = useState<PreviewState>({ status: "idle" });
  const current = useRef<PreviewState>(state);
  const seq = useRef(0);
  const requests = useRef(new Map<string, Promise<BoothPreview>>());
  useEffect(() => () => { seq.current++; }, []);

  // The ref is updated synchronously: blur and submit may run before the next render.
  function publish(next: PreviewState) {
    current.current = next;
    setState(next);
  }

  function change(input: string) {
    setUrl(input);
    const old = current.current;
    if (old.status !== "idle" && old.id !== itemId(input)) {
      seq.current++;
      publish({ status: "idle" });
    }
  }

  function load(input = url): Promise<BoothPreview> {
    const id = itemId(input);
    if (!id) return Promise.reject(new Error("请输入有效的 Booth 商品链接"));
    const old = current.current;
    if (old.status === "ready" && old.id === id) return Promise.resolve(old.preview);
    if (old.status === "loading" && old.id === id) return old.promise;
    const ticket = ++seq.current;
    let promise = requests.current.get(id);
    if (!promise) {
      promise = api.preview(input);
      requests.current.set(id, promise);
    }
    publish({ status: "loading", id, promise });
    promise.then(
      preview => {
        requests.current.delete(id);
        if (ticket === seq.current) publish({ status: "ready", id, preview });
      },
      reason => {
        requests.current.delete(id);
        if (ticket === seq.current) publish({ status: "error", id, message: String(reason) });
      },
    );
    return promise;
  }

  function blur() {
    if (itemId(url)) void load().catch(() => { /* surfaced by the error state */ });
  }

  return { url, change, blur, load, state, preview: state.status === "ready" ? state.preview : undefined };
}
