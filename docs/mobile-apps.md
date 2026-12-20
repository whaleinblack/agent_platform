# iOS and Android apps: plan

Status: planned, not started. The apps do everything the phone web page does (`https://chufa.wang/agents`), and no more
for their first release. This document records the plan so the work can start from it.

## Scope of the first release

Everything the web page offers on a phone, with the same server API and no new server work:

- Sign-in with the chufa.wang account (see Sign-in), sign-out, the control panel: account, paired computers and cloud
  services, signed-in clients, and the usage left on each computer's coding clients (`GET /api/devices`, `quota`).
- Projects: list, switch, create, settings, members, local folders per computer, rules, roadmap (read).
- Agent page: list and grid, wake light, owner and computer, model and effort, model history, subagent count, leaving a
  project, cancelling a session.
- Messages: the full-screen conversation with archives by day and week, @ and 调度 (request), quotes, reactions,
  attachments (camera and files), mentions of the user, drafts.
- Board, events, project requests (approve or refuse an agent's `create_project`), pairing a computer by code.
- Notifications: only for messages that mention the user (same rule as AgentDesk since 0.6.9).

Not in the first release: running agents or the local service on the phone, remote jobs (`docs/remote-jobs.md`) beyond
approving them, offline editing.

## Approach

One shared code base that reuses the web page rather than two native rewrites:

| Option | For | Against |
| --- | --- | --- |
| Native shell (Swift + Kotlin) around the existing page, with native sign-in, push and share | The page already works on phones; every web fix ships to the apps the same day; small native code | Needs care for keyboard, safe areas and back navigation; app review wants real native value (push, share, camera) |
| React Native or Flutter rewrite | Native feel | A second UI to keep in step with the web page and AgentDesk (AGENTS.md asks to keep them consistent) |

Recommendation: the native shell. `public/` is plain browser modules with no build step, so the shell loads the
same files from `https://chufa.wang/agents/` (with a bundled copy for the first start and for app review), and adds:

1. Sign-in: the app-session flow AgentDesk uses (`/?app-login=PORT.STATE.CHALLENGE`, PKCE), with the system browser
   (ASWebAuthenticationSession / Custom Tabs) and a custom-scheme or App Link return instead of a loopback port. The
   token (`app_…`) is kept in the Keychain / Android Keystore and sent as `Authorization: Bearer`; the page asks the
   shell for it through a small bridge instead of a cookie.
2. Push: a server endpoint registers device push tokens per app session (`POST /api/app-sessions/current/push`), and
   the server sends APNs / FCM for mentions of the user only. This is the one server addition.
3. Share and camera: the system share sheet into a message's attachments; photos through the same upload API.
4. Safe areas, keyboard and back: the phone chat layout (`body.chatting`) already keeps the field at the bottom; the
   shell adds `viewport-fit=cover` and maps the system back gesture to closing dialogs, then to the previous tab.

## Steps

1. Server: push token registration and delivery for mentions; app-session names per platform.
2. Page: a `shell` bridge (token, push permission, share in, open external links) that is absent in browsers.
3. iOS shell (Swift, WKWebView), then Android shell (Kotlin, WebView), sharing the bundled page copy.
4. Tests: the browser suites at phone sizes stay the main check; each shell gets a smoke test for sign-in, push and
   share on a simulator / emulator with temporary state.
5. Store listings, privacy labels (no tracking; account name and messages only), TestFlight and internal testing.
