# A published version reaches a running client by itself: an orange dot on the settings button and the notes in the
# settings. A client that was off learns of it as soon as it is back. Runs the window in this process (see dialogs.uia.ps1).
#   powershell -ExecutionPolicy Bypass -File desktop\tests\run.ps1 release
param([string]$Configuration = 'Package')
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase
$desktop = Split-Path $PSScriptRoot; $work = Join-Path $desktop 'obj\release-test'
if (Test-Path $work) { Remove-Item -Recurse -Force $work }
New-Item -ItemType Directory -Force $work | Out-Null
[IO.File]::WriteAllText((Join-Path $work 'settings.json'), '{"localService":false,"autoUpdate":false}')
$start = New-Object Diagnostics.ProcessStartInfo 'node', "`"$(Join-Path (Split-Path $desktop) 'tests\chat-fixture.cjs')`""
$start.EnvironmentVariables['DOWNLOADS'] = '1'; $start.UseShellExecute = $false; $start.CreateNoWindow = $true; $start.RedirectStandardInput = $true; $start.RedirectStandardOutput = $true
$server = [Diagnostics.Process]::Start($start); $script:failed = 0
$private = [Reflection.BindingFlags]'Instance,NonPublic'
function Check([bool]$condition, [string]$name) { if ($condition) { Write-Output "ok   $name" } else { $script:failed++; Write-Output "FAIL $name" } }
function Pump([int]$milliseconds) {
  $frame = New-Object Windows.Threading.DispatcherFrame; $timer = New-Object Windows.Threading.DispatcherTimer
  $timer.Interval = [TimeSpan]::FromMilliseconds($milliseconds); $timer.Add_Tick({ $timer.Stop(); $frame.Continue = $false }.GetNewClosure()); $timer.Start()
  [Windows.Threading.Dispatcher]::PushFrame($frame)
  [Threading.SynchronizationContext]::SetSynchronizationContext((New-Object Windows.Threading.DispatcherSynchronizationContext))
}
function Dot { $window.FindName('UpdateDot').IsVisible }
function Wait-For([scriptblock]$ready, [int]$seconds) { for ($i = 0; $i -lt $seconds * 5 -and -not (& $ready); $i++) { Pump 200 }; [bool](& $ready) }
function Texts($node) { if ($node -is [Windows.Controls.TextBlock]) { $node.Text }; for ($i = 0; $i -lt [Windows.Media.VisualTreeHelper]::GetChildrenCount($node); $i++) { Texts ([Windows.Media.VisualTreeHelper]::GetChild($node, $i)) } }
try {
  $dev = $server.StandardOutput.ReadLine() | ConvertFrom-Json
  $env:AGENTDESK_DATA = $work; $env:AGENTDESK_UPDATE_SOURCE = "$($dev.origin)/agents/downloads/version.json"
  $assembly = [Reflection.Assembly]::LoadFrom((Join-Path $desktop "bin\$Configuration\AgentDesk.exe"))
  [Windows.Application]::ResourceAssembly = $assembly
  $type = $assembly.GetType('AgentDesk.App'); $options = $type.GetProperty('Options').GetValue($null)
  $options['base'] = "$($dev.origin)/agents"; $options['dev-cookie'] = $dev.cookie; $options['lang'] = 'zh'; $options['theme'] = 'dark'
  $app = [Activator]::CreateInstance($type); $app.InitializeComponent()
  for ($i = 0; $i -lt 50 -and -not ($app.MainWindow -and $app.MainWindow.IsLoaded); $i++) { Pump 200 }
  $window = $app.MainWindow; Pump 4000
  Pump 4000; Check (-not (Dot)) 'no dot while nothing newer is published'
  $server.StandardInput.WriteLine('release 0.0.9'); Pump 4000; Check (-not (Dot)) 'an older version is no news'
  $server.StandardInput.WriteLine('release 9.1.0'); Check (Wait-For { Dot } 8) 'a new version lights the dot within seconds'
  Check ([string]$window.FindName('AppSettingsButton').ToolTip -match '9\.1\.0') "the button names it ($($window.FindName('AppSettingsButton').ToolTip))"
  $window.GetType().GetMethod('OpenAppSettings', $private).Invoke($window, @()); Pump 800
  $said = (Texts $window.FindName('DialogHost')) -join ' '; Check ($said -match '9\.1\.0' -and $said -match '新版说明') 'the settings show the message'
  $root = $window.Content; $bitmap = New-Object Windows.Media.Imaging.RenderTargetBitmap ([int]$root.ActualWidth), ([int]$root.ActualHeight), 96, 96, ([Windows.Media.PixelFormats]::Pbgra32); $bitmap.Render($root)
  [void]$window.CloseDialog($true); Pump 500; $closed = New-Object Windows.Media.Imaging.RenderTargetBitmap ([int]$root.ActualWidth), ([int]$root.ActualHeight), 96, 96, ([Windows.Media.PixelFormats]::Pbgra32); $closed.Render($root)
  foreach ($shot in @(@('settings', $bitmap), @('dot', $closed))) { $encoder = New-Object Windows.Media.Imaging.PngBitmapEncoder; $encoder.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($shot[1])); $file = [IO.File]::Create((Join-Path $work "$($shot[0]).png")); $encoder.Save($file); $file.Close() }
  Check (Dot) 'the dot stays until the update is installed'
  # Away while a version appears: synchronisation stops, then starts again.
  $window.GetType().GetField('timer', $private).GetValue($window).Stop(); Pump 2500
  $server.StandardInput.WriteLine('release 9.2.0'); Pump 3000; Check ([string]$window.FindName('AppSettingsButton').ToolTip -match '9\.1\.0') 'a client that is away hears nothing'
  $window.RequestSync(); Check (Wait-For { [string]$window.FindName('AppSettingsButton').ToolTip -match '9\.2\.0' } 8) 'back again, it learns of the version at once'
  if ($script:failed) { throw "$script:failed checks failed" }
  Write-Output 'All checks passed.'
} finally {
  if (-not $server.HasExited) { $server.StandardInput.Close(); if (-not $server.WaitForExit(5000)) { $server.Kill() } }
}
[Environment]::Exit(0)
