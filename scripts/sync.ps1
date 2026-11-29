param(
  [switch]$Restore,
  [switch]$SkipCheck,
  [switch]$SwitchLayout
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
$HerdrHome = Join-Path $env:USERPROFILE ".config\herdr-app"
$HerdrAppExe = Join-Path $env:LOCALAPPDATA "Programs\herdr-app\herdr-app.exe"
$BackupDir = Join-Path $RepoRoot "backups"
$KeysPath = Join-Path $HerdrHome "keys.json"
$KeysBackupPath = Join-Path $BackupDir "keys.backup.json"

if (-not (Test-Path $HerdrHome)) {
  throw "Herdr config directory not found: $HerdrHome"
}

if ($Restore) {
  Write-Host "Restoring Herdr to default layout and keys..." -ForegroundColor Yellow
  if (Test-Path $KeysBackupPath) {
    Copy-Item $KeysBackupPath $KeysPath -Force
    Write-Host "Restored keys.json from $KeysBackupPath"
  }
  if (Test-Path $HerdrAppExe) {
    $out = & $HerdrAppExe do layout.switch --name main 2>&1 | Out-String
    Write-Host $out
  }
  exit 0
}

# 1. Backup keys.json once
New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null
if ((Test-Path $KeysPath) -and -not (Test-Path $KeysBackupPath)) {
  Copy-Item $KeysPath $KeysBackupPath
  Write-Host "Backed up original keys.json to $KeysBackupPath" -ForegroundColor Cyan
}

# 2. Deploy layout files
$DestLayouts = Join-Path $HerdrHome "layouts"
New-Item -ItemType Directory -Force -Path $DestLayouts | Out-Null
Copy-Item (Join-Path $RepoRoot "src\layouts\herdr-plus.json") $DestLayouts -Force
Copy-Item (Join-Path $RepoRoot "src\layouts\herdr-plus.svg") $DestLayouts -Force
Write-Host "Synced layout: herdr-plus.json + herdr-plus.svg" -ForegroundColor Green

# 3. Deploy each plus-* mod with its own isolated copy of shared/*.js and assets/*.svg
$SrcMods = Join-Path $RepoRoot "src\mods"
$SrcShared = Join-Path $RepoRoot "src\shared"
$SrcAssets = Join-Path $RepoRoot "src\assets"
$DestMods = Join-Path $HerdrHome "mods"
New-Item -ItemType Directory -Force -Path $DestMods | Out-Null

$modDirs = Get-ChildItem -Path $SrcMods -Directory
foreach ($mod in $modDirs) {
  $targetMod = Join-Path $DestMods $mod.Name
  New-Item -ItemType Directory -Force -Path $targetMod | Out-Null

  # Copy mod files
  Get-ChildItem -Path $mod.FullName -File | ForEach-Object {
    Copy-Item $_.FullName $targetMod -Force
  }

  # Copy shared modules into mod/shared
  $modShared = Join-Path $targetMod "shared"
  New-Item -ItemType Directory -Force -Path $modShared | Out-Null
  Get-ChildItem -Path $SrcShared -Filter "*.js" -File | ForEach-Object {
    Copy-Item $_.FullName $modShared -Force
  }

  # Copy SVG assets into mod/assets
  $modAssets = Join-Path $targetMod "assets"
  New-Item -ItemType Directory -Force -Path $modAssets | Out-Null
  Get-ChildItem -Path $SrcAssets -Filter "*.svg" -File | ForEach-Object {
    Copy-Item $_.FullName $modAssets -Force
  }

  Write-Host "Synced mod: $($mod.Name)" -ForegroundColor Green
}

# 4. Safely patch keys.json for herdr-plus shortcuts (preserving all user keys)
if (Test-Path $KeysPath) {
  $keysJson = Get-Content $KeysPath -Raw | ConvertFrom-Json
  if (-not $keysJson.global) {
    $keysJson | Add-Member -MemberType NoteProperty -Name "global" -Value ([pscustomobject]@{})
  }
  $keysJson.global | Add-Member -MemberType NoteProperty -Name "ctrl-shift-n" -Value "mod.open:plus-space-new" -Force
  $keysJson.global | Add-Member -MemberType NoteProperty -Name "ctrl-shift-k" -Value "mod.open:plus-picker" -Force
  $keysJson.global | Add-Member -MemberType NoteProperty -Name "ctrl-shift-p" -Value "mod.open:plus-palette" -Force
  $keysJson.global | Add-Member -MemberType NoteProperty -Name "ctrl-," -Value "mod.open:plus-settings" -Force
  $keysJson.global | Add-Member -MemberType NoteProperty -Name "ctrl-?" -Value "mod.open:plus-help" -Force
  $keysJson.global | Add-Member -MemberType NoteProperty -Name "ctrl-shift-/" -Value "mod.open:plus-help" -Force
  $keysJson.global | Add-Member -MemberType NoteProperty -Name "ctrl-shift-?" -Value "mod.open:plus-help" -Force
  $gitTabBinding = [pscustomobject]@{
    command = "tab.new"
    args = [pscustomobject]@{
      name = "Git"
      mod = "plus-diff"
    }
  }
  $keysJson.global | Add-Member -MemberType NoteProperty -Name "ctrl-shift-d" -Value $gitTabBinding -Force
  $keysJson.global | Add-Member -MemberType NoteProperty -Name "ctrl-shift-g" -Value $gitTabBinding -Force
  $jsonOut = $keysJson | ConvertTo-Json -Depth 10
  [System.IO.File]::WriteAllText($KeysPath, $jsonOut, [System.Text.UTF8Encoding]::new($false))
  Write-Host "Updated keys.json (ctrl-shift-p/n/k, ctrl-,, ctrl-?, ctrl-shift-d/g)" -ForegroundColor Cyan
}

# 5. Run herdr-app check on all deployed plus-* mods
if (-not $SkipCheck) {
  if (-not (Test-Path $HerdrAppExe)) {
    throw "herdr-app.exe not found at $HerdrAppExe"
  }
  $failed = $false
  foreach ($mod in $modDirs) {
    $targetMod = Join-Path $DestMods $mod.Name
    $checkOut = & $HerdrAppExe check $targetMod 2>&1 | Out-String
    if ($LASTEXITCODE -ne 0) {
      Write-Host "[FAIL] check $($mod.Name):" -ForegroundColor Red
      Write-Host $checkOut
      $failed = $true
    } else {
      $trimOut = $checkOut.Trim()
      if ($trimOut) {
        Write-Host "[PASS] check $($mod.Name): $trimOut" -ForegroundColor Green
      } else {
        Write-Host "[PASS] check $($mod.Name)" -ForegroundColor Green
      }
    }
  }
  if ($failed) {
    throw "One or more mods failed herdr-app check."
  }
}

if ($SwitchLayout -and (Test-Path $HerdrAppExe)) {
  $switchOut = & $HerdrAppExe do layout.switch --name herdr-plus 2>&1 | Out-String
  Write-Host "Switched layout -> herdr-plus: $switchOut" -ForegroundColor Cyan
}
