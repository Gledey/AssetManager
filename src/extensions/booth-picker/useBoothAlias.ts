import {readFeedback,storeFeedback} from "./recognitionFeedback";
import { useState } from "react";
import { distinctive, normalize } from "./boothMatch";

export function useBoothAlias(root: string, name: string) {
  const key = normalize(name);

  const [checked, setChecked] = useState("");
  const [learned, setLearned] = useState<[string, string][]>(() => {
    try {
      return readFeedback(root);
    } catch { /* Local storage is optional. */ }
    return [];
  });
  const previous = learned.find(([s]) => s === key)?.[1];
  const available = distinctive(key);
  const remember = available && checked === key;
  function save(id?: string) {
    try {
      const next = readFeedback(root).filter(([s]) => s !== key);
      if (id) next.push([key, id]);
      storeFeedback(root,next);
      setLearned(next);
    } catch { /* A storage error must never cause a second import. */ }
  }
  return {
    available, previous, learned, remember,
    setRemember: (enabled: boolean) => setChecked(enabled ? key : ""),
    confirm: (id: string) => { if (remember) save(id); },
    forget: () => save(),
  };
}
