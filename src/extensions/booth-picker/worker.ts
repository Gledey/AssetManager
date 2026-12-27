import type { Candidate, Clues } from "./boothMatch";
import type { Product } from "../product";

type Query = { products: Product[]; learned: [string, string][] };
export function matchProducts(input: Query & { clues: Clues }, signal: AbortSignal): Promise<Candidate[]>;
export function matchProducts(input: Query & { groups: Clues[] }, signal: AbortSignal): Promise<Candidate[][]>;
export async function matchProducts(input: Query & ({ clues: Clues } | { groups: Clues[] }), signal: AbortSignal) {
  signal.throwIfAborted();
  const worker = new Worker(new URL("./boothWorker.ts", import.meta.url), { type: "module" });
  let cancel: () => void = () => {};
  try {
    return await new Promise<Candidate[] | Candidate[][]>((resolve, reject) => {
      cancel = () => reject(signal.reason);
      signal.addEventListener("abort", cancel, { once: true });
      worker.onmessage = event => resolve(event.data);
      worker.onerror = worker.onmessageerror = () => reject(Error("识别失败，请刷新后重试"));
      worker.postMessage(input);
    });
  } finally {
    signal.removeEventListener("abort", cancel);
    worker.terminate();
  }
}
