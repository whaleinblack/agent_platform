# The message panel in the real window: layout per tab, recipients, sending, reactions and unknown recipients.
# Uses tests\chat-fixture.cjs (real server, temporary state). Run after Build.ps1:
#   powershell -ExecutionPolicy Bypass -File desktop\tests\chat.uia.ps1 [-Configuration Debug] [-Shots FOLDER]
param([string]$Configuration = 'Release', [string]$Shots = '')
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$desktop = Split-Path $PSScriptRoot; $repo = Split-Path $desktop
$exe = Join-Path $desktop "bin\$Configuration\AgentDesk.exe"
$work = Join-Path $desktop 'obj\chat-test'
if (Test-Path $work) { Remove-Item -Recurse -Force $work }
New-Item -ItemType Directory -Force $work | Out-Null
$start = New-Object Diagnostics.ProcessStartInfo 'node', "`"$(Join-Path $repo 'tests\chat-fixture.cjs')`""
$start.UseShellExecute = $false; $start.CreateNoWindow = $true; $start.RedirectStandardInput = $true; $start.RedirectStandardOutput = $true; $start.StandardOutputEncoding = [Text.Encoding]::UTF8
$server = [Diagnostics.Process]::Start($start); $app = $null; $script:failed = 0
$automation = [Windows.Automation.AutomationElement]; $all = [Windows.Automation.TreeScope]::Descendants
function Wait-Until([scriptblock]$check, [string]$what, [int]$seconds = 20) {
  $deadline = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $deadline) { try { $value = & $check; if ($value) { return $value } } catch { }; Start-Sleep -Milliseconds 150 }
  throw "Timed out waiting for: $what"
}
function Check([bool]$condition, [string]$name) { if ($condition) { Write-Output "ok   $name" } else { $script:failed++; Write-Output "FAIL $name" } }
function Where-Is($property, $value) { New-Object Windows.Automation.PropertyCondition $property, $value }
# Popups are windows of their own, so the search covers every window of the program.
function Find-All($property, $value) { foreach ($window in $automation::RootElement.FindAll([Windows.Automation.TreeScope]::Children, (Where-Is $automation::ProcessIdProperty $app.Id))) { $window.FindAll($all, (Where-Is $property $value)) } }
function Find([string]$id) { @(Find-All $automation::AutomationIdProperty $id)[0] }
function Find-Text([string]$text) { @(Find-All $automation::NameProperty $text)[0] }
function Press($element) { $element.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke() }
function Fill([string]$id, [string]$text) { (Find $id).GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).SetValue($text) }
function Server-State { $server.StandardInput.WriteLine('state'); $server.StandardOutput.ReadLine() | ConvertFrom-Json }
try {
  $dev = $server.StandardOutput.ReadLine() | ConvertFrom-Json
  if ($Shots) {
    $env:AGENTDESK_DATA = Join-Path $work 'shots'
    foreach ($view in @('messages', 'dark'), @('messages', 'light'), @('agents', 'dark'), @('settings', 'dark'), @('about', 'light')) {
      $shot = Join-Path $Shots "desk-$($view[0])-$($view[1]).png"
      $run = Start-Process $exe -ArgumentList '--base', "$($dev.origin)/agents", '--dev-cookie', $dev.cookie, '--lang', 'zh', '--theme', $view[1], $(if ($view[0] -in 'settings', 'about') { '--dialog' } else { '--tab' }), $view[0], '--screenshot', "`"$shot`"" -PassThru
      if (-not $run.WaitForExit(30000)) { $run.Kill() }
    }
  }
  $env:AGENTDESK_DATA = Join-Path $work 'data'
  $app = Start-Process $exe -ArgumentList '--base', "$($dev.origin)/agents", '--dev-cookie', $dev.cookie, '--lang', 'en', '--theme', 'dark' -PassThru
  Wait-Until { Find-Text 'GPT-6.3 Astra a401' } 'sessions named after their model' | Out-Null
  Check ([bool](Find-Text 'GPT-6 Luna b402')) 'sessions of one client are told apart by model'
  Check ([bool](Find 'RecipientButton')) 'the message form is in the side pane'
  $tab = Wait-Until { Find-All ([Windows.Automation.AutomationElement]::ControlTypeProperty) ([Windows.Automation.ControlType]::RadioButton) | Select-Object -Index 4 } 'tabs'
  $tab.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern).Select()
  Wait-Until { Find-Text '@everyone' } 'chat' | Out-Null
  Check (-not (Find 'RecentMessages')) 'the side pane makes room for the chat'
  Check ([bool](Find-Text 'Acknowledged:') -and [bool](Find-Text 'Not acknowledged yet')) 'acknowledgements are shown'
  # Recipient by part of the ID, then send.
  Press (Find 'RecipientButton'); Wait-Until { Find 'RecipientSearch' } 'recipient list' | Out-Null
  Fill 'RecipientSearch' 'a401'; Start-Sleep -Milliseconds 300
  Press (Wait-Until { @(Find-All $automation::AutomationIdProperty 'option' | Where-Object { $_.Current.Name -eq 'GPT-6.3 Astra a401' })[0] } 'matching recipient')
  Wait-Until { (Find 'RecipientName').Current.Name -eq '@GPT-6.3 Astra a401' } 'chosen recipient' | Out-Null
  Fill 'MessageText' 'All good'; Press (Find 'EmojiButton')
  Press (Wait-Until { Find-Text ([char]::ConvertFromUtf32(0x1F44C)) } 'emoji list')
  Wait-Until { (Find 'MessageText').GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).Current.Value -like ('*' + [char]::ConvertFromUtf32(0x1F44C) + '*') } 'inserted emoji' | Out-Null
  Press (Find 'SendButton')
  $state = Wait-Until { $now = Server-State; if ($now[0].fromAgentId -eq 'user:ann' -and $now[0].text -like '*All good*') { $now } } 'sent message'
  Check ($state[0].toAgentId -like '*a401') 'the message went to the chosen agent'
  Check ((Find 'MessageText').GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).Current.Value -eq '') 'the field is cleared'
  # Reactions: the last message is the own one, so use the one before the broadcast.
  $react = Wait-Until { $found = @(Find-All $automation::NameProperty 'React'); if ($found.Count -gt 3) { $found[-4] } } 'reaction buttons'
  Press $react; Press (Wait-Until { Find-Text ([char]::ConvertFromUtf32(0x1F680)) } 'emoji list')
  $state = Wait-Until { $now = Server-State; if ($now[1].reactions) { $now } } 'stored reaction'
  Check ($state[1].reactions[0].by -eq 'user:ann') 'the reaction is stored'
  Wait-Until { Find-Text ('ann (you) reacted with ' + [char]::ConvertFromUtf32(0x1F680)) } 'reaction under the message' | Out-Null
  Press (Find-Text ('ann (you) reacted with ' + [char]::ConvertFromUtf32(0x1F680)))
  Wait-Until { -not (Server-State)[1].reactions } 'removed reaction' | Out-Null
  Check $true 'a second click takes the reaction back'
  # Quote the message before the own one: the bar shows it, the sender becomes the recipient, the server stores the quote.
  $quoted = (Server-State)[1]
  Press (@(Find-All $automation::NameProperty 'Reply with quote')[-4])
  $name = (Wait-Until { Find 'QuoteBarName' } 'quote bar').Current.Name
  Fill 'MessageText' 'About this'; Press (Find 'SendButton')
  $state = Wait-Until { $now = Server-State; if ($now[0].text -eq 'About this') { $now } } 'quoting message'
  Check ([bool]$state[0].replyTo.id -and $state[0].replyTo.text.Length -gt 0) 'the message quotes the earlier one'
  Wait-Until { -not (Find 'QuoteBar') -and -not (Find 'QuoteBarName') } 'quote bar gone' | Out-Null
  Wait-Until { Find-Text 'Show the original message' } 'quote in the chat' | Out-Null
  Check $true 'the quote is shown and the bar is gone'
  # @ in the text: needs the keyboard focus, which Windows may refuse to a window in the background.
  $field = Find 'MessageText'; $field.SetFocus(); Start-Sleep -Milliseconds 300
  function Type-End([string]$text) {
    Fill 'MessageText' $text
    $range = (Find 'MessageText').GetCurrentPattern([Windows.Automation.TextPattern]::Pattern).DocumentRange.Clone()
    $range.MoveEndpointByRange([Windows.Automation.Text.TextPatternRangeEndpoint]::Start, $range, [Windows.Automation.Text.TextPatternRangeEndpoint]::End); $range.Select()
  }
  if ((Find 'MessageText').Current.HasKeyboardFocus) {
    Type-End '@c924'
    Press (Wait-Until { @(Find-All $automation::AutomationIdProperty 'option' | Where-Object { $_.Current.Name -eq 'Claude Opus 5.5 c924' })[0] } '@ list')
    Wait-Until { (Find 'RecipientName').Current.Name -eq '@Claude Opus 5.5 c924' } 'recipient chosen with @' | Out-Null
    Check ((Find 'MessageText').GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).Current.Value -eq '') '@ at the beginning chooses the recipient'
    Type-End 'Ask @b402'
    Press (Wait-Until { @(Find-All $automation::AutomationIdProperty 'option' | Where-Object { $_.Current.Name -eq 'GPT-6 Luna b402' })[0] } 'second @ list')
    Wait-Until { (Find 'MessageText').GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).Current.Value -eq 'Ask @GPT-6 Luna b402 ' } 'mention in the text' | Out-Null
    Press (Find 'SendButton')
    $state = Wait-Until { $now = Server-State; if ($now[0].text -like 'Ask @GPT*') { $now } } 'message with a mention'
    Check ($state[0].toAgentId -like '*c924' -and $state[0].mentions[0] -like '*b402') 'a later @ mentions someone else as well'
  } else { 'skip @ completion: the window has no keyboard focus' }
  # Characters for the whole project, chosen in its settings.
  Press (Find 'SettingsButton'); $card = Wait-Until { Find 'Avatar-scale' } 'avatar styles'
  $card.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern).Select(); Start-Sleep -Milliseconds 300
  $label = Wait-Until { Find-Text 'Save settings' } 'save button'; Press ([Windows.Automation.TreeWalker]::ControlViewWalker.GetParent($label)); Wait-Until { -not (Find 'Avatar-scale') } 'saved settings' | Out-Null
  Press (Find 'SettingsButton'); Wait-Until { (Find 'Avatar-scale').GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern).Current.IsSelected } 'stored style' | Out-Null
  Check $true 'the project keeps the chosen avatar style'
  Press (Find 'DialogClose'); Wait-Until { -not (Find 'Avatar-scale') } 'closed dialog' | Out-Null
  # The client's own settings, bottom left.
  Press (Find 'AppSettingsButton'); Wait-Until { (Find 'Autostart') -and (Find 'SettingsTheme') -and (Find 'SettingsLanguage') } 'client settings' | Out-Null
  Check $true 'the settings button opens the client settings'
  Check (-not $app.HasExited) 'the app is still running'
  if ($script:failed) { throw "$script:failed checks failed" }
  Write-Output 'All checks passed.'
} finally {
  if ($app -and -not $app.HasExited) { $app.Kill(); $app.WaitForExit() }
  if (-not $server.HasExited) { $server.StandardInput.Close(); if (-not $server.WaitForExit(5000)) { $server.Kill() } }
}
