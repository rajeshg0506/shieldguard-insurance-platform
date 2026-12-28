# Creates a clean source archive from HEAD using `git archive`, so untracked files
# (.env, backups/, private_uploads/, uploads/, node_modules/) can NEVER enter the zip.
# Usage: .\backend\scripts\export-clean-zip.ps1 [-OutputPath ..\shieldguard-clean.zip]
param(
  [string]$OutputPath = ""
)

$ErrorActionPreference = "Stop"
$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot "..\..")
if (-not $OutputPath) {
  $Stamp = Get-Date -Format "yyyyMMdd-HHmmss"
  $OutputPath = Join-Path (Split-Path $RepoRoot -Parent) "shieldguard-clean-$Stamp.zip"
}

Write-Host "Running secret scan before exporting zip..."
node (Join-Path $RepoRoot "backend\scripts\secret-scan.js")
if ($LASTEXITCODE -ne 0) {
  throw "Secret scan failed. Aborting zip export."
}

git -C $RepoRoot archive --format=zip --output $OutputPath HEAD
if ($LASTEXITCODE -ne 0) {
  throw "git archive failed."
}

Write-Host "Created clean source zip: $OutputPath"
Write-Host "NOTE: Only git-tracked files at HEAD are included (.env, backups/, private_uploads/, and node_modules/ are excluded)."
