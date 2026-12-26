import { prepareMatcher, type Clues } from "./boothMatch";
import type { Product } from "./boothCatalog";

self.onmessage = ({ data }: MessageEvent<{
  products: Product[]; clues: Clues; groups?: Clues[]; learned: [string, string][];
}>) => {
  const match = prepareMatcher(data.products);
  self.postMessage(data.groups
    ? data.groups.map(clues => match(clues, data.learned))
    : match(data.clues, data.learned));
};
