import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { validateProducts } from "../src/extensions/booth-catalog/boothCatalog.ts";

const [, , input, output] = process.argv;
const rows = JSON.parse(await readFile(input, "utf8"));
validateProducts(rows);
await mkdir(output, { recursive: true });
const groups = Array.from({ length: 64 }, () => []);
for (const row of rows) groups[Number(BigInt(row.id) % 64n)].push(row);
const parts = [];
for (const group of groups) {
  if (!group.length) continue;
  const data = JSON.stringify(group.sort((a, b) => a.id.localeCompare(b.id)));
  if (Buffer.byteLength(data) > 4 * 1024 * 1024) throw Error("分片超过 4 MiB");
  const hash = createHash("sha256").update(data).digest("hex");
  await writeFile(join(output, hash + ".json"), data);
  parts.push(hash);
}
await writeFile(join(output, "manifest.json"), JSON.stringify({ version: 1, parts }));
