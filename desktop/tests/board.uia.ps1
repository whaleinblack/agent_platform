# A large board must not slow the window down: once it has been opened, synchronising may not block the window, on this or
# any other tab, and a new note still appears. Uses tests\chat-fixture.cjs. Run after Build.ps1:
#   powershell -ExecutionPolicy Bypass -File desktop\tests\board.uia.ps1 [-Configuration Debug]
param([string]$Configuration = 'Package', [int]$Limit = 300)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
# The longest time the window took to answer.
Add-Type 'using System;using System.Diagnostics;using System.Runtime.InteropServices;public static class Pulse{[DllImport("user32.dll")]static extern IntPtr SendMessageTimeout(IntPtr window,uint message,IntPtr w,IntPtr l,uint flags,uint timeout,out IntPtr result);public static long Longest(IntPtr window,int milliseconds){long longest=0;var all=Stopwatch.StartNew();while(all.ElapsedMilliseconds<milliseconds){var one=Stopwatch.StartNew();IntPtr result;SendMessageTimeout(window,0,IntPtr.Zero,IntPtr.Zero,0,20000,out result);longest=Math.Max(longest,one.ElapsedMilliseconds);System.Threading.Thread.Sleep(5);}return longest;}}'
$desktop = Split-Path $PSScriptRoot; $repo = Split-Path $desktop
$exe = Join-Path $desktop "bin\$Configuration\AgentDesk.exe"
$work = Join-Path $desktop 'obj\board-test'
if (Test-Path $work) { Remove-Item -Recurse -Force $work }
New-Item -ItemType Directory -Force $work | Out-Null
[IO.File]::WriteAllText((Join-Path $work 'settings.json'), '{"localService":false,"autoUpdate":false}')
$start = New-Object Diagnostics.ProcessStartInfo 'node', "`"$(Join-Path $repo 'tests\chat-fixture.cjs')`""
$start.UseShellExecute = $false; $start.CreateNoWindow = $true; $start.RedirectStandardInput = $true; $start.RedirectStandardOutput = $true; $start.StandardOutputEncoding = [Text.Encoding]::UTF8
$start.EnvironmentVariables['NOTES'] = '300'
$server = [Diagnostics.Process]::Start($start); $app = $null; $script:failed = 0
$automation = [Windows.Automation.AutomationElement]; $all = [Windows.Automation.TreeScope]::Descendants
# Not Process.MainWindowHandle: on a desktop of its own (run.ps1) that can be the input indicator of Windows.
function Window { $automation::RootElement.FindFirst([Windows.Automation.TreeScope]::Children, (New-Object Windows.Automation.AndCondition (New-Object Windows.Automation.PropertyCondition $automation::ProcessIdProperty, $app.Id), (New-Object Windows.Automation.PropertyCondition $automation::ClassNameProperty, 'Window'))) }
function Check([bool]$condition, [string]$name) { if ($condition) { Write-Output "ok   $name" } else { $script:failed++; Write-Output "FAIL $name" } }
function Open-Tab([int]$index) {
  for ($i = 0; $i -lt 60; $i++) {
    $tabs = (Window).FindAll($all, (New-Object Windows.Automation.PropertyCondition $automation::ControlTypeProperty, ([Windows.Automation.ControlType]::RadioButton)))
    if ($tabs.Count -ge 6) { $tabs[$index].GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern).Select(); return }
    Start-Sleep -Milliseconds 200
  }
  throw 'The tabs did not appear.'
}
function Find-Text([string]$text) { (Window).FindFirst($all, (New-Object Windows.Automation.PropertyCondition $automation::NameProperty, $text)) }
try {
  $dev = $server.StandardOutput.ReadLine() | ConvertFrom-Json
  $env:AGENTDESK_DATA = $work
  $app = Start-Process $exe -ArgumentList '--base', "$($dev.origin)/agents", '--dev-cookie', $dev.cookie, '--lang', 'zh', '--theme', 'dark' -PassThru
  for ($i = 0; $i -lt 100 -and -not (Window); $i++) { Start-Sleep -Milliseconds 200 }
  $handle = [IntPtr](Window).Current.NativeWindowHandle
  Open-Tab 1; Start-Sleep -Seconds 5
  $title = [string][char]0x4EA4 + [char]0x63A5 + ' '
  Check ([bool](Find-Text ($title + 'n1'))) 'the board shows its notes'
  $longest = [Pulse]::Longest($handle, 8000); Check ($longest -lt $Limit) "the open board does not block the window (longest $longest ms)"
  $server.StandardInput.WriteLine('note')
  for ($i = 0; $i -lt 40 -and -not (Find-Text ($title + 'new')); $i++) { Start-Sleep -Milliseconds 250 }
  Check ([bool](Find-Text ($title + 'new'))) 'a new note appears on the open board'
  Open-Tab 4; Start-Sleep -Seconds 4
  $longest = [Pulse]::Longest($handle, 8000); Check ($longest -lt $Limit) "nor does it after changing to the messages (longest $longest ms)"
  Open-Tab 1; Start-Sleep -Seconds 3; Check ([bool](Find-Text ($title + 'new'))) 'the board is complete when it is opened again'
  Open-Tab 5; Start-Sleep -Seconds 1; Check (-not $app.HasExited) 'the app is still running'
  if ($script:failed) { throw "$script:failed checks failed" }
  Write-Output 'All checks passed.'
} finally {
  if ($app -and -not $app.HasExited) { $app.Kill(); $app.WaitForExit() }
  if (-not $server.HasExited) { $server.StandardInput.Close(); if (-not $server.WaitForExit(5000)) { $server.Kill() } }
}
