# A click beside a page that saves every change at once (local service, settings) closes it; a form or question stays.
# Runs the window inside this process, because simulated mouse input does not reach a window on a hidden desktop: each
# click is hit-tested at its position and raised on the element found there. Uses tests\chat-fixture.cjs. After Build.ps1:
#   powershell -ExecutionPolicy Bypass -File desktop\tests\run.ps1 dialogs
param([string]$Configuration = 'Package')
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase
$desktop = Split-Path $PSScriptRoot; $work = Join-Path $desktop 'obj\dialogs-test'
if (Test-Path $work) { Remove-Item -Recurse -Force $work }
New-Item -ItemType Directory -Force $work | Out-Null
[IO.File]::WriteAllText((Join-Path $work 'settings.json'), '{"localService":false,"autoUpdate":false}')
$start = New-Object Diagnostics.ProcessStartInfo 'node', "`"$(Join-Path (Split-Path $desktop) 'tests\chat-fixture.cjs')`""
$start.UseShellExecute = $false; $start.CreateNoWindow = $true; $start.RedirectStandardInput = $true; $start.RedirectStandardOutput = $true
$server = [Diagnostics.Process]::Start($start); $script:failed = 0
$private = [Reflection.BindingFlags]'Instance,NonPublic'
function Check([bool]$condition, [string]$name) { if ($condition) { Write-Output "ok   $name" } else { $script:failed++; Write-Output "FAIL $name" } }
function Pump([int]$milliseconds) {
  $frame = New-Object Windows.Threading.DispatcherFrame; $timer = New-Object Windows.Threading.DispatcherTimer
  $timer.Interval = [TimeSpan]::FromMilliseconds($milliseconds); $timer.Add_Tick({ $timer.Stop(); $frame.Continue = $false }.GetNewClosure()); $timer.Start()
  [Windows.Threading.Dispatcher]::PushFrame($frame)
}
function Open([string]$method) {
  $found = $window.GetType().GetMethod($method, $private); $arguments = if ($found.GetParameters().Count) { @($null, $null) } else { @() }
  [void]$found.Invoke($window, $arguments); Pump 800
  if (-not (Shown)) { throw "$method opened nothing." }
}
function Shown { $window.FindName('DialogLayer').IsVisible }
function Click([double]$x, [double]$y) {
  $hit = $window.InputHitTest((New-Object Windows.Point $x, $y))
  $click = New-Object Windows.Input.MouseButtonEventArgs ([Windows.Input.Mouse]::PrimaryDevice), 0, ([Windows.Input.MouseButton]::Left)
  $click.RoutedEvent = [Windows.Input.Mouse]::MouseDownEvent
  $hit.RaiseEvent($click); Pump 300
}
function Click-Beside { Click 24 ($window.ActualHeight / 2) }
function Click-Card { $card = $window.FindName('DialogHost'); $at = $card.TranslatePoint((New-Object Windows.Point ($card.ActualWidth / 2), 12), $window); Click $at.X $at.Y }
try {
  $dev = $server.StandardOutput.ReadLine() | ConvertFrom-Json
  $env:AGENTDESK_DATA = $work
  $assembly = [Reflection.Assembly]::LoadFrom((Join-Path $desktop "bin\$Configuration\AgentDesk.exe"))
  [Windows.Application]::ResourceAssembly = $assembly
  $type = $assembly.GetType('AgentDesk.App'); $options = $type.GetProperty('Options').GetValue($null)
  $options['base'] = "$($dev.origin)/agents"; $options['dev-cookie'] = $dev.cookie; $options['lang'] = 'zh'; $options['theme'] = 'dark'
  $app = [Activator]::CreateInstance($type); $app.InitializeComponent()
  for ($i = 0; $i -lt 50 -and -not ($app.MainWindow -and $app.MainWindow.IsLoaded); $i++) { Pump 200 }
  $window = $app.MainWindow; Pump 4000
  foreach ($page in @(@('OpenBridge', 'local service page'), @('OpenAppSettings', 'settings page'))) {
    Open $page[0]
    Click-Card; Check (Shown) "a click on the $($page[1]) keeps it open"
    Click-Beside; Check (-not (Shown)) "a click beside the $($page[1]) closes it"
  }
  Open 'OnNewProject'
  Click-Beside; Check (Shown) 'a click beside a form keeps it open'
  [void]$window.CloseDialog($true); Click-Beside; Check (-not (Shown)) 'the form closes as before'
  if ($script:failed) { throw "$script:failed checks failed" }
  Write-Output 'All checks passed.'
} finally {
  if (-not $server.HasExited) { $server.StandardInput.Close(); if (-not $server.WaitForExit(5000)) { $server.Kill() } }
}
[Environment]::Exit(0)
