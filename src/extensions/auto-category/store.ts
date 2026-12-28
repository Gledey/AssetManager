import { ruleStore } from "../rules.ts";
import { DEFAULT_CATEGORY_SCRIPT, parseCategoryScript, VRCHAT_DETAILED_CATEGORY_SCRIPT } from "./resolver.ts";

export const store = ruleStore("autoCategoryEnabled", "autoCategoryScript", DEFAULT_CATEGORY_SCRIPT, parseCategoryScript, [
  { id: "builtin:vrchat-detailed", name: "VRChat 细分分类", script: VRCHAT_DETAILED_CATEGORY_SCRIPT },
]);
