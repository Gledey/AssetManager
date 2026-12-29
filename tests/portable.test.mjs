import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("each desktop ZIP goes through the same CLI-inclusive packager", () => {
  const workflow = readFileSync(new URL("../.github/workflows/release.yml", import.meta.url), "utf8");
  const variants = workflow.slice(workflow.indexOf("foreach ($variant"), workflow.indexOf("$packages ="));
  assert.match(variants, /package-portable\.ps1 -Archive \$zip/);
  assert.doesNotMatch(workflow, /release-dist\/assetctl-|Upload CLI/);
  assert.match(workflow, /\$packages.Count -ne 3/);
  const script = readFileSync(new URL("../scripts/package-portable.ps1", import.meta.url), "utf8");
  for (const file of ["AssetManager.exe", "assetctl.exe", "CLI.md", "mcp.example.json"]) {
    assert.ok(script.includes(file), file);
  }
});
