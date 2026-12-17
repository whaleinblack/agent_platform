# The roadmap is shown inside the window: themed, without scripts or outside requests, links only in the browser, hidden
# below dialogs, and its browser processes end when the tab is left. Runs the window inside this process (see dialogs.uia.ps1).
#   powershell -ExecutionPolicy Bypass -File desktop\tests\run.ps1 roadmap
param([string]$Configuration = 'Package')
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase
$desktop = Split-Path $PSScriptRoot; $work = Join-Path $env:TEMP 'agentdesk-roadmap-test' # The browser's profile is no place for OneDrive.
if (Test-Path $work) { Remove-Item -Recurse -Force $work }
New-Item -ItemType Directory -Force $work | Out-Null
[IO.File]::WriteAllText((Join-Path $work 'settings.json'), '{"localService":false,"autoUpdate":false}')
$start = New-Object Diagnostics.ProcessStartInfo 'node', "`"$(Join-Path (Split-Path $desktop) 'tests\chat-fixture.cjs')`""
$start.EnvironmentVariables['ROADMAP'] = '1'; $start.UseShellExecute = $false; $start.CreateNoWindow = $true; $start.RedirectStandardInput = $true; $start.RedirectStandardOutput = $true
$server = [Diagnostics.Process]::Start($start); $script:failed = 0
$private = [Reflection.BindingFlags]'Instance,NonPublic'
function Check([bool]$condition, [string]$name) { if ($condition) { Write-Output "ok   $name" } else { $script:failed++; Write-Output "FAIL $name" } }
function Pump([int]$milliseconds) {
  $frame = New-Object Windows.Threading.DispatcherFrame; $timer = New-Object Windows.Threading.DispatcherTimer
  $timer.Interval = [TimeSpan]::FromMilliseconds($milliseconds); $timer.Add_Tick({ $timer.Stop(); $frame.Continue = $false }.GetNewClosure()); $timer.Start()
  [Windows.Threading.Dispatcher]::PushFrame($frame)
  # As in a real event, what the window awaits continues on its own thread.
  [Threading.SynchronizationContext]::SetSynchronizationContext((New-Object Windows.Threading.DispatcherSynchronizationContext))
}
function Panel { $window.FindName('PanelRoadmap').Content }
function Part([string]$name) { $found = (Panel).GetType().GetField($name, $private); $found.GetValue((Panel)) }
function Wait-For([scriptblock]$ready, [int]$seconds = 20) { for ($i = 0; $i -lt $seconds * 5 -and -not (& $ready); $i++) { Pump 200 }; [bool](& $ready) }
function Ask([string]$script) { $answer = (Part 'page').View.CoreWebView2.ExecuteScriptAsync($script); [void](Wait-For { $answer.IsCompleted }); $answer.Result | ConvertFrom-Json }
function Loaded { $view = (Part 'page').View; $view -and $view.CoreWebView2 -and $view.CoreWebView2.DocumentTitle -and (Ask 'document.readyState') -eq 'complete' }
function Save-Page([string]$name) {
  $stream = [IO.File]::Create((Join-Path $work "$name.png")); $done = (Part 'page').View.CoreWebView2.CapturePreviewAsync([Enum]::Parse([AppDomain]::CurrentDomain.GetAssemblies().Where({ $_.GetName().Name -eq 'Microsoft.Web.WebView2.Core' })[0].GetType('Microsoft.Web.WebView2.Core.CoreWebView2CapturePreviewImageFormat'), 'Png'), $stream)
  [void](Wait-For { $done.IsCompleted }); $stream.Close()
}
# WPF's own rendering leaves the web view out; its picture is put where the window shows it.
function Save-Window([string]$name, [string]$page) {
  $root = $window.Content; $visual = New-Object Windows.Media.DrawingVisual; $draw = $visual.RenderOpen()
  $draw.DrawRectangle((New-Object Windows.Media.VisualBrush $root), $null, (New-Object Windows.Rect 0, 0, $root.ActualWidth, $root.ActualHeight))
  if ($page) { $view = (Part 'page').View; $at = $view.TranslatePoint((New-Object Windows.Point 0, 0), $root); $draw.DrawImage((New-Object Windows.Media.Imaging.BitmapImage (New-Object Uri (Join-Path $work "$page.png"))), (New-Object Windows.Rect $at.X, $at.Y, $view.ActualWidth, $view.ActualHeight)) }
  $draw.Close(); $bitmap = New-Object Windows.Media.Imaging.RenderTargetBitmap ([int]$root.ActualWidth), ([int]$root.ActualHeight), 96, 96, ([Windows.Media.PixelFormats]::Pbgra32); $bitmap.Render($visual)
  $encoder = New-Object Windows.Media.Imaging.PngBitmapEncoder; $encoder.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($bitmap)); $file = [IO.File]::Create((Join-Path $work "$name.png")); $encoder.Save($file); $file.Close()
}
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
  Check (-not (Part 'page').View) 'no browser runs before the tab is opened'
  $window.SelectTab('roadmap')
  Check (Wait-For { Loaded }) 'the page is shown inside the window'
  Check ((Ask 'document.querySelector("h1").textContent') -eq '产品路线图') 'with the content of the roadmap'
  [void](Ask 'document.querySelector("#code").click();document.querySelector("button").click()'); Pump 500
  Check ((Ask 'document.title') -eq 't') "its scripts do not run ($(Ask 'document.title'))"
  Check ((Ask 'document.querySelector("img").naturalWidth') -eq 0) 'nothing is loaded from elsewhere'
  Check ((Ask 'getComputedStyle(document.body).backgroundColor') -eq 'rgb(12, 14, 18)') "it follows the dark theme ($(Ask 'getComputedStyle(document.body).backgroundColor'))"
  Check ((Part 'page').ActualHeight -ge 480 -and (Part 'page').View.ActualWidth -gt 400) "it has room ($([int](Part 'page').View.ActualWidth) x $([int](Part 'page').ActualHeight))"
  Check ((Part 'note').Visibility -eq 'Collapsed' -and (Part 'open').IsVisible) 'the browser stays a choice'
  Save-Page 'dark'; Save-Window 'window' 'dark'
  [void](Ask 'document.querySelector("summary").click()'); Check ((Ask 'document.querySelector("details").open') -eq $true) 'a closed section opens'
  [void](Ask 'location.href="https://example.com/"'); Pump 1000; Check ((Ask 'document.querySelector("h1").textContent') -eq '产品路线图') 'the page cannot lead away'
  $scroll = $window.FindName('MainScroll'); $scroll.ScrollToVerticalOffset(0); Pump 300
  [void](Ask 'scrollTo(0,1e6);dispatchEvent(new WheelEvent("wheel",{deltaY:60}))'); Pump 600
  Check ($scroll.VerticalOffset -eq 60) "at its end the wheel moves the window on ($($scroll.VerticalOffset))"
  [void](Ask 'scrollTo(0,200);dispatchEvent(new WheelEvent("wheel",{deltaY:60}))'); Pump 600; Check ($scroll.VerticalOffset -eq 60) 'and only there'
  $window.GetType().GetMethod('OpenAppSettings', $private).Invoke($window, @()); Pump 500
  Check ((Part 'page').View.Visibility -eq 'Hidden') 'it makes room for a dialog'; Save-Window 'dialog'
  [void]$window.CloseDialog($true); Pump 500; Check ((Part 'page').View.Visibility -eq 'Visible') 'and returns after it'
  $assembly.GetType('AgentDesk.Core.Theme').GetMethod('Apply').Invoke($null, @('light')); [void](Wait-For { (Loaded) -and (Ask 'getComputedStyle(document.body).backgroundColor') -eq 'rgb(243, 246, 250)' })
  Check ((Ask 'getComputedStyle(document.body).backgroundColor') -eq 'rgb(243, 246, 250)') 'it changes with the theme'
  Save-Page 'light'
  $browser = (Part 'page').View.CoreWebView2.BrowserProcessId; $window.SelectTab('agents'); Pump 1000
  Check ($null -ne (Get-Process -Id $browser -ErrorAction SilentlyContinue)) 'a short visit elsewhere keeps it'
  $window.SelectTab('roadmap'); Pump 1000; Check (Loaded) 'it is there again at once'
  $window.SelectTab('agents'); Check (Wait-For { -not (Get-Process -Id $browser -ErrorAction SilentlyContinue) } 45) 'left for longer, its browser ends'
  $window.SelectTab('roadmap'); Check (Wait-For { Loaded }) 'and starts again when needed'
  (Part 'page').Close(); (Panel).GetType().GetField('noPages', $private).SetValue((Panel), $true); (Panel).GetType().GetMethod('Paint', $private).Invoke((Panel), @()); Pump 300
  Check ((Part 'note').IsVisible -and (Part 'open').IsVisible -and -not (Part 'page').IsVisible) 'without WebView2 it offers the browser'
  if ($script:failed) { throw "$script:failed checks failed" }
  Write-Output 'All checks passed.'
} finally {
  if (-not $server.HasExited) { $server.StandardInput.Close(); if (-not $server.WaitForExit(5000)) { $server.Kill() } }
}
[Environment]::Exit(0)
