# Package the current desktop variant before the next build replaces its binary.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$Archive)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$files = [ordered]@{
    "AssetManager.exe" = "src-tauri/target/release/asset-manager.exe"
    "assetctl.exe" = "cli/target/release/assetctl.exe"
    "mcp.example.json" = "cli/mcp.example.json"
    "docs/CLI.md" = "docs/CLI.md"
    "docs/BOOTH_BATCH.md" = "docs/BOOTH_BATCH.md"
    "docs/BOOTH_INDEX.md" = "docs/BOOTH_INDEX.md"
    "docs/DEVELOPMENT.md" = "docs/DEVELOPMENT.md"
    "docs/SCRIPTS.md" = "docs/SCRIPTS.md"
    "docs/MODULARIZATION.md" = "docs/MODULARIZATION.md"
    "README.md" = "README.md"
    "LICENSE" = "LICENSE"
    "THIRD_PARTY_LICENSES.md" = "THIRD_PARTY_LICENSES.md"
}
# Use an explicit list. Never package portable data, snapshots or undo logs.
foreach ($source in $files.Values) {
    $inputFile = Get-Item -LiteralPath (Join-Path $root $source)
    if ($inputFile.PSIsContainer -or !$inputFile.Length) { throw "Empty input $source" }
}
$dest = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Archive)
$zip = [System.IO.Compression.ZipFile]::Open($dest, "Create")
try {
    foreach ($entry in $files.GetEnumerator()) {
        $source = Join-Path $root $entry.Value
        [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $source, $entry.Key) | Out-Null
    }
} finally {
    $zip.Dispose()
}
$zip = [System.IO.Compression.ZipFile]::OpenRead($dest)
try {
    if ($zip.Entries.Count -ne $files.Count) { throw "Unexpected ZIP contents" }
    foreach ($entry in $files.GetEnumerator()) {
        $source = Get-Item -LiteralPath (Join-Path $root $entry.Value)
        $packed = $zip.GetEntry($entry.Key)
        if (!$packed -or $packed.Length -ne $source.Length) { throw "Invalid ZIP entry $($entry.Key)" }
    }
} finally {
    $zip.Dispose()
}
