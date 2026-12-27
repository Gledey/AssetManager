import { defineExtension } from "../../core/extension";
import { discoverySummary, ToolbarAction, RegroupSettings } from "./presentation";
import { TaskCenter } from "./TaskCenter";
import { Workbench } from "./UntrackedDrawer";

export default defineExtension({
  id: "booth-adopt",
  toolbarActions: [{ id: "tasks", Component: ToolbarAction }],
  modals: [{ id: "booth-adopt:tasks", Component: TaskCenter }],
  settingsSections: [{ id: "regroup", order: 10, Component: RegroupSettings }],
  discoverySummary: { id: "products", format: discoverySummary },
  discoveryWorkbenches: [{
    id: "products", Component: Workbench, canHandle: scan => scan.untracked_dirs.some(d => d.is_dir),
  }],
});
