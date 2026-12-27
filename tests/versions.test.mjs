import test from "node:test";
import assert from "node:assert/strict";
import { groupVersions, compareVersions } from "../src/extensions/batch-import/versionGroups.ts";

const rows = [
  { id: "42", path: "a/Dress_v2.9.zip", version: "2.9" },
  { id: "42", path: "b/Dress_v2.10.zip", version: "2.10" },
  { id: "43", path: "a/Hat_v2.10.zip", version: "2.10" },
  { id: "", path: "ignored.zip", version: "9.0" },
  { id: "42", path: "b/Extras", version: "" },
];

test("group by confirmed product, retain all files, fall back when source is unchecked", () => {
  const groups = groupVersions(rows);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].source.version, "2.10");
  assert.equal(groups[0].paths.length, 3);
  assert.equal(groups[0].collision, false);
  const choice = new Map([["42", rows[0].path]]);
  assert.equal(groupVersions(rows, choice)[0].source.version, "2.9");
  assert.equal(groupVersions(rows.slice(1), choice)[0].source.version, "2.10");
  assert.ok(compareVersions("1.11", "1.9") > 0);
  assert.ok(compareVersions("1.0.1", "1") > 0);
  assert.ok(compareVersions("1", "") > 0);
});

test("same leaf across different folders blocks flattening within a product", () => {
  const duplicate = { ...rows[0], path: "b\\DRESS_v2.9.ZIP" };
  assert.equal(groupVersions([...rows, duplicate])[0].collision, true);
  assert.equal(groupVersions([...rows, {...duplicate, id:"41"}])[0].collision, false);
});

test("stable releases outrank pre-releases and directory leaves ignore trailing separators",()=>{
 for (const [a,b] of [["2.0","2.0beta"],["1.0","1.0rc1"],["2.9","v2.1"]]) assert.ok(compareVersions(a,b)>0);
 const [g]=groupVersions(["A/Coat/","B/coat"].map(path=>({path,id:"1",version:""})));
 assert.ok(g.collision);
});
