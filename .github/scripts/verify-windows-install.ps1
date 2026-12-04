param(
  [Parameter(Mandatory = $true)]
  [string]$InstallerPath,

  [string]$PackageJsonPath = (Join-Path $PSScriptRoot '..\..\app\package.json')
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true

if (!(Test-Path -LiteralPath $InstallerPath -PathType Leaf)) {
  throw "Installer not found: $InstallerPath"
}
$installer = Get-Item -LiteralPath $InstallerPath

if (!(Test-Path -LiteralPath $PackageJsonPath -PathType Leaf)) {
  throw "package.json not found: $PackageJsonPath"
}
$pkg = Get-Content -LiteralPath $PackageJsonPath -Raw | ConvertFrom-Json
$expectedVersion = $pkg.version
if (!$expectedVersion) {
  throw "Could not read version from $PackageJsonPath"
}

Write-Host "Installing $($installer.FullName) silently into default location..."
$proc = Start-Process -FilePath $installer.FullName -ArgumentList '/S' -Wait -PassThru
if ($proc.ExitCode -ne 0) {
  throw "Installer exited with $($proc.ExitCode)"
}

$uninstallPaths = @(
  'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*'
  'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*'
  'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*'
)
$uninstallEntry = Get-ItemProperty -Path $uninstallPaths -ErrorAction SilentlyContinue |
  Where-Object { $_.DisplayName -like 'Scriptorium*' } |
  Select-Object -First 1
if (!$uninstallEntry) {
  throw 'Uninstall registry entry matching DisplayName "Scriptorium*" not found in HKCU or HKLM'
}

$installDir = $null
if ($uninstallEntry.InstallLocation) {
  $installDir = $uninstallEntry.InstallLocation.Trim().Trim('"').TrimEnd('\')
} elseif ($uninstallEntry.UninstallString) {
  $rawUninst = $uninstallEntry.UninstallString.Trim()
  if ($rawUninst -match '^"([^"]+)"') {
    $installDir = Split-Path -Parent $Matches[1]
  } else {
    $installDir = Split-Path -Parent ($rawUninst -split '\s+', 2)[0]
  }
}
if (!$installDir -or !(Test-Path -LiteralPath $installDir -PathType Container)) {
  throw "Install directory from uninstall registry entry ('$($uninstallEntry.PSPath)') is missing or does not exist: '$installDir'"
}
Write-Host "Found install directory from registry: $installDir"

$requiredFiles = @(
  'Scriptorium.exe'
  'Uninstall Scriptorium.exe'
  'resources\app.asar'
  'resources\app.asar.unpacked\node_modules\@anthropic-ai\claude-agent-sdk-win32-x64\claude.exe'
)
foreach ($file in $requiredFiles) {
  $fullPath = Join-Path $installDir $file
  if (!(Test-Path -LiteralPath $fullPath -PathType Leaf)) {
    throw "Missing installed file: $fullPath"
  }
}

$expectedExe = [System.IO.Path]::GetFullPath((Join-Path $installDir 'Scriptorium.exe'))

$wsh = New-Object -ComObject WScript.Shell

$desktopDirs = @(
  [Environment]::GetFolderPath('DesktopDirectory')
  [Environment]::GetFolderPath('CommonDesktopDirectory')
) | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Container) }

$desktopShortcut = foreach ($dir in $desktopDirs) {
  $candidate = Join-Path $dir 'Scriptorium.lnk'
  if (Test-Path -LiteralPath $candidate -PathType Leaf) {
    Get-Item -LiteralPath $candidate
    break
  }
}
if (!$desktopShortcut) {
  throw "Desktop shortcut 'Scriptorium.lnk' not found in: $($desktopDirs -join ', ')"
}

$startMenuDirs = @(
  [Environment]::GetFolderPath('StartMenu')
  [Environment]::GetFolderPath('CommonStartMenu')
) | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Container) }

$startMenuShortcut = foreach ($dir in $startMenuDirs) {
  $found = Get-ChildItem -LiteralPath $dir -Recurse -File -Filter 'Scriptorium.lnk' -ErrorAction SilentlyContinue |
    Select-Object -First 1
  if ($found) {
    $found
    break
  }
}
if (!$startMenuShortcut) {
  throw "Start Menu shortcut 'Scriptorium.lnk' not found in: $($startMenuDirs -join ', ')"
}

foreach ($check in @(
  @{ Label = 'Desktop'; File = $desktopShortcut }
  @{ Label = 'Start Menu'; File = $startMenuShortcut }
)) {
  $lnk = $wsh.CreateShortcut($check.File.FullName)
  $target = if ($lnk.TargetPath) { [System.IO.Path]::GetFullPath($lnk.TargetPath) } else { '' }
  if (![string]::Equals($target, $expectedExe, [System.StringComparison]::OrdinalIgnoreCase)) {
    throw "$($check.Label) shortcut '$($check.File.FullName)' points to '$target', expected '$expectedExe'"
  }
  Write-Host "Verified $($check.Label) shortcut: $($check.File.FullName) -> $target"
}

$versionInfo = (Get-Item -LiteralPath $expectedExe).VersionInfo
$expectedCandidates = @($expectedVersion)
if ($expectedVersion -match '^\d+\.\d+\.\d+$') {
  $expectedCandidates += "$expectedVersion.0"
}
$productVersion = if ($versionInfo.ProductVersion) { $versionInfo.ProductVersion.Trim() } else { '' }
$fileVersion = if ($versionInfo.FileVersion) { $versionInfo.FileVersion.Trim() } else { '' }
if (($expectedCandidates -notcontains $productVersion) -and ($expectedCandidates -notcontains $fileVersion)) {
  throw "Scriptorium.exe version mismatch: expected '$expectedVersion', got ProductVersion='$productVersion' FileVersion='$fileVersion'"
}
Write-Host "Verified Scriptorium.exe version: ProductVersion='$productVersion', FileVersion='$fileVersion' (expected '$expectedVersion')"

$deadline = (Get-Date).AddSeconds(10)
while ((Get-Process -Name Scriptorium -ErrorAction SilentlyContinue) -and (Get-Date) -lt $deadline) {
  Start-Sleep -Milliseconds 250
}

$uninst = Join-Path $installDir 'Uninstall Scriptorium.exe'
Write-Host "Uninstalling silently via $uninst..."
$uproc = Start-Process -FilePath $uninst -ArgumentList '/S', "_?=$installDir" -Wait -PassThru
if ($uproc.ExitCode -ne 0) {
  throw "Uninstaller exited with $($uproc.ExitCode)"
}
if (Test-Path -LiteralPath $expectedExe) {
  throw "Scriptorium.exe survived uninstall at $expectedExe"
}
Write-Host 'Verified silent uninstall removed Scriptorium.exe'
