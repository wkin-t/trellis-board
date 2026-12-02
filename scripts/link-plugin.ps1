<#
.SYNOPSIS
  Convenience wrapper for installing Trellis Board into ~/.gemini/config/plugins/trellis-board.
  Delegates to scripts/install-plugin.mjs (copies self-contained bundle rather than
  creating a Windows Junction, because Antigravity's plugin scanner skips ReparsePoints).
#>
$ErrorActionPreference = "Stop"
$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
node (Join-Path $RepoRoot "scripts\install-plugin.mjs")
