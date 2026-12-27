import { defineExtension } from "../../core/extension";
import { monitorCatalog } from "./catalogStore";
import { CatalogSettings } from "./CatalogSettings";

export default defineExtension({
  id: "booth-catalog",
  effects: [{ id: "catalog:monitor", start: monitorCatalog }],
  settingsSections: [{ id: "catalog:settings", title: "商品数据库", order: 60, Component: CatalogSettings }],
});
