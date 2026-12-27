import { Channel, invoke } from "@tauri-apps/api/core";
import { catalogService as catalog } from "virtual:modules";

export type Step = [number, number, string];
type Row = { path: string; id: string };
export interface Task {
  id: string; total: number; done: number; status: string; errors: string[]; remaining: Row[];
}
type Outcome = { failures: string[]; limited: number; cancelled: number };
export const listTasks = (root: string) => invoke<Task[]>("list_tasks", { root });
export const undoTask = (root: string, id: string) => invoke<void>("undo_task", { root, id });
export const stopAdoption = () => invoke<void>("stop_adoption");

export async function adoptProducts(root: string, rows: Row[], notify: (step: Step) => void,
  options: { source?: string; resume?: string }) {
  const progress = new Channel<Step>();
  const saved = await catalog?.loadCatalog().catch(() => null);
  const source = saved && (options.source === undefined || options.source === saved.source) ? saved.source : "";
  const demand = !!(source && catalog?.demandEnabled(saved));
  const ids = new Set(rows.map(r => r.id));
  const details = source && saved ? Object.fromEntries(Object.values(saved.parts).flat()
    .filter(p => ids.has(p.id) && p.detail).map(p => [p.id, p.detail])) : {};
  progress.onmessage = notify;
  try {
    return await invoke<Outcome>("adopt_products", {
      root, rows: options.resume ? [] : rows, resume: options.resume, source, details, demand, progress,
    });
  } finally {
    progress.onmessage = () => {};
  }
}
