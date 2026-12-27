import { rank } from "../src/extensions/booth-picker/boothMatch.ts";
import { gzipSync } from "node:zlib";
import { readFileSync } from "node:fs";
import { validateProducts } from "../src/extensions/booth-catalog/boothCatalog.ts";

const [, , file, cases] = process.argv;
const rows = file ? JSON.parse(readFileSync(file, "utf8")) :
  Array.from({length: 10000}, (_, i) => ({
    id: String(i + 1), title: "【萌対応】Star Ribbon " + i, shop: "Studio " + i % 200,
    aliases: ["星リボン" + i]
  }));
validateProducts(rows);
const data = JSON.stringify(rows);
const queries = cases ? JSON.parse(readFileSync(cases, "utf8")) :
  [{ names: ["StarRibbon_8765_v1.0.zip", "Studio165"], id: "8766" }];
const ids = new Set(rows.map(p => p.id));
let covered = 0, hits = 0, preferred = 0, correct = 0, outside = 0;
const times = [];
const before = process.memoryUsage().heapUsed;
for (let i = 0; i < (cases ? queries.length : 20); i++) {
  const {names, id} = queries[i % queries.length];
  const start = performance.now();
  const results = rank(rows, { names, ids: [] });
  times.push(performance.now() - start);
  if (ids.has(id)) {
    covered++;
    if (results.some(p => p.id === id)) hits++;
  } else if (results.length) outside++;
  if (results[0]?.confident) {
    preferred++;
    if (results[0].id === id) correct++;
  }
}
const { heapUsed } = process.memoryUsage();
times.sort((a,b) => a-b);
console.log({ products: rows.length, bytes: Buffer.byteLength(data), gzipBytes: gzipSync(data).length,
  heapDeltaBytes: heapUsed - before, maxRssKiB: process.resourceUsage().maxRSS,
  medianMs: times[Math.floor(times.length/2)], p95Ms: times[Math.ceil(times.length*.95)-1] });
if (cases) console.log({ total: queries.length, covered, hits, preferred, correct, outside });
