import { defineExtension } from "../../core/extension";
import { discoverySummary, ToolbarAction, RegroupSettings } from "./presentation";
import { TaskCenter } from "./TaskCenter";

export default defineExtension({
  id: "booth-adopt",
  toolbarActions: [{ id: "tasks", Component: ToolbarAction }],
  modals: [{ id: "booth-adopt:tasks", Component: TaskCenter }],
  settingsSections: [{ id: "regroup", title: "旧库重扫", order: 70, Component: RegroupSettings }],
  discoverySummary: { id: "products", format: discoverySummary },
});
