import { useState } from "react";
import { distinctive, normalize } from "./boothMatch";

export function useBoothAlias(root: string, name: string) {
  const key = normalize(name);
  const storage = "booth-alias-v1:" + root;
  const [checked, setChecked] = useState("");
  const [learned, setLearned] = useState<[string, string][]>(() => {
    try {
      const entries = JSON.parse(localStorage.getItem(storage) ?? "[]");
      if (Array.isArray(entries)) return entries.filter(pair => Array.isArray(pair)
        && typeof pair[0] === "string" && typeof pair[1] === "string");
    } catch { /* Local storage is optional. */ }
    return [];
  });
  const previous = learned.find(([s]) => s === key)?.[1];
  const available = distinctive(key);
  const remember = available && checked === key;
  function save(id?: string) {
    const next = learned.filter(([s]) => s !== key);
    if (id) next.push([key, id]);
    try {
      localStorage.setItem(storage, JSON.stringify(next));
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
