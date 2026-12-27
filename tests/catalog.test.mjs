import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, basename } from "node:path";
import { updateCatalog, validateProducts } from "../src/extensions/booth-catalog/boothCatalog.ts";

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

test("v2 pulls only missing layers, verifies cache and never eagerly downloads detail blobs", async () => {
  const {catalogMedia,layerMedia}=await import("../src/extensions/booth-catalog/boothCatalog.ts");
  const src="https://catalog.example.org/catalog/manifest.json";
  const blobs=new Map();
  const layers=[];
  const add=async id=>{
    const bytes=Buffer.from(JSON.stringify([{id,title:"雪",shop:"店",aliases:[],
      detail:{digest:"sha256:"+"0".repeat(64),size:42}}]));
    const hash=Buffer.from(await crypto.subtle.digest("SHA-256",bytes)).toString("hex");
    blobs.set("/catalog/"+hash+".json", bytes);
    layers.push({digest:"sha256:"+hash,mediaType:layerMedia,count:1,size:bytes.length});
  };
  let reads=0, stats;
  const request=async (url,options)=>{
    if(url.href===src){
      assert.equal(options.headers.Accept,catalogMedia);
      return Response.json({version:2,mediaType:catalogMedia,count:layers.length,layers});
    }
    reads++;
    assert.ok(blobs.has(url.pathname));
    return new Response(blobs.get(url.pathname));
  };
  await add("1");
  const first=await updateCatalog(src,{},request);
  await add("2");
  const second=await updateCatalog(src,first,request,s=>stats=s);
  assert.equal(reads,2);
  assert.equal(stats.reused,1);
  assert.equal(stats.downloaded,1);
  await updateCatalog(src,second,request);
  assert.equal(reads,2);
  Object.values(second)[0][0].title="damaged";
  const fixed=await updateCatalog(src,second,request);
  assert.equal(reads,3);
  assert.equal(Object.values(fixed)[0][0].title,"雪");
  layers[0].count=2;
  await assert.rejects(updateCatalog(src,fixed,request),/条数/);
  layers[0].count=1;
  layers[0].size++;
  await assert.rejects(updateCatalog(src,fixed,request),/校验/);
  layers.shift();
  assert.equal(Object.keys(await updateCatalog(src,fixed,request)).length,1);
});


test("bounded downloads resume from verified staging and revalidate 304 snapshots",async()=>{
  const {catalogMedia,layerMedia}=await import("../src/extensions/booth-catalog/boothCatalog.ts");
  const {createHash}=await import("node:crypto");
  const digest=data=>createHash("sha256").update(data).digest("hex");
  const source="https://example.com/manifest.json";
  const blobs=new Map(), staged=new Map();
  const layers=Array.from({length:10},(_,i)=>{
    const raw=JSON.stringify([{id:String(i+1),title:"test",shop:"shop",aliases:[]}]);
    const hash=digest(raw);
    blobs.set("/"+hash+".json",raw);
    return {digest:"sha256:"+hash,mediaType:layerMedia,count:1,size:raw.length};
  });
  const manifest=JSON.stringify({version:2,count:10,mediaType:catalogMedia,layers,capabilities:{detail:"resolve"}});
  let fail=true,requests=0,active=0,peak=0,stats;
  const request=async(url,options)=>{
    if(url.href===source){
      const tag=options.headers["If-None-Match"];
      if(tag){assert.equal(tag,'"'+digest(manifest)+'"');return new Response(null,{status:304});}
      return new Response(manifest);
    }
    requests++;
    peak=Math.max(peak,++active);
    await new Promise(resolve=>setTimeout(resolve,5));
    active--;
    if(fail && url.pathname.includes(layers.at(-1).digest.slice(7))) throw Error("interrupted");
    return new Response(blobs.get(url.pathname));
  };
  const cache={load:async key=>staged.get(key),save:async(key,rows)=>staged.set(key,rows)};
  await assert.rejects(updateCatalog(source,{},request,undefined,cache),/interrupted/);
  assert.equal(peak,4); assert.equal(active,0); assert.equal(cache.manifest,undefined);
  assert.equal(staged.size,9);
  fail=false;requests=0;
  staged.values().next().value[0].title="changed";
  const parts=await updateCatalog(source,{},request,s=>stats=s,cache);
  assert.equal(requests,2);assert.equal(stats.detail,true);assert.ok(cache.manifest);
  staged.clear();
  assert.deepEqual(await updateCatalog(source,parts,request,s=>stats=s,cache),parts);
  assert.equal(stats.reused,10);assert.equal(requests,2);
  delete parts[Object.keys(parts)[0]];
  await updateCatalog(source,parts,request,s=>stats=s,cache);
  assert.equal(stats.downloaded,1);assert.equal(requests,3);
});
