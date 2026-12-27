import test from "node:test";
import assert from "node:assert/strict";
import { addParentClue } from "../src/extensions/booth-batch/folderClues.ts";

test("version-only files use the immediate product folder inside the selected root", () => {
  const clues = {names:["v2.zip"],ids:["42"]};
  const extra = addParentClue(clues, "D:\\Shop\\SnowDress\\v2.zip", "D:\\Shop");
  assert.deepEqual(extra, {names:["v2.zip","SnowDress"],ids:["42"]});
  for (const path of ["D:/Shop/v2.zip", "D:/Shop2/Dress/v2.zip", "D:/Shop/Dress/Hat_v2.zip"])
    assert.equal(addParentClue(clues, path, "D:/Shop"), clues);
});
