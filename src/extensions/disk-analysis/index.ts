import { defineExtension } from "../../core/extension";

import { DiskButton, DiskPanel } from "./DiskPanel";

export default defineExtension({
  id:"disk-analysis",
  toolbarActions:[{id:"disk:button", Component:DiskButton}],
  modals:[{id:"disk:inspect", Component:DiskPanel}],
});
