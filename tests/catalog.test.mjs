import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, basename } from "node:path";
import { updateCatalog, validateProducts } from "../src/boothCatalog.ts";

test("self-hosted HTTPS catalogs reject credentials, query strings and plaintext", async () => {
  const ok = "https://catalog.example.org/catalog/manifest.json";
  const empty = async () => Response.json({version: 1, parts: []});
  assert.deepEqual(await updateCatalog(ok, {}, empty), {});
  for (const source of [ok.replace("https:", "http:"), ok.replace("catalog.", "admin@catalog."), ok + "?token=123"]) {
    await assert.rejects(updateCatalog(source, {}, empty), /HTTPS/);
  }
});

test("generate, sync, reuse, reject corruption, retain offline snapshot and remove delisted items", async t => {
  const dir = await mkdtemp(join(tmpdir(), "booth-test-"));
  t.after(() => rm(dir, { recursive: true }));
  execFileSync(process.execPath, ["scripts/build-booth-index.mjs", "tests/fixtures/booth.json", dir]);
  const url = "https://raw.githubusercontent.com/example/catalog/main/manifest.json";
  let count = 0;
  const request = async address => {
    count++;
    return new Response(await readFile(join(dir, basename(address.pathname))));
  };
  const first = await updateCatalog(url, {}, request);
  assert.equal(Object.values(first).flat().length, 4);
  count = 0;
  assert.deepEqual(await updateCatalog(url, first, request), first);
  assert.equal(count, 1);
  await assert.rejects(updateCatalog(url, first, async () => { throw Error("offline"); }), /offline/);
  await assert.rejects(updateCatalog(url, {}, a => a.href === url ? request(a) : new Response("[]")), /校验/);
  assert.equal(Object.keys(first).length, 4);
  const one = Object.keys(first)[0];
  assert.deepEqual(await updateCatalog(url, first, async () =>
    Response.json({version: 1, parts:[one]})), { [one]: first[one] });
  assert.throws(() => validateProducts([...first[one], ...first[one]]));
});
