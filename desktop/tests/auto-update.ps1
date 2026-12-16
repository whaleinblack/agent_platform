# Automatic updates from end to end: an old version downloads the packaged one by itself, waits while an agent works on
# this computer, replaces its files and starts again. A damaged package leaves the old version running.
# Uses a copy in desktop\obj, its own data folder and a local update server. Run after Package.ps1:
#   powershell -ExecutionPolicy Bypass -File desktop\tests\auto-update.ps1
$ErrorActionPreference = 'Stop'
$desktop = Split-Path $PSScriptRoot
$zip = Get-ChildItem (Join-Path $desktop 'dist') -Filter 'AgentDesk-*-Portable.zip' | Sort-Object LastWriteTime | Select-Object -Last 1
$version = $zip.Name -replace '^AgentDesk-(.+)-Portable\.zip$', '$1'
& (Join-Path $desktop 'Build.ps1') -Configuration OldVersion | Out-Null
$work = Join-Path $desktop 'obj\auto-update'; if (Test-Path $work) { Remove-Item -Recurse -Force $work }
$root = Join-Path $work 'app'; $data = Join-Path $work 'data'; $feed = Join-Path $work 'feed'
New-Item -ItemType Directory -Force $root, $data, $feed | Out-Null
$script:failed = 0
function Check([bool]$ok, [string]$name) { if ($ok) { "ok   $name" } else { $script:failed++; "FAIL $name" } }
function Wait-Until([scriptblock]$check, [string]$what, [int]$seconds = 60) {
  $deadline = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $deadline) { try { $value = & $check; if ($value) { return $value } } catch { }; Start-Sleep -Milliseconds 250 }
  throw "Timed out waiting for: $what"
}
function Apps { @(Get-CimInstance Win32_Process -Filter "Name='AgentDesk.exe'" | Where-Object { $_.ExecutablePath -eq (Join-Path $root 'AgentDesk.exe') }) }
function Version-Now { (Get-Item (Join-Path $root 'AgentDesk.exe')).VersionInfo.FileVersion }
$utf8 = New-Object Text.UTF8Encoding $false
[IO.File]::WriteAllText((Join-Path $work 'feed.mjs'), @'
import http from 'node:http';import {readFile} from 'node:fs/promises';import path from 'node:path';
const folder=process.argv[2],server=http.createServer(async(req,res)=>{try{res.end(await readFile(path.join(folder,path.basename(req.url))));}catch{res.statusCode=404;res.end();}});
server.listen(0,'127.0.0.1',()=>console.log(server.address().port));
'@, $utf8)
# Stands in for the local service and reports the agents that agents.json lists; the update replaces it.
$stub = @'
import http from 'node:http';import {readFileSync,writeFileSync} from 'node:fs';import path from 'node:path';
const data=process.env.AGENT_BRIDGE_DATA,server=http.createServer((req,res)=>res.end(JSON.stringify({running:true,version:'0.0.1',agents:JSON.parse(readFileSync(path.join(data,'agents-now.json'),'utf8')),outbox:0})));
server.listen(0,'127.0.0.1',()=>{writeFileSync(path.join(data,'bridge.json'),JSON.stringify({token:'x'.repeat(43)}));writeFileSync(path.join(data,'runtime.json'),JSON.stringify({port:server.address().port}));});
process.stdin.on('end',()=>process.exit(0));process.stdin.resume();
'@
function Reset-App {
  Get-ChildItem $root, $data -Force | Remove-Item -Recurse -Force
  Expand-Archive $zip.FullName $root
  foreach ($file in 'AgentDesk.exe', 'AgentDesk.Updater.exe') { Copy-Item (Join-Path $desktop "bin\OldVersion\$file") $root -Force }
  [IO.File]::WriteAllText((Join-Path $root 'bridge\mcp.mjs'), $stub, $utf8)
  New-Item -ItemType Directory -Force (Join-Path $data 'bridge') | Out-Null
  [IO.File]::WriteAllText((Join-Path $data 'settings.json'), '{"theme":"dark","language":"en","baseUrl":"http://127.0.0.1:9/agents"}', $utf8)
}
function Set-Agents([string]$json) { [IO.File]::WriteAllText((Join-Path $data 'bridge\agents-now.json'), $json, $utf8) }
function Publish([string]$sha) {
  Copy-Item $zip.FullName $feed -Force
  [IO.File]::WriteAllText((Join-Path $feed 'version.json'), (@{ version = $version; downloadUrl = "http://127.0.0.1:$port/$($zip.Name)"; notes = 'Test'; sha256 = $sha } | ConvertTo-Json), $utf8)
}
function Start-Old { Start-Process (Join-Path $root 'AgentDesk.exe') -ArgumentList '--minimized', '--bridge-port', '48996' | Out-Null }
function Stop-Apps { foreach ($app in Apps) { Stop-Process -Id $app.ProcessId -Force -ErrorAction SilentlyContinue }; Start-Sleep 2 }
$node = (Get-Command node.exe).Source
$start = New-Object Diagnostics.ProcessStartInfo $node, "`"$(Join-Path $work 'feed.mjs')`" `"$feed`""; $start.UseShellExecute = $false; $start.CreateNoWindow = $true; $start.RedirectStandardOutput = $true
$server = [Diagnostics.Process]::Start($start)
try {
  $port = $server.StandardOutput.ReadLine()
  $env:AGENTDESK_DATA = $data; $env:AGENTDESK_UPDATE_SOURCE = "http://127.0.0.1:$port/version.json"
  $sha = (Get-FileHash $zip.FullName -Algorithm SHA256).Hash

  Reset-App; Set-Agents '[{"agentId":"a","status":"working"}]'; Publish $sha
  Check ((Version-Now) -eq '0.0.1') 'the old version is installed'
  Start-Old
  Wait-Until { Get-ChildItem (Join-Path $root '.updates') -Filter plan.json -Recurse -ErrorAction SilentlyContinue } 'download' | Out-Null
  'ok   the new version is downloaded and checked in the background'
  Start-Sleep 12
  Check ((Version-Now) -eq '0.0.1' -and @(Apps).Count -eq 1) 'nothing is replaced while an agent works'
  $old = @(Apps)[0].ProcessId
  Set-Agents '[{"agentId":"a","status":"idle"}]'
  Wait-Until { (Version-Now) -eq $version } 'installation' | Out-Null
  $new = Wait-Until { Apps | Where-Object { $_.ProcessId -ne $old } } 'restart'
  Check ($true) "version $version is installed once the agent is idle, and starts again"
  Check ($new.CommandLine -match '--minimized') 'a hidden window stays hidden'
  Check ((Get-Content (Join-Path $root 'bridge\mcp.mjs') -TotalCount 1) -like '#!*') 'the local service is updated with it'
  Wait-Until { (Get-Content (Join-Path $data 'settings.json') -Raw) -match '"updateTried":""' } 'confirmation by the new version' | Out-Null
  'ok   the new version confirms the update and keeps the settings'
  Check ((Get-Content (Join-Path $data 'settings.json') -Raw) -match '127\.0\.0\.1:9') 'the user settings are unchanged'
  Stop-Apps

  # A package that does not match its checksum is never installed.
  Reset-App; Set-Agents '[]'; Publish ('0' * 64); Start-Old
  Start-Sleep 18
  Check ((Version-Now) -eq '0.0.1' -and @(Apps).Count -eq 1) 'a damaged package changes nothing and the old version keeps running'
  Stop-Apps

  # A file that cannot be replaced: everything is restored and the old version opens again, without a message box.
  Reset-App; Set-Agents '[]'; Publish $sha
  $lock = [IO.File]::Open((Join-Path $root 'THIRD_PARTY_NOTICES.txt'), 'Open', 'Read', 'None')
  try {
    Add-Content (Join-Path $root 'README.txt') 'old'
    Start-Old; $first = @(Wait-Until { Apps } 'start')[0].ProcessId
    Wait-Until { Get-ChildItem (Join-Path $root '.updates') -Filter result.txt -Recurse -ErrorAction SilentlyContinue | Where-Object { (Get-Content $_.FullName -Raw) -match 'previous version was restored' } } 'rollback' 120 | Out-Null
    $again = Wait-Until { Apps | Where-Object { $_.ProcessId -ne $first } } 'old version again'
    Check ((Version-Now) -eq '0.0.1' -and $again) 'after a failure the old version is restored and running'
    Start-Sleep 12
    Check (@(Apps).Count -eq 1 -and @(Apps)[0].ProcessId -eq $again.ProcessId) 'the same version is not tried again and again'
  }
  finally { $lock.Dispose() }
}
catch { $script:failed++; "FAIL $($_.Exception.Message)"; $_.ScriptStackTrace }
finally {
  Stop-Apps; if (-not $server.HasExited) { Stop-Process -Id $server.Id -Force }
  Remove-Item Env:AGENTDESK_DATA, Env:AGENTDESK_UPDATE_SOURCE -ErrorAction SilentlyContinue
}
if ($script:failed) { "$script:failed check(s) failed"; exit 1 }
Remove-Item -Recurse -Force $work
'All checks passed'
