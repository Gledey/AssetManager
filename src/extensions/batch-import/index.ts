import "./batch.css";
import { createElement } from "react";
import { adoptMatcher, batchMatcher } from "virtual:modules";
import { defineExtension, type ImportContext } from "../../core/extension";
import { Workbench } from "./Workbench";
import { BatchImport } from "./BatchImport";

function manualControls({ host, sources, chosen, attempt }: ImportContext) {
  return createElement("button", {
    type: "button", className: "outline-btn mt-2",
    onClick: () => attempt(async () => {
      if (sources.length > 10000) throw Error("请每批选择不超过 10000 项");
      host.openModal("batch-import:modal", { paths: sources, sources, category: chosen });
    }),
  }, "分别批量导入这 " + sources.length + " 项");
}

export default defineExtension({
  id: "batch-import",
  discoveryWorkbenches: [{
    id: "products", Component: Workbench, canHandle: scan => !!adoptMatcher || scan.untracked_dirs.length > 0,
  }],
  modals: [{ id: "batch-import:modal", Component: BatchImport }],
  // Resolve optional services only when the virtual registry has finished loading.
  get importSourceControls() {
    return [batchMatcher?.controls ?? {
      id: "manual-batch", when: (ctx: ImportContext) => !ctx.existing && ctx.sources.length >= 2,
      Component: manualControls,
    }];
  },
  fileDropHandlers: [{
    id: "multi-file", order: 10,
    get hint() { return batchMatcher ? "松开以批量识别商品" : "松开以批量导入商品"; },
    when: ({ destination, paths }) => destination === "main" && paths.length >= 2 && paths.length <= 10000,
    handle({ host, paths }) {
      host.openModal("batch-import:modal", { paths, sources: paths });
      return true;
    },
  }],
});
