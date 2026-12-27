import type { ImportContext } from "../../core/extension";
import { BatchControls, detectBatch, openBatch } from "./Controls";

export { Matcher } from "./Matcher";
export { Feedback } from "../booth-picker/Feedback";
export const controls = {
  id: "split",
  when: (ctx: ImportContext) => !ctx.existing && ctx.method === "booth-picker",
  Component: BatchControls,
  probe: { hint: "正在检查文件夹结构…", detect: detectBatch, accept: openBatch },
};
