type ExportTask = Readonly<{
  requestId: string;
  relPath: string;
  assetName: string;
  fileName: string;
  phase: "picking" | "packing";
}>;

const tasks = new Map<string, ExportTask>();
const listeners = new Set<() => void>();
let packing: readonly ExportTask[] = [];

export function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getActivePacking() {
  return packing;
}

function updatePacking() {
  packing = [...tasks.values()].filter(task => task.phase === "packing");
  for (const listener of listeners) listener();
}

export function isExporting(relPath: string) {
  for (const task of tasks.values()) {
    if (task.relPath === relPath) return true;
  }
  return false;
}

export function beginExport(requestId: string, relPath: string, assetName: string) {
  if (tasks.has(requestId) || isExporting(relPath)) return false;
  tasks.set(requestId, { requestId, relPath, assetName, fileName: "", phase: "picking" });
  return true;
}

export function markStarted(requestId: string, fileName: string) {
  const task = tasks.get(requestId);
  if (task?.phase !== "picking") return;
  tasks.set(requestId, { ...task, phase: "packing", fileName });
  updatePacking();
}

export function finishExport(requestId: string) {
  const task = tasks.get(requestId);
  tasks.delete(requestId);
  if (task?.phase === "packing") updatePacking();
}
