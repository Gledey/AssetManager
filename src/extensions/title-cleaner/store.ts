import { ruleStore } from "../rules.ts";
import { DEFAULT_TITLE_SCRIPT, parseTitleScript } from "./cleaner.ts";

export const store = ruleStore("cleanTitle", "titleCleanerScript", DEFAULT_TITLE_SCRIPT, parseTitleScript);
