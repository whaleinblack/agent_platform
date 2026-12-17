# AgentDesk — native desktop client

A native WPF client for the agent coordination platform with the same features and look as the web page.
The web page stays the way to check progress from other devices.

- **Stack:** WPF on the .NET Framework 4.8 that ships with Windows 10/11. Nothing to install on user machines.
- **One source for the look and text:** `tools/export-assets.mjs` exports these on every build:
  - colour tokens from `public/styles.css`;
  - the lucide icons used by the page (`public/icons.js`), plus `tools/extra-icons.json`;
  - the zh/ja/en catalog from `public/index.html`, plus desktop-only strings in `i18n.desktop.json`.
- **Same API and behaviour as `public/app.js`:**
  - a single-flight sync every 2 seconds;
  - keyed list updates;
  - the same error codes, drafts and conflict handling.
- **Desktop extras:**
  - tray icon with close-to-tray;
  - start with Windows;
  - tray alerts when a project turns yellow or red;
  - one-click updates, using the Whale Soundboard updater flow.

## Build

Requires Visual Studio Build Tools (MSBuild) and Node.js. No targeting pack is needed.

```powershell
powershell -ExecutionPolicy Bypass -File desktop\Build.ps1      # → desktop\bin\Package\AgentDesk.exe
```

## Window tests

```powershell
powershell -ExecutionPolicy Bypass -File desktop\tests\run.ps1 chat layout board drag dialogs pictures roadmap release speech bridge sign-in
```

`run.ps1` runs them on a separate, hidden Windows desktop, so they never take the mouse, the keyboard or the focus of
whoever is using the computer. Do not start the `*.uia.ps1` files directly while someone works here.

## Develop against a local server

`scripts/desktop-dev-server.mjs` runs the real server in online mode with:

- a fake central identity;
- temporary state;
- synthetic projects, agents, notes and messages.

It never touches production.

```powershell
node scripts\desktop-dev-server.mjs --port 48793     # prints {"base": …, "cookie": …}
desktop\bin\Package\AgentDesk.exe --base http://127.0.0.1:48793/agents --dev-cookie <cookie>
```

Check options:

- `--theme dark|light|system`
- `--lang zh|ja|en`
- `--tab agents|board|roadmap|rules|messages|events`
- `--select-agent ID`
- `--dialog settings|members|devices|dirs|delete|new|note|about|bridge`
- `--bridge-port PORT` runs the local service in checks (needs `AGENTDESK_DATA`)
- `--screenshot out.png` renders the window after the first sync, then exits.

## Local service

The app starts `mcp.mjs serve` and restarts it after a crash (`Core/BridgeHost.cs`). It holds the platform connection for
all local agents, serves MCP, syncs Git workspaces and resumes sessions after a restart. See `docs/mcp.md`.

Packages contain the service in `bridge\` with a signed Node.js runtime; development builds use the repository and the
installed Node.js. `tests\bridge.uia.ps1` covers it end to end.

## Layout

Handles between the parts of the window change the project list, the side pane, the space above the tabs and the
message field (`MainWindow.Layout.cs`, same behaviour as `public/layout.js`); `A−`/`A+` or Ctrl+wheel change the chat
text. Sizes are stored under `layout` in `settings.json`, in the browser under `agent-coordinator.layout`. A double
click on a handle restores its default. `tests\layout.uia.ps1` and `tests/layout.browser.cjs` cover both.

## Sign-in

The form sends the account and password to `/account/api/login` over HTTPS, the same request the chufa.wang account page makes, and the server verifies them. The app refuses to send a password over plain HTTP, except to a local dev server.

- The password is never stored.
- The returned `chufa_session` cookie is kept in `%APPDATA%\AgentDesk\session-*.bin`, encrypted for the Windows user with DPAPI, so restarts stay signed in.
- Signing out revokes the session centrally and deletes the file.
- Writes use the session's CSRF token, like the web page. No server change is needed.

`tests\sign-in.uia.ps1` drives the real window through UI Automation against the dev server. It covers wrong password, rate limit, restart, sign-out, denied accounts and a damaged session file. Set `AGENTDESK_DATA` to use a temporary settings folder.

## Release

```powershell
powershell -ExecutionPolicy Bypass -File desktop\Package.ps1 -Notes "What changed"
```

This writes two files to `desktop\dist\`:

- `AgentDesk-<version>-Portable.zip`
- `version.json` — `{version, downloadUrl, notes, sha256}`

`deploy/publish-client.py` puts both into `https://chufa.wang/agents/downloads/`; the web page shows the download button
once they are there. `LET_AI_README.md` in the package tells an AI assistant how to set everything up. The app:

- only accepts packages from that folder;
- verifies the SHA-256;
- checks that `AgentDesk.exe` has the manifest version.

`AgentDesk.Updater.exe` then swaps the program files after the app exits, rolling back on failure.

Updates install themselves unless the user turns that off: the server names the
published version with every synchronisation (an orange dot on the settings button; a client that was off learns of it when
it is back), and the app also checks at start and every six hours. It downloads in the
background, and replaces itself after a minute in which no agent of this computer worked and the user was not busy in the
app (`MainWindow.Updates.cs`). A version is tried once this way. Development builds are never replaced.
`tests\auto-update.ps1` checks all of it with a build that calls itself 0.0.1.

To release a new version, bump `BuildInfo.Version` in `Properties/BuildInfo.cs`.

## Dictation

The microphone beside the message field turns speech into text on the computer itself (`Core\Dictation.cs`,
`Core\Microphone.cs`, `MainWindow.Speech.cs`): Chinese, English and Japanese, with punctuation, by SenseVoice Small through
sherpa-onnx on the processor. Sound is never uploaded or stored; the words go into the field and are sent only by the user.

The engine and model (170 MB) are not part of the package. The app offers the download at the first use and keeps the files
in `%LOCALAPPDATA%\AgentDesk\Speech`; settings can delete them. `Package-Speech.ps1` builds the archive and
`deploy/publish-speech.py` puts it into the download folder. Its hash is compiled into the app (`Core\SpeechPack.cs`).

## Roadmap page

`Controls\WebPage.cs` shows the agent-authored HTML with Edge WebView2, which is part of Windows 11 and current Windows 10;
without it the tab offers the browser. The page runs no scripts of its own, loads nothing from elsewhere and opens links
only in the browser. Microsoft's libraries (`Libraries\WebView2`, from the NuGet package `Microsoft.Web.WebView2`
1.0.4402.50) are embedded in `AgentDesk.exe`, because installed versions skip unknown files in an update. The browser's
profile is in `%LOCALAPPDATA%\AgentDesk\WebView2`; its processes end 30 seconds after the tab is left.
