import test from "node:test";
import assert from "node:assert/strict";
import { libraryPlan, adoptionRows } from "../src/extensions/booth-adopt/libraryPlan.ts";

test("one decision per product, no implicit registration of existing or uncertain items", () => {
  const entries = ["12345","12345","23456","34567",null].map((folder_id,i)=>({folder_id,rel_path:String(i),is_dir:true}));
  const matches = entries.map(({folder_id:id})=>[{id:id??"45678",title:"coat",shop:"test",confident:!!id && id!=="34567"}]);
  const groups = libraryPlan(entries,matches,new Set(["23456"]));
  assert.equal(groups.length,4);
  assert.deepEqual(adoptionRows(groups).map(r=>r.path),["0","1"]);
  assert.equal(adoptionRows(groups,new Set(["23456"])).length,3);
  assert.equal(adoptionRows(libraryPlan(entries,[],new Set())).length,0);
});
