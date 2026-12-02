<#
.SYNOPSIS
  Safely remove the Directory Junction at ~/.gemini/config/plugins/trellis-board without touching source files.
#>
[CmdletBinding()]
param(
  [string]$PluginName = "trellis-board"
)

$ErrorActionPreference = "Stop"
$TargetPath = Join-Path $env:USERPROFILE ".gemini\config\plugins\$PluginName"

if (-not (Test-Path $TargetPath)) {
  Write-Host "[unlink:plugin] Nothing to remove at $TargetPath"
  exit 0
}

$item = Get-Item $TargetPath -Force
if (-not ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
  throw "Refusing to remove non-junction directory: $TargetPath"
}

[System.IO.Directory]::Delete($TargetPath, $false)
Write-Host "[unlink:plugin] Removed junction $TargetPath (source files untouched)."
