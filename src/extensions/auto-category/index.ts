import { defineExtension } from "../../core/extension";
import { resolveCategory } from "./resolver";
import { Settings } from "./Settings";
import { store } from "./store";

export default defineExtension({
  id: "auto-category",
  settingsSections: [{ id: "auto-category", order: 50, Component: Settings }],
  categoryResolvers: [{
    id: "auto-category", subscribe: store.subscribe,
    when: () => store.get().enabled,
    resolve: input => resolveCategory(input, store.get().rules),
  }],
});
