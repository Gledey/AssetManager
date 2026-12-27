export interface Descriptor { digest: string; size: number }
export interface Product {
  detail?: Descriptor;
  id: string;
  title: string;
  shop: string;
  aliases: string[];
}

export interface Candidate extends Product {
  reason: string;
  titleContained?: boolean;
  score: number;
  confident: boolean;
}
