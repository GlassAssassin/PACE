# Creates the PACE shortcut on the desktop and in the Start menu (pnpm shortcut).
# The shortcut runs the launcher with the project's own Node 24, minimized, so no console window stays open.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$node = Join-Path $root '.tools\node\node.exe'
if (-not (Test-Path $node)) { $node = (Get-Command node -ErrorAction Stop).Source }
$launcher = Join-Path $root 'apps\launcher\launch.mjs'
$icon = Join-Path $root 'apps\launcher\pace.ico'
if (-not (Test-Path $icon)) { & (Join-Path $root 'scripts\make-icons.ps1') | Out-Null }

$shell = New-Object -ComObject WScript.Shell
$targets = @(
  (Join-Path ([Environment]::GetFolderPath('Desktop')) 'PACE.lnk'),
  (Join-Path ([Environment]::GetFolderPath('Programs')) 'PACE.lnk')
)
foreach ($path in $targets) {
  $lnk = $shell.CreateShortcut($path)
  $lnk.TargetPath = $node
  $lnk.Arguments = '"' + $launcher + '"'
  $lnk.WorkingDirectory = $root
  $lnk.IconLocation = "$icon,0"
  $lnk.WindowStyle = 7
  $lnk.Description = 'PACE: a local AI tutor'
  $lnk.Save()
  Write-Output "Shortcut created: $path"
}
