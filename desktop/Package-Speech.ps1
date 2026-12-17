# Builds dist\AgentDesk-Speech-1.zip, which the app fetches when someone first uses dictation (Core\SpeechPack.cs).
# -Source holds the five files below, taken from these releases:
#   onnxruntime.dll, sherpa-onnx-c-api.dll   nuget.org, org.k2fsa.sherpa.onnx.runtime.win-x64 2.0.4
#   model.int8.onnx, tokens.txt              github.com/k2-fsa/sherpa-onnx, release asr-models,
#                                            sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17.tar.bz2
#   silero_vad.onnx                          the same release
# The same files always give the same archive. Put the printed size and hash into Core\SpeechPack.cs; other files need a new
# number in the archive's name, because installed versions expect exactly this one.
param([Parameter(Mandatory)][string]$Source)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
$dist = New-Item -ItemType Directory -Force (Join-Path $PSScriptRoot 'dist')
$zip = Join-Path $dist.FullName 'AgentDesk-Speech-1.zip'
if (Test-Path $zip) { Remove-Item -Force $zip }
$archive = [IO.Compression.ZipFile]::Open($zip, 'Create')
try {
  foreach ($file in 'onnxruntime.dll', 'sherpa-onnx-c-api.dll', 'model.int8.onnx', 'silero_vad.onnx', 'tokens.txt', 'LICENSES.txt') {
    $path = if ($file -eq 'LICENSES.txt') { Join-Path $PSScriptRoot 'Libraries\SherpaOnnx\LICENSES.txt' } else { Join-Path $Source $file }
    $entry = $archive.CreateEntry($file, 'Optimal'); $entry.LastWriteTime = [DateTimeOffset]'2026-01-01T00:00:00Z'
    $from = [IO.File]::OpenRead($path); $to = $entry.Open()
    try { $from.CopyTo($to) } finally { $to.Dispose(); $from.Dispose() }
  }
} finally { $archive.Dispose() }
Write-Output "$((Get-Item $zip).Length) $((Get-FileHash $zip -Algorithm SHA256).Hash)"
