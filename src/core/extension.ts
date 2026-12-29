import type { ComponentType, ReactNode } from "react";
import type { Asset, BoothPreview, CreateResult, MergeResult, Detail, Fields, Scan } from "./api";
import type { CoreHost } from "./host";
import type { WorkbenchProps } from "./UntrackedDrawer";
import type { useBoothPreview } from "./useBoothPreview";

export type HostProps = { host: CoreHost };
export type ModalProps = HostProps & { payload?: unknown };
export type DetailProps = HostProps & { asset: Detail; editing: boolean };
export type GridProps = HostProps & { visible: Asset[]; sync: (total: number, items: Asset[]) => void };
export type DropContext = HostProps & { destination: "main" | "create"; paths: string[] };

interface Slot<C> {
  id: string;
  order?: number;
  when?: (context: C) => boolean;
}
export type View<C> = Slot<C> & { Component: ComponentType<C> };
export type SettingsSectionSpec = View<HostProps> & { title?: string };
export type Effect = Slot<HostProps> & { start: (current: () => CoreHost) => void | (() => void) };
export type FileDropHandler = Slot<DropContext> & {
  hint?: string;
  handle: (ctx: DropContext) => boolean;
};

const groups = ["open", "copy", "edit", "extension", "danger"] as const;
export type MenuItem<C> = Slot<C> & {
  group: typeof groups[number];
  label: string;
  Icon?: ComponentType;
  action: (ctx: C) => void;
};
export type AssetMenu = HostProps & { asset: Asset };
export type CategoryMenu = HostProps & { path: string; empty: boolean };

export type ImportScope = HostProps & { existing?: string; sources: string[] };
export interface ImportContext extends ImportScope {
  method: string;
  existingIsDir?: boolean;
  chosen?: string;
  target: string;
  versionSource?: string;
  deleteSources: boolean;
  detecting: boolean;
  forceSingle: boolean;
  probing: boolean;
  lookup: ReturnType<typeof useBoothPreview>;
  summary?: string;
  changeUrl: (url: string, automatic?: boolean) => void;
  defaults: Partial<Fields>;
  edit: (patch: Partial<Fields>) => void;
  edits: Partial<Fields>;
  cover?: string | null;
  setCover: (file: string | null) => void;
  attempt: (action: () => Promise<void>) => Promise<void>;
}
export interface ImportExtras {
  controls?: ReactNode;
  validate?: (item: BoothPreview, category: string) => string | undefined;
  confirmed?: (item: BoothPreview) => void;
}
export interface ImportMethodSpec extends Slot<ImportScope> {
  label: string;
  title: string;
  submitLabel: string;
  supportsAdopt: boolean;
  Component: ComponentType<ImportContext>;
  ready: (ctx: ImportContext) => boolean;
  submit: (ctx: ImportContext, form: HTMLFormElement, extras: ImportExtras[]) => Promise<CreateResult | MergeResult | undefined>;
  onSelect?: (ctx: ImportContext) => void;
  previewErrors?: boolean;
}
type Enhancer = Slot<ImportContext> & {
  Component: ComponentType<ImportContext & { children: (extras: ImportExtras) => ReactNode }>;
};
type SourceControl = View<ImportContext> & {
  probe?: {
    hint: string;
    detect: (sources: string[]) => Promise<string[]>;
    accept: (ctx: ImportContext, paths: string[]) => void;
  };
};

interface ReactiveSlot extends Slot<HostProps> {
  subscribe?: (listener: () => void) => () => void;
}
export interface CardTitleTransform extends ReactiveSlot {
  transform: (title: string, asset: Asset) => string;
}
export type CategoryInput = Pick<BoothPreview, "booth_category" | "name" | "author" | "is_adult" | "url" | "item_id"> & {
  tags: readonly string[];
  paths: readonly string[];
};
export interface CategoryResolver extends ReactiveSlot {
  resolve: (input: CategoryInput) => string | undefined;
}

export function suggestCategory(slots: CategoryResolver[], host: CoreHost, input: CategoryInput) {
  for (const slot of slots) {
    if (!matches(slot, { host })) continue;
    const path = slot.resolve(input);
    if (path?.trim()) return path;
  }
}

export function cardTitle(slots: CardTitleTransform[], host: CoreHost, asset: Asset, preferAlias: boolean) {
  if (preferAlias && asset.alias.trim()) return asset.alias.trim();
  return slots.reduce((title, slot) => matches(slot, { host }) ? slot.transform(title, asset) : title, asset.name);
}

export type BadgeProps = HostProps & { asset: Asset };
type OpenListener = Slot<BadgeProps> & { record:(ctx:BadgeProps)=>void };

export async function openAssetItem(listeners:OpenListener[],ctx:BadgeProps,path:string) {
  await ctx.host.api.open(path);
  for(const listener of listeners) if(matches(listener,ctx)) listener.record(ctx);
}

export interface ExtensionDefinition {
  id: string;
  effects?: Effect[];
  toolbarActions?: View<HostProps>[];
  overlays?: View<HostProps>[];
  modals?: View<ModalProps>[];
  settingsSections?: SettingsSectionSpec[];
  assetContextMenu?: MenuItem<AssetMenu>[];
  categoryContextMenu?: MenuItem<CategoryMenu>[];
  gridActions?: View<GridProps>[];
  gridFilters?: (View<HostProps> & { subscribe: (fn:()=>void)=>()=>void; accepts?: (ctx:BadgeProps)=>boolean; arrange?: (host:CoreHost,items:Asset[])=>Asset[] })[];
  detailSections?: (View<DetailProps> & { placement: "top" | "bottom" | "files" })[];
  detailActions?: (View<DetailProps> & { placement: "read" | "edit-toolbar" })[];
  importMethods?: ImportMethodSpec[];
  importEnhancers?: Enhancer[];
  importSourceControls?: SourceControl[];
  fileDropHandlers?: FileDropHandler[];
  cardTitleTransforms?: CardTitleTransform[];
  categoryResolvers?: CategoryResolver[];
  cardActions?: View<BadgeProps>[];
  itemOpened?: OpenListener[];
  cardBadges?: View<BadgeProps>[];
  discoverySummary?: Slot<HostProps> & { format: (scan: Scan) => string };
  discoveryWorkbenches?: (View<WorkbenchProps & HostProps> & { canHandle: (scan: Scan) => boolean })[];
}

export function defineExtension(definition: ExtensionDefinition) {
  return definition;
}

export function ordered<T extends { id: string; order?: number }>(items: readonly T[]) {
  const ids = new Set<string>();
  for (const item of items) {
    if (!item.id || ids.has(item.id)) throw Error("扩展槽位 ID 为空或重复：" + item.id);
    ids.add(item.id);
  }
  return [...items].sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
}

export function assemble(definitions: readonly ExtensionDefinition[]) {
  function collect<T extends { id: string; order?: number }>(read: (d: ExtensionDefinition) => T[] | undefined) {
    return ordered(definitions.flatMap(d => read(d) ?? []));
  }
  return {
    effects: collect(d => d.effects),
    toolbarActions: collect(d => d.toolbarActions),
    overlays: collect(d => d.overlays),
    modals: collect(d => d.modals),
    settingsSections: collect(d => d.settingsSections),
    assetContextMenu: collect(d => d.assetContextMenu),
    categoryContextMenu: collect(d => d.categoryContextMenu),
    gridActions: collect(d => d.gridActions),
    gridFilters: collect(d => d.gridFilters),
    detailSections: collect(d => d.detailSections),
    detailActions: collect(d => d.detailActions),
    importMethods: collect(d => d.importMethods),
    importEnhancers: collect(d => d.importEnhancers),
    importSourceControls: collect(d => d.importSourceControls),
    fileDropHandlers: collect(d => d.fileDropHandlers),
    cardTitleTransforms: collect(d => d.cardTitleTransforms),
    categoryResolvers: collect(d => d.categoryResolvers),
    cardActions: collect(d => d.cardActions),
    itemOpened: collect(d => d.itemOpened),
    cardBadges: collect(d => d.cardBadges),
    summaries: collect(d => d.discoverySummary && [d.discoverySummary]),
    discoveryWorkbenches: collect(d => d.discoveryWorkbenches),
  };
}

export function matches<C>(slot: Slot<C>, ctx: C) {
  return !slot.when || slot.when(ctx);
}

export function settingsPages(slots: SettingsSectionSpec[], ctx: HostProps, selected: string) {
  const general: SettingsSectionSpec[] = [];
  const pages: { id: string; title: string; sections: SettingsSectionSpec[] }[] = [
    { id: "general", title: "常规与资源库", sections: general },
    { id: "appearance", title: "外观与显示", sections: [] },
  ];
  for (const slot of ordered(slots)) {
    if (!matches(slot, ctx)) continue;
    const title = slot.title?.trim();
    if (title) pages.push({ id: "section:" + slot.id, title, sections: [slot] });
    else general.push(slot);
  }
  const active = pages.find(page => page.id === selected) ?? pages[0];
  return { pages, active };
}

export function menuGroups<C>(items: MenuItem<C>[], ctx: C) {
  const visible = ordered(items).filter(item => matches(item, ctx));
  return groups.map(group => visible.filter(item => item.group === group)).filter(group => group.length);
}

export function importMethods(items: ImportMethodSpec[], ctx: ImportScope) {
  return ordered(items).filter(item => (!ctx.existing || item.supportsAdopt) && matches(item, ctx));
}

export function resolveDefaultMethod(methods: ImportMethodSpec[], savedId: string | null) {
  return methods.find(method => method.id === savedId) ?? methods[0];
}

export function routeDrop(handlers: FileDropHandler[], ctx: DropContext, fallback: () => void) {
  if (!handlers.some(handler => matches(handler, ctx) && handler.handle(ctx))) fallback();
}
