<#
.SYNOPSIS
  Idempotent Windows PowerShell installer for the bedrock-bb Agent Skill.
  Performs real directory copies (no symlink privilege or Developer Mode required).
.EXAMPLE
  .\skills\install-skill.ps1
  .\skills\install-skill.ps1 -Claude -Force
#>
param(
  [switch]$Agents,
  [switch]$Claude,
  [switch]$Force
)

$ErrorActionPreference = 'Stop'
$Src = Join-Path $PSScriptRoot 'bedrock-bb'
if (-not (Test-Path (Join-Path $Src 'SKILL.md'))) {
  throw "Canonical skill missing at $Src\SKILL.md"
}

if (-not $Agents -and -not $Claude) {
  $Agents = $true
  $Claude = $true
}

function Get-TreeHash {
  param([string]$Root)
  $files = Get-ChildItem -Path $Root -Recurse -File | Sort-Object FullName
  $entries = foreach ($f in $files) {
    $rel = $f.FullName.Substring($Root.Length).TrimStart('\', '/') -replace '\\', '/'
    $hash = (Get-FileHash -Path $f.FullName -Algorithm SHA256).Hash
    "${rel}:${hash}"
  }
  return ($entries -join "`n")
}

function Install-SkillCopy {
  param([string]$Dest)
  $Parent = Split-Path -Path $Dest -Parent
  New-Item -ItemType Directory -Force -Path $Parent | Out-Null

  if (Test-Path $Dest) {
    $same = $false
    if ((Get-Item $Dest).PSIsContainer) {
      $same = (Get-TreeHash $Src) -eq (Get-TreeHash $Dest)
    }
    if ($same) {
      Write-Output "Already up to date: $Dest"
      return
    }
    if (-not $Force) {
      throw "Refusing to overwrite differing existing skill at $Dest (re-run with -Force)."
    }
    Remove-Item -Path $Dest -Recurse -Force
  }

  Copy-Item -Path $Src -Destination $Dest -Recurse
  Write-Output "Installed: $Dest"
}

if ($Agents) {
  Install-SkillCopy (Join-Path $env:USERPROFILE '.agents\skills\bedrock-bb')
}
if ($Claude) {
  Install-SkillCopy (Join-Path $env:USERPROFILE '.claude\skills\bedrock-bb')
}
