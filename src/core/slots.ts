import { adopt, catalog, picker } from "virtual:modules";
import type { Asset, Scan } from "./api";
import type { ComponentType, ReactNode } from "react";

export interface AssetPresentation {
  key: (asset: Asset) => string;
  cards: (filtered: Asset[], selected?: string) => { visible: Asset[]; badge?: (asset: Asset) => ReactNode };
  Locations?: ComponentType<{ scan: Scan; asset: Asset; open: (path: string) => void; select: (path: string) => void }>;
}

export const presentation: AssetPresentation = adopt?.presentation ?? {
  key: asset => asset.rel_path,
  cards: visible => ({ visible }),
};

export const discoverySummary = adopt?.discoverySummary ?? ((scan: Scan) =>
  String(scan.untracked_dirs.length + scan.missing_toml_dirs.length));

export function appEffects() {
  return catalog?.monitorCatalog();
}

export const toolbarActions = adopt?.ToolbarAction;
export const modals = adopt?.TaskCenter;

export type SettingsProps = { root: string; busy: boolean; regroup: () => void };
export const settingsSections: ComponentType<SettingsProps>[] = [
  ...(adopt ? [adopt.RegroupSettings] : []),
  ...(catalog ? [catalog.CatalogSettings] : []),
  ...(picker ? [picker.FeedbackSettings] : []),
];
