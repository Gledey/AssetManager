// Quote literal Windows paths, including the typographic apostrophes PowerShell recognizes.
function literal(text: string) {
  return "'" + text.replace(/['\u2018-\u201b]/g, "''") + "'";
}

export function cliConfig(exe: string | undefined, root: string, purchases?: string) {
  if (!exe || !root) return null;
  return {
    mcp: JSON.stringify({ mcpServers: {
      assetmanager: { command: exe, args: ["mcp", "--root", root, ...(purchases ? ["--purchases", purchases] : [])] },
    } }, null, 2),
    powershell: "& " + literal(exe) + " --root " + literal(root) + " stats",
  };
}
