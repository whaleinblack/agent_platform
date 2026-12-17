# End-to-end check of in-app sign-in, driving the real window through UI Automation against the local dev server
# (fake identity, throwaway password, temporary settings folder). Nothing touches production.
# Run after Build.ps1:  powershell -ExecutionPolicy Bypass -File desktop\tests\sign-in.uia.ps1
param([string]$Configuration = 'Package')
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$desktop = Split-Path $PSScriptRoot
$exe = Join-Path $desktop "bin\$Configuration\AgentDesk.exe"
$work = Join-Path $desktop 'obj\sign-in-test'
if (Test-Path $work) { Remove-Item -Recurse -Force $work }
New-Item -ItemType Directory -Force $work | Out-Null
$port = 48794
$server = Start-Process node -ArgumentList (Join-Path (Split-Path $desktop) 'scripts\desktop-dev-server.mjs'), '--port', $port -RedirectStandardOutput (Join-Path $work 'server.out') -RedirectStandardError (Join-Path $work 'server.err') -PassThru -WindowStyle Hidden
$app = $null
$script:failed = 0

function Wait-Until([scriptblock]$check, [string]$what, [int]$seconds = 20) {
  $deadline = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $deadline) {
    try { $value = & $check; if ($value) { return $value } } catch { }
    Start-Sleep -Milliseconds 200
  }
  throw "Timed out waiting for: $what"
}
function Pass([string]$name) { Write-Output "ok   $name" }
function Check([bool]$condition, [string]$name) { if ($condition) { Pass $name } else { $script:failed++; Write-Output "FAIL $name" } }

function Start-App {
  $env:AGENTDESK_DATA = Join-Path $work 'data'
  $script:app = Start-Process $exe -ArgumentList '--base', $script:base, '--lang', 'en', '--theme', 'dark' -PassThru
  $script:root = Wait-Until { [Windows.Automation.AutomationElement]::RootElement.FindFirst([Windows.Automation.TreeScope]::Children, (New-Object Windows.Automation.AndCondition (New-Object Windows.Automation.PropertyCondition ([Windows.Automation.AutomationElement]::ProcessIdProperty), $script:app.Id), (New-Object Windows.Automation.PropertyCondition ([Windows.Automation.AutomationElement]::ClassNameProperty), 'Window'))) } 'main window'
}
function Stop-App { if ($script:app -and -not $script:app.HasExited) { Stop-Process -Id $script:app.Id -Force; $script:app.WaitForExit() } }
function Find([string]$id) {
  $condition = New-Object Windows.Automation.PropertyCondition ([Windows.Automation.AutomationElement]::AutomationIdProperty), $id
  $script:root.FindFirst([Windows.Automation.TreeScope]::Descendants, $condition)
}
function Text([string]$id) { $element = Find $id; if ($element) { $element.Current.Name } else { '' } }
function Set-Value([string]$id, [string]$value) { (Wait-Until { Find $id } $id).GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).SetValue($value) }
function Invoke-Control([string]$id) { (Wait-Until { Find $id } $id).GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke() }
function Sign-In([string]$user, [string]$password) {
  Wait-Until { Find 'LoginIdentifier' } 'sign-in form' | Out-Null
  Set-Value 'LoginIdentifier' $user
  Set-Value 'LoginPassword' $password
  Invoke-Control 'LoginButton'
}
function Session-Files { @(Get-ChildItem (Join-Path $work 'data') -Filter 'session-*.bin' -ErrorAction SilentlyContinue) }

try {
  $line = Wait-Until { $text = Get-Content (Join-Path $work 'server.out') -TotalCount 1 -ErrorAction SilentlyContinue; if ($text -like '{*') { $text } } 'dev server' 40
  $dev = $line | ConvertFrom-Json
  $script:base = $dev.base

  Start-App
  Wait-Until { Find 'LoginIdentifier' } 'sign-in form' | Out-Null
  Pass 'signed out: the form is shown'

  # Through the browser: the page belongs to the same account, and the answer comes back to a port on this computer.
  Invoke-Control 'BrowserLoginButton'
  $opened = Wait-Until { $file = Join-Path $work 'data\opened-url.txt'; if (Test-Path $file) { Get-Content $file -Raw } } 'browser address'
  Check ($opened -match '\?app-login=(\d+)\.([\w-]{43})\.([\w-]{43})&app-name=') 'the browser opens with a one-time request'
  $returnPort, $state, $challenge = $Matches[1], $Matches[2], $Matches[3]
  $web = New-Object Microsoft.PowerShell.Commands.WebRequestSession
  $origin = $dev.base -replace '/agents$', ''
  Invoke-RestMethod "$origin/account/api/login" -Method Post -ContentType 'application/json' -Headers @{ Origin = $origin } -Body (@{ identifier = 'preview'; password = $dev.password } | ConvertTo-Json) -WebSession $web | Out-Null
  $csrf = (Invoke-RestMethod "$($dev.base)/api/auth/session" -WebSession $web).token
  $code = (Invoke-RestMethod "$($dev.base)/api/app-sessions/approve" -Method Post -ContentType 'application/json' -Headers @{ Origin = $origin; Authorization = "Bearer $csrf" } -Body (@{ challenge = $challenge; name = 'UIA' } | ConvertTo-Json) -WebSession $web).code
  try { Invoke-WebRequest "http://127.0.0.1:$returnPort/signed-in?code=$code&state=$('x' * 43)" -UseBasicParsing | Out-Null; $refused = $false } catch { $refused = $true }
  Check ($refused -and (Find 'BrowserLoginButton')) 'an answer with another state is refused'
  Check ((Invoke-WebRequest "http://127.0.0.1:$returnPort/signed-in?code=$code&state=$state" -UseBasicParsing).Content -match 'Signed in') 'the browser shows that it is done'
  Wait-Until { (Text 'AccountName') -eq 'preview' } 'signed in through the browser' | Out-Null
  Pass 'confirmed in the browser: signed in without a password'
  Stop-App
  Start-App
  Wait-Until { (Text 'AccountName') -eq 'preview' } 'restored browser sign-in' | Out-Null
  Pass 'restart: the browser sign-in is kept'
  Invoke-Control 'AccountButton'
  (Wait-Until { [Windows.Automation.AutomationElement]::RootElement.FindFirst([Windows.Automation.TreeScope]::Descendants, (New-Object Windows.Automation.PropertyCondition ([Windows.Automation.AutomationElement]::AutomationIdProperty), 'AccountSignOut')) } 'sign-out menu item').GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
  Wait-Until { Find 'LoginIdentifier' } 'form after sign-out' | Out-Null
  Check ((Session-Files).Count -eq 0) 'sign out: the browser sign-in is removed'

  Sign-In 'preview' 'wrong-password'
  Wait-Until { (Text 'LoginFeedback') -like 'Incorrect account or password*' } 'wrong-password message' | Out-Null
  Check ((Session-Files).Count -eq 0) 'wrong password: message shown, no session stored'

  Sign-In 'ratelimited' 'anything'
  Wait-Until { (Text 'LoginFeedback') -like 'Too many attempts*' } 'rate-limit message' | Out-Null
  Pass 'rate limit message'

  Sign-In 'preview' $dev.password
  Wait-Until { (Text 'AccountName') -eq 'preview' } 'signed-in account name' | Out-Null
  Wait-Until { (Text 'ProjectTitle') -ne '' -and -not (Find 'LoginIdentifier') } 'workspace' | Out-Null
  Pass 'correct password: signed in and the workspace loads'
  $files = Session-Files
  Check ($files.Count -eq 1) 'session stored'
  $bytes = [IO.File]::ReadAllBytes($files[0].FullName)
  $latin = [Text.Encoding]::GetEncoding(28591).GetString($bytes)
  $utf16 = [Text.Encoding]::Unicode.GetString($bytes)
  Check (-not ($latin.Contains($dev.password) -or $utf16.Contains($dev.password))) 'session file does not contain the password'
  Check ((Get-ChildItem (Join-Path $work 'data') -Recurse -File | Where-Object { [IO.File]::ReadAllText($_.FullName).Contains($dev.password) }).Count -eq 0) 'no stored file contains the password'

  Stop-App
  Start-App
  Wait-Until { (Text 'AccountName') -eq 'preview' } 'restored session' | Out-Null
  Check (-not (Find 'LoginIdentifier')) 'restart: still signed in without the form'

  Invoke-Control 'AccountButton'
  $item = Wait-Until {
    $condition = New-Object Windows.Automation.PropertyCondition ([Windows.Automation.AutomationElement]::AutomationIdProperty), 'AccountSignOut'
    [Windows.Automation.AutomationElement]::RootElement.FindFirst([Windows.Automation.TreeScope]::Descendants, $condition)
  } 'sign-out menu item'
  $item.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
  Wait-Until { Find 'LoginIdentifier' } 'form after sign-out' | Out-Null
  Check ((Session-Files).Count -eq 0) 'sign out: back to the form, stored session removed'

  Sign-In 'noaccess' $dev.password
  Wait-Until { (Text 'WelcomeTitle') -eq 'No access to Agent Coordinator' } 'denied notice' | Out-Null
  Check (-not (Find 'LoginIdentifier')) 'account without access: reason shown instead of the form'
  Invoke-Control 'WelcomeLogin'
  Wait-Until { Find 'LoginIdentifier' } 'form after switching account' | Out-Null
  Check ((Session-Files).Count -eq 0) 'switch account: form returns, session removed'

  Sign-In 'temppass' $dev.password
  Wait-Until { (Text 'WelcomeTitle') -eq 'Change your password first' } 'temporary-password notice' | Out-Null
  Pass 'temporary password: reason shown'
  Stop-App

  # A damaged session file must lead back to the form, not to a crash.
  foreach ($file in Session-Files) { [IO.File]::WriteAllBytes($file.FullName, [byte[]](1, 2, 3)) }
  Start-App
  Wait-Until { Find 'LoginIdentifier' } 'form with damaged session file' | Out-Null
  Pass 'damaged session file: back to the form'
}
catch { $script:failed++; Write-Output "FAIL $($_.Exception.Message)" }
finally {
  Stop-App
  if (-not $server.HasExited) { Stop-Process -Id $server.Id -Force }
}
if ($script:failed) { Write-Output "$script:failed check(s) failed"; exit 1 }
Write-Output 'PASS: sign-in flow'
