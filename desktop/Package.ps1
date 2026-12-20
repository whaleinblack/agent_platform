# Builds and packages the desktop client for the official update channel:
#   dist\AgentDesk-<version>-Portable.zip  (program files, the local service in bridge\ and its Node.js runtime;
#                                            settings and credentials stay in the user profile)
#   dist\version.json                       ({version, downloadUrl, notes, sha256}, same format as the soundboard)
# deploy/publish-client.py puts both into https://chufa.wang/agents/downloads/, where the web page and the app find them.
param([string]$Notes = '', [string]$Node = (Get-Command node.exe).Source)
$ErrorActionPreference = 'Stop'
& (Join-Path $PSScriptRoot 'Build.ps1')
$bin = Join-Path $PSScriptRoot 'bin\Package'
$version = (Get-Item (Join-Path $bin 'AgentDesk.exe')).VersionInfo.FileVersion
$dist = Join-Path $PSScriptRoot 'dist'
$stage = Join-Path $dist "stage-$version"
if (Test-Path $stage) { Remove-Item -Recurse -Force $stage }
New-Item -ItemType Directory -Force $stage | Out-Null
foreach ($file in 'AgentDesk.exe', 'AgentDesk.Updater.exe') { Copy-Item (Join-Path $bin $file) $stage }
Copy-Item (Join-Path $PSScriptRoot 'README.txt') $stage
Copy-Item (Join-Path $PSScriptRoot 'LET_AI_README.md') $stage
Copy-Item (Join-Path (Split-Path $PSScriptRoot) 'THIRD_PARTY_NOTICES.md') (Join-Path $stage 'THIRD_PARTY_NOTICES.txt')
# The local service runs from the same sources as the repository, on a bundled runtime, so users install nothing.
$repo = Split-Path $PSScriptRoot
$bridge = New-Item -ItemType Directory -Force (Join-Path $stage 'bridge\lib')
foreach ($file in 'mcp.mjs', 'AGENT_PROTOCOL.md') { Copy-Item (Join-Path $repo $file) $bridge.Parent.FullName }
foreach ($file in 'local-service', 'agent-hub', 'project-setup', 'client-setup', 'wake', 'reporter', 'mcp-tools', 'mcp', 'client', 'git-workspace', 'coordinator', 'activity', 'project-metadata', 'project-access', 'storage', 'roadmap', 'quota') { Copy-Item (Join-Path $repo "lib\$file.mjs") $bridge.FullName }
$plugins = New-Item -ItemType Directory -Force (Join-Path $bridge.Parent.FullName 'integrations')
Copy-Item (Join-Path $repo 'integrations\dsh-wake.mjs') $plugins.FullName
$nodeVersion = [version](Get-Item $Node).VersionInfo.ProductVersion
if ($nodeVersion.Major -lt 22) { throw "Node.js 22 or later is required, found $nodeVersion." }
if ((Get-AuthenticodeSignature $Node).Status -ne 'Valid') { throw 'The Node.js runtime has no valid signature.' }
Copy-Item $Node (Join-Path $bridge.Parent.FullName 'node.exe')
$license = Join-Path (Split-Path $Node) 'LICENSE'
if (-not (Test-Path $license)) { throw "Node.js LICENSE was not found next to $Node." }
Copy-Item $license (Join-Path $bridge.Parent.FullName 'NODE_LICENSE.txt')
# A missing module must fail here, not on a user's computer.
$env:AGENT_BRIDGE_DATA = Join-Path $dist 'package-check'
try { $check = & (Join-Path $bridge.Parent.FullName 'node.exe') (Join-Path $bridge.Parent.FullName 'mcp.mjs') config; if ($LASTEXITCODE -or ($check -join '') -notmatch 'mcpServers') { throw 'The packaged local service does not start.' } }
finally { Remove-Item Env:AGENT_BRIDGE_DATA; if (Test-Path (Join-Path $dist 'package-check')) { Remove-Item -Recurse -Force (Join-Path $dist 'package-check') } }
$zip = Join-Path $dist "AgentDesk-$version-Portable.zip"
if (Test-Path $zip) { Remove-Item -Force $zip }
Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory($stage, $zip)
Remove-Item -Recurse -Force $stage
$stream = [System.IO.File]::OpenRead($zip)
try { $sha = -join ([System.Security.Cryptography.SHA256]::Create().ComputeHash($stream) | ForEach-Object { $_.ToString('X2') }) } finally { $stream.Dispose() }
$manifest = [ordered]@{ version = $version; downloadUrl = "https://chufa.wang/agents/downloads/AgentDesk-$version-Portable.zip"; notes = $Notes; sha256 = $sha }
[System.IO.File]::WriteAllText((Join-Path $dist 'version.json'), ($manifest | ConvertTo-Json), (New-Object System.Text.UTF8Encoding $false))
Write-Output "Packaged $zip ($((Get-Item $zip).Length) bytes, SHA-256 $sha)"
