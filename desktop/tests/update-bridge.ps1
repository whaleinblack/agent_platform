# Checks that an update can replace the bundled service while an agent client is still running its Node.js runtime.
# Run after Package.ps1. Uses a copy of the package in desktop\obj only.
$ErrorActionPreference = 'Stop'
$desktop = Split-Path $PSScriptRoot
$zip = Get-ChildItem (Join-Path $desktop 'dist') -Filter 'AgentDesk-*-Portable.zip' | Sort-Object LastWriteTime | Select-Object -Last 1
$version = $zip.Name -replace '^AgentDesk-(.+)-Portable\.zip$', '$1'
$root = Join-Path $desktop 'obj\update-test'
if (Test-Path $root) { Remove-Item -Recurse -Force $root }
Expand-Archive $zip.FullName $root
[void][Reflection.Assembly]::Load([IO.File]::ReadAllBytes((Join-Path $desktop 'bin\Package\AgentDesk.Updater.exe')))
$node = Join-Path $root 'bridge\node.exe'
$wanted = (Get-FileHash $node).Hash
# An "older" runtime: same program with one extra byte, currently running.
$stream = [IO.File]::Open($node, 'Append'); $stream.WriteByte(0); $stream.Dispose()
Set-Content (Join-Path $root 'bridge\mcp.mjs') '// old'
$running = Start-Process $node -ArgumentList '-e', '"setTimeout(()=>{},60000)"' -PassThru -WindowStyle Hidden
$failed = 0
function Check([bool]$ok, [string]$name) { if ($ok) { "ok   $name" } else { $script:failed++; "FAIL $name" } }
try {
  Start-Sleep 1
  $session = Join-Path $root '.updates\test'
  New-Item -ItemType Directory -Force $session | Out-Null
  $plan = [AgentDesk.Core.UpdateFiles]::Prepare($zip.FullName, $session, $root, $version)
  Check ($plan.Files -contains 'bridge/lib/agent-hub.mjs') 'the plan includes the service files'
  [AgentDesk.Core.UpdateFiles]::Apply($plan)
  Check ((Get-FileHash $node).Hash -eq $wanted) 'the running runtime is replaced'
  Check ((Get-Content (Join-Path $root 'bridge\mcp.mjs') -TotalCount 1) -like '#!*') 'the service files are replaced'
  Check (-not $running.HasExited) 'the running client was not interrupted'
  foreach ($bad in 'bridge/../AgentDesk.exe', 'bridge/evil.exe', 'bridge/lib/sub/a.mjs', 'other/a.mjs') { Check (-not [AgentDesk.Core.UpdateFiles]::Allowed($bad)) "refuses $bad" }
  $junction = Join-Path $desktop 'obj\update-test-link'
  cmd /c mklink /J "$junction" "$root" | Out-Null
  $refused = $false; try { [AgentDesk.Core.UpdateFiles]::CheckNoLinks($junction) } catch { $refused = $true }
  cmd /c rmdir "$junction"
  Check $refused 'a junction is still refused'
  Stop-Process -Id $running.Id -Force; $running.WaitForExit()
  [AgentDesk.Core.UpdateFiles]::RemoveOldCopies($root)
  Check (@(Get-ChildItem (Join-Path $root 'bridge') -Filter '*.old-*').Count -eq 0) 'the old copy is removed afterwards'
}
finally { if (-not $running.HasExited) { Stop-Process -Id $running.Id -Force } }
Remove-Item -Recurse -Force $root
if ($failed) { exit 1 } else { 'All checks passed' }
