# Sizes changed by dragging in the real window: stored sizes are applied, arrow keys and (with -Mouse) the mouse change
# them, and the text size has its own buttons. Uses tests\chat-fixture.cjs. Run after Build.ps1:
#   powershell -ExecutionPolicy Bypass -File desktop\tests\layout.uia.ps1 [-Configuration Debug] [-Mouse]
# -Mouse moves the real pointer for a few seconds. It only presses while the test window is under the pointer.
param([string]$Configuration = 'Package', [switch]$Mouse)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms, System.Drawing
Add-Type -ReferencedAssemblies System.Drawing -Namespace Native -Name Input -MemberDefinition '[DllImport("user32.dll")] public static extern void mouse_event(uint flags, int x, int y, uint data, System.UIntPtr extra); [DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); [DllImport("user32.dll")] public static extern bool SetWindowPos(System.IntPtr window, System.IntPtr after, int x, int y, int w, int h, uint flags); [DllImport("user32.dll")] public static extern System.IntPtr WindowFromPoint(System.Drawing.Point point); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr window, out uint process);'
[void][Native.Input]::SetProcessDPIAware()
$desktop = Split-Path $PSScriptRoot; $repo = Split-Path $desktop
$exe = Join-Path $desktop "bin\$Configuration\AgentDesk.exe"
$work = Join-Path $desktop 'obj\layout-test'
if (Test-Path $work) { Remove-Item -Recurse -Force $work }
New-Item -ItemType Directory -Force (Join-Path $work 'data') | Out-Null
$settings = Join-Path $work 'data\settings.json'
$start = New-Object Diagnostics.ProcessStartInfo 'node', "`"$(Join-Path $repo 'tests\chat-fixture.cjs')`""
$start.UseShellExecute = $false; $start.CreateNoWindow = $true; $start.RedirectStandardInput = $true; $start.RedirectStandardOutput = $true; $start.StandardOutputEncoding = [Text.Encoding]::UTF8
$server = [Diagnostics.Process]::Start($start); $script:app = $null; $script:failed = 0
$automation = [Windows.Automation.AutomationElement]; $all = [Windows.Automation.TreeScope]::Descendants
function Wait-Until([scriptblock]$check, [string]$what, [int]$seconds = 20) {
  $deadline = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $deadline) { try { $value = & $check; if ($value) { return $value } } catch { }; Start-Sleep -Milliseconds 150 }
  throw "Timed out waiting for: $what"
}
function Check([bool]$condition, [string]$name) { if ($condition) { Write-Output "ok   $name" } else { $script:failed++; Write-Output "FAIL $name" } }
# Not Process.MainWindowHandle: on a desktop of its own (run.ps1) that can be the input indicator of Windows.
function Window { $automation::RootElement.FindFirst([Windows.Automation.TreeScope]::Children, (New-Object Windows.Automation.AndCondition (New-Object Windows.Automation.PropertyCondition $automation::ProcessIdProperty, $script:app.Id), (New-Object Windows.Automation.PropertyCondition $automation::ClassNameProperty, 'Window'))) }
function Find([string]$id) { (Window).FindFirst($all, (New-Object Windows.Automation.PropertyCondition $automation::AutomationIdProperty, $id)) }
function Box([string]$id) { (Find $id).Current.BoundingRectangle }
function Press([string]$id) { (Find $id).GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke(); Start-Sleep -Milliseconds 300 }
function Stored { (Get-Content $settings -Raw -Encoding UTF8 | ConvertFrom-Json).layout }
function Open-App([string]$layout, [string]$tab) {
  [IO.File]::WriteAllText($settings, "{`"localService`":false,`"layout`":$layout}")
  $script:app = Start-Process $exe -ArgumentList '--base', "$($dev.origin)/agents", '--dev-cookie', $dev.cookie, '--lang', 'zh', '--theme', 'dark' -PassThru
  Wait-Until { (Window) -and (Find 'SendButton') -and (Find 'SendButton').Current.BoundingRectangle.Width -gt 0 } 'window' | Out-Null
  if ($tab -eq 'messages') {
    $button = Wait-Until { (Window).FindAll($all, (New-Object Windows.Automation.PropertyCondition $automation::ControlTypeProperty, ([Windows.Automation.ControlType]::RadioButton)))[4] } 'tabs'
    $button.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern).Select(); Wait-Until { Find 'FontLarger' } 'chat' | Out-Null
  }
  Start-Sleep -Milliseconds 1500
  $script:scale = [Drawing.Graphics]::FromHwnd([IntPtr]::Zero).DpiX / 96
}
function Close-App { if ($script:app -and -not $script:app.HasExited) { $script:app.Kill(); $script:app.WaitForExit() } }
function Drag([string]$id, [int]$dx, [int]$dy) {
  $r = Box $id; $x = [int]($r.X + $r.Width / 2); $y = [int]($r.Y + $r.Height / 2); $old = [Windows.Forms.Cursor]::Position
  [Windows.Forms.Cursor]::Position = New-Object Drawing.Point $x, $y; Start-Sleep -Milliseconds 80
  $owner = [uint32]0; [void][Native.Input]::GetWindowThreadProcessId([Native.Input]::WindowFromPoint([Windows.Forms.Cursor]::Position), [ref]$owner)
  if ($owner -ne $script:app.Id) { [Windows.Forms.Cursor]::Position = $old; throw 'Another window covers the test window.' }
  [Native.Input]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
  for ($i = 1; $i -le 8; $i++) { [Windows.Forms.Cursor]::Position = New-Object Drawing.Point ($x + [int]($dx * $script:scale * $i / 8)), ($y + [int]($dy * $script:scale * $i / 8)); Start-Sleep -Milliseconds 30 }
  [Native.Input]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero); [Windows.Forms.Cursor]::Position = $old; Start-Sleep -Milliseconds 400
}
function Near([double]$a, [double]$b) { [Math]::Abs($a - $b) -le 3 * $script:scale }
try {
  $dev = $server.StandardOutput.ReadLine() | ConvertFrom-Json
  $env:AGENTDESK_DATA = Join-Path $work 'data'
  Open-App '{}' 'messages'
  $frame = (Window).Current.BoundingRectangle; $field = Box 'MessageText'; $tabs = Box 'MessageSearch'; $send = Box 'SendButton'
  Check ($send.Bottom -lt $frame.Bottom - 50 * $script:scale) "the whole chat fits the window ($([int]$send.Bottom) of $([int]$frame.Bottom))"
  Press 'FontLarger'; Press 'FontLarger'
  Check ((Stored).font -eq 15 -and (Find 'FontReset').Current.Name) 'larger text'
  Press 'FontReset'; Check ($null -eq (Stored).font) 'the default text size again'
  if ($Mouse) {
    [void][Native.Input]::SetWindowPos([IntPtr](Window).Current.NativeWindowHandle, [IntPtr](-1), 0, 0, 0, 0, 0x13); Start-Sleep -Milliseconds 300
    Drag 'ChatHandle' 0 -60; Check ((Near ((Stored).above) 60) -or (Stored).above -gt 46) "the chat is pulled up by the mouse ($((Stored).above))"
    Check ((Box 'MessageSearch').Top -lt $tabs.Top - 40 * $script:scale -and (Near (Box 'SendButton').Bottom $send.Bottom)) 'it grows upwards and still ends at the window edge'
    Drag 'ComposeHandle' 0 -80; Check (Near (Box 'MessageText').Height ($field.Height + 80 * $script:scale)) 'the message field is taller'
    Drag 'SidebarHandle' 70 0; Check (Near ((Stored).sidebar) 318) "the project list is wider ($((Stored).sidebar))"
  }
  Close-App
  # Stored sizes, with nothing left above the tabs.
  Open-App '{"sidebar":320,"pane":420,"above":5000,"compose":150,"font":18}' 'messages'
  Check ((Near (Box 'SidebarHandle').Left ($frame.Left - $frame.Left + (Window).Current.BoundingRectangle.Left + 320 * $script:scale)) -or (Box 'SidebarHandle').Left -gt 300 * $script:scale) 'the stored width of the project list'
  Check (Near (Box 'MessageText').Height (150 * $script:scale)) 'the stored height of the message field'
  Check ((Box 'MessageSearch').Top -lt $tabs.Top - 130 * $script:scale) 'the overview and the header make room for the chat'
  Check ((Box 'SendButton').Bottom -lt (Window).Current.BoundingRectangle.Bottom - 20 * $script:scale) 'the chat ends inside the window'
  Close-App
  Open-App '{"pane":340}' 'agents'
  Check (Near (Box 'MessageText').Width ((340 - 38) * $script:scale)) 'the stored width of the side pane'
  Check (-not $script:app.HasExited) 'the app is still running'
  if ($script:failed) { throw "$script:failed checks failed" }
  Write-Output 'All checks passed.'
} finally {
  Close-App
  if (-not $server.HasExited) { $server.StandardInput.Close(); if (-not $server.WaitForExit(5000)) { $server.Kill() } }
}
