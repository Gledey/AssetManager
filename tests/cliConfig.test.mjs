import test from "node:test";
import assert from "node:assert/strict";
import { cliConfig } from "../src/core/cliConfig.ts";

test("desktop copy pins read-only MCP to the selected library and keeps paths as arguments", () => {
  const cli = "C:\\My apps\\assetctl.exe";
  const root = "E:/资源/Author's $work; 1";
  const { mcp, powershell } = cliConfig(cli, root);
  assert.deepEqual(JSON.parse(mcp), {
    mcpServers: { assetmanager: { command: cli, args: ["mcp", "--root", root] } },
  });
  assert.equal(powershell, "& 'C:\\My apps\\assetctl.exe' --root 'E:/资源/Author''s $work; 1' stats");
  assert.equal(JSON.parse(cliConfig(cli, "D:/new").mcp).mcpServers.assetmanager.args.at(-1), "D:/new");
  assert.equal(JSON.parse(mcp).mcpServers.assetmanager.args.at(-1), root);
});

test("unavailable companion does not produce an unqualified PATH command", () => {
  assert.equal(cliConfig(undefined, "E:/Assets"), null);
  assert.equal(cliConfig("D:/assetctl.exe", ""), null);
});
