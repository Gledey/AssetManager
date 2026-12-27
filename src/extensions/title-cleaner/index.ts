import { defineExtension } from "../../core/extension";
import { cleanCardTitle } from "./cleaner";
import { Settings } from "./Settings";
import { store } from "./store";

export default defineExtension({
  id: "title-cleaner",
  settingsSections: [{ id: "title-cleaner", title: "标题净化", order: 30, Component: Settings }],
  cardTitleTransforms: [{
    id: "title-cleaner", subscribe: store.subscribe,
    when: () => store.get().enabled,
    transform: title => cleanCardTitle(title, store.get().rules),
  }],
});
