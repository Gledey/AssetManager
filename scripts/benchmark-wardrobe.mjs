// Pipe the ignored Rust benchmark here. No asset names, paths or URLs in output.
import { createInterface } from "node:readline";
import assert from "node:assert/strict";
import { AvatarIndex } from "../src/extensions/booth-picker/avatarIndex.ts";
import { Wardrobe, emptyGroup, identity, shopName } from "../src/extensions/booth-picker/wardrobe.ts";

const assets = [];
for await (const line of createInterface({input:process.stdin})) {
  if (line.startsWith("FIT_JSON=")) assets.push(JSON.parse(line.slice(9)));
}
assert.ok(assets.length, "No FIT_JSON rows found");
const db = new Map();
const memory = { getItem:key=>db.get(key), setItem:(key,value)=>db.set(key,value) };
const scan = { library_root:"simulation", assets };
const index = new AvatarIndex(scan,memory);
const inventories = new Map(assets.map(a=>[a.rel_path,a.inventory]));
await index.scanAll(async (_,path)=>inventories.get(path));
assert.equal(index.complete.size,assets.length);
const store = new Wardrobe(scan.library_root,memory);
const products = [...new Map(assets.map(a=>[identity(a),a])).values()];
const favorite = emptyGroup("folder","Test");
const outfit = emptyGroup("outfit","Look");
const smart = emptyGroup("smart","Dynamic");
smart.role = "Shinano";
smart.rule.fit = "local";
smart.rule.include = "衣装";
for (const group of [favorite,outfit,smart]) assert.ok(store.save(group));
for (const asset of products) {
  assert.ok(store.favorite(asset));
  assert.ok(store.assign(favorite.id,asset,"other"));
}
const filtered = store.arrange(assets,Date.now(),(a,r)=>index.state(a,r),smart.id);
const expected = assets.filter(a=>index.state(a,"Shinano")==="local" && a.tags.includes("衣装"));
assert.deepEqual(new Set(filtered.map(identity)),new Set(expected.map(identity)));
for (const asset of filtered) assert.ok(store.assign(outfit.id,asset,"dress"));
const restored = new Wardrobe(scan.library_root,memory);
assert.equal(restored.arrange(assets,Date.now(),undefined,favorite.id).length,products.length);
assert.ok(restored.remove(favorite.id));
assert.equal(restored.arrange(assets,Date.now(),undefined,outfit.id).length,filtered.length);
assert.equal(restored.arrange(assets,Date.now(),undefined,"favorites").length,products.length);
console.log({records:assets.length, products:products.length, partial:index.partial.size,
  shops:new Set(products.map(shopName).filter(Boolean)).size, localShinanoDress:filtered.length});
