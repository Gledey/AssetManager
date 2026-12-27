import "./batch.css";
import { defineExtension } from "../../core/extension";
import { BatchImport } from "./BatchImport";
import { BatchControls, detectBatch, openBatch } from "./Controls";

export default defineExtension({
  id: "booth-batch",
  modals: [{ id: "booth-batch:import", Component: BatchImport }],
  importSourceControls: [{
    id: "split", when: ctx => !ctx.existing && ctx.method === "booth-picker",
    Component: BatchControls,
    probe: { hint: "正在检查文件夹结构…", detect: detectBatch, accept: openBatch },
  }],
  fileDropHandlers: [{
    id: "multi-file", order: 10, hint: "松开以批量识别商品",
    when: ({ destination, paths }) => destination === "main" && paths.length >= 2 && paths.length <= 10000,
    handle({ host, paths }) {
      host.openModal("booth-batch:import", { paths, sources: paths, root: undefined, category: undefined });
      return true;
    },
  }],
});
