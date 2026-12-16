# Builds the desktop client: exports shared web assets, then compiles with Visual Studio Build Tools' MSBuild.
param([string]$Configuration = 'Package')
$ErrorActionPreference = 'Stop'
node (Join-Path $PSScriptRoot 'tools\export-assets.mjs')
if ($LASTEXITCODE) { throw 'Asset export failed.' }
$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
$msbuild = & $vswhere -latest -products * -requires Microsoft.Component.MSBuild -find 'MSBuild\**\Bin\MSBuild.exe' | Select-Object -First 1
if (-not $msbuild) { throw 'MSBuild was not found. Install Visual Studio Build Tools.' }
foreach ($project in 'AgentDesk.csproj', 'Updater\AgentDesk.Updater.csproj') {
  & $msbuild (Join-Path $PSScriptRoot $project) /nologo /v:minimal /restore:false "/p:Configuration=$Configuration"
  if ($LASTEXITCODE) { throw "Build failed: $project" }
}
