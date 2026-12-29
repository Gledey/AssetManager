import type { ResolveConflicts } from "./merge";
import { createContext, useContext } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { api, chooseCover, type BoothPreview, type Detail, type Run, type Scan } from "./api";

export interface CreateOptions {
  sources?: string[];
  existing?: string;
  forceSingle?: boolean;
  category?: string;
}

export const files = {
  api,
  pickCover: chooseCover,
  async pickFiles(options: { directory?: boolean; multiple?: boolean; title?: string }) {
    const result = await open(options);
    return result == null ? [] : Array.isArray(result) ? result : [result];
  },
};

export type CoreHost = Readonly<typeof files & {
  scan?: Scan;
  root: string;
  activeCategory: string;
  adult: "all" | "hide" | "only";
  selectedAsset?: Detail;
  busy: boolean;
  revision: number;
  deleteSourceDefault: boolean;
  run: Run;
  refresh: (category?: string, selection?: string, regroup?: boolean) => Promise<void>;
  resolveMergeConflicts: ResolveConflicts;
  suggestCategory: (preview: BoothPreview) => string | undefined;
  selectCategory: (path: string) => void;
  openItem: (asset: Detail, path: string) => Promise<void>;
  selectAsset: (relPath: string) => void;
  openModal: (id: string, payload?: unknown) => void;
  closeModal: () => void;
  openCreate: (options?: CreateOptions) => void;
  openDiscover: () => void;
  notify: (message: string, options?: {
    title?: string;
    kind?: "toast" | "modal" | "error";
    duration?: number;
    action?: { label: string; onClick: () => void };
  }) => void;
  finishImport: (category: string, selection: string, notice?: string) => Promise<void>;
}>;

const Context = createContext<CoreHost | null>(null);
export const CoreHostProvider = Context.Provider;
export function useCoreHost() {
  const host = useContext(Context);
  if (!host) throw Error("缺少 CoreHostProvider");
  return host;
}
