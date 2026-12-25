import { rank, type Clues } from "./boothMatch";
import type { Product } from "./boothCatalog";

self.onmessage = ({ data }: MessageEvent<{
  products: Product[]; clues: Clues; learned: [string, string][];
}>) => self.postMessage(rank(data.products, data.clues, data.learned));
