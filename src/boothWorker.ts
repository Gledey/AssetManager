import { rank, type Clues } from "./boothMatch";
import type { Product } from "./boothCatalog";

self.onmessage = ({ data }: MessageEvent<{
  products: Product[]; clues: Clues; groups?: Clues[]; learned: [string, string][];
}>) => self.postMessage(data.groups
  ? data.groups.map(clues => rank(data.products, clues, data.learned))
  : rank(data.products, data.clues, data.learned));
