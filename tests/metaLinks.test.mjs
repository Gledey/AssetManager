import test from "node:test";
import assert from "node:assert/strict";
import { pickSingleMeta, metaBoothLinks } from "../src/core/metaLinks.ts";
import { productSets } from "../src/extensions/booth-batch/productSets.ts";

const a = { name: "外套", url: "https://booth.pm/ja/items/42" };
const b = { name: "新版", url: "https://shop.booth.pm/items/42" };
const c = { url: "https://booth.pm/items/77" };
const local = { url: "https://example.org/items/42" };

test("a direct record or consistent BOOTH ID wins, conflicting IDs never mix", () => {
  assert.equal(pickSingleMeta([null]), undefined);
  assert.deepEqual(pickSingleMeta([null, a]), { meta: a, boothId: "42" });
  assert.deepEqual(pickSingleMeta([local, a, b]), { meta: a, boothId: "42" });
  assert.equal(pickSingleMeta([a, null, c]), undefined);
  assert.deepEqual(pickSingleMeta([null, local]), { meta: local, boothId: "" });
  assert.equal(pickSingleMeta([local, { url: "" }]), undefined);
});

test("batch links use exact source paths and keep separate records independently selectable", () => {
  const paths = ["Pack_v1", "missing", "Pack_v2", "local", "Pack_v3"];
  const links = metaBoothLinks(paths, [a, null, b, local, c]);
  assert.deepEqual([...links.keys()], ["Pack_v1", "Pack_v2", "Pack_v3"]);
  assert.deepEqual(links.get("Pack_v2"), { id: "42", url: b.url, meta: b });
  const files = [...links].map(([path, hit]) => ({ path, matches: [{ id: hit.id, confident: true, score: 1000 }] }));
  assert.deepEqual(productSets(files, new Set(links.keys())), files.map(file => [file]));
});
