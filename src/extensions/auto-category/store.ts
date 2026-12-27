import { ruleStore } from "../rules.ts";
import { DEFAULT_CATEGORY_SCRIPT, parseCategoryScript } from "./resolver.ts";

export const store = ruleStore("autoCategoryEnabled", "autoCategoryScript", DEFAULT_CATEGORY_SCRIPT, parseCategoryScript);
