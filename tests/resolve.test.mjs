import test from "node:test";
import assert from "node:assert/strict";
import { resolveFolderIds } from "../src/resolveFolderIds.ts";

const source = "https://moliyue.xyz/assetmanager/catalog/manifest.json";
const clues = ["123456", "123456", "700000", "999999"].map(folder_id =>
  ({folder_id, names:["private path"], ids:[]}));

test("send missing IDs only and ignore unsolicited or unavailable data", async () => {
  const calls = [];
  const result = await resolveFolderIds(source, clues, [{id:"700000"}], () => true, () => {},
    async (url, ids) => {
      calls.push({ url, ids });
      return {123456:{state:"found", title:"Item",shop:"Shop"},999999:{state:"unavailable"},
        333333:{state:"found",title:"Extra",shop:"Unknown"}};
    });
  assert.deepEqual(calls, [{url:source, ids:["123456","999999"]}]);
  assert.deepEqual(result, [{id:"123456",title:"Item",shop:"Shop",aliases:[]}]);
});

test("offline and unrelated sources never receive local identifiers", async () => {
  let sent = 0;
  for (const url of [undefined, "https://other.example/manifest.json"]) {
    await resolveFolderIds(url, clues, [], () => true, () => {}, async () => { sent++;return {}; });
  }
  assert.equal(sent, 0);
});
