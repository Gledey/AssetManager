import test from "node:test";
import assert from "node:assert/strict";
import { rank } from "../src/extensions/booth-picker/boothMatch.ts";

test("independent folder clues keep ambiguity, missing names and explicit IDs separate", () => {
  const products = ["11", "22"].map(id => ({ id, title: "Snow Dress", aliases: [], shop: "" }));
  const [first, second, unknown] = [
    { names: ["Snow Dress.zip"], ids: [] },
    { names: ["Snow Dress"], ids: ["22"] },
    { names: ["other"], ids: [] },
  ].map(group => rank(products, group));
  assert.equal(first[0].confident, false);
  assert.equal(second[0].id, "22");
  assert.equal(second[0].confident, true);
  assert.deepEqual(unknown, []);
});
