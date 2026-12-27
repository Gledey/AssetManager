import { defineExtension } from "../../core/extension";
import { monitorCatalog } from "./catalogStore";
import { CatalogSettings } from "./CatalogSettings";

export default defineExtension({
  id: "booth-catalog",
  effects: [{ id: "catalog:monitor", start: monitorCatalog }],
  settingsSections: [{ id: "catalog:settings", order: 20, Component: CatalogSettings }],
});
