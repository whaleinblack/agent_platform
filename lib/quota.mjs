// Remaining usage of the coding clients signed in on this computer, read where the clients keep it. Nothing here signs
// in, refreshes or rewrites a client's credentials: an expired token is reported, and the client renews it itself.
//   claude  Claude Code: ~/.claude/.credentials.json, then the usage of that subscription from Anthropic.
//   codex   Codex: the rate limits that Codex itself records in its newest session log (no network).
//   deepseek  DeepSeek: the account balance (CNY) for an API key the user entered in AgentDesk; DeepSeek Harness signs in
//             through its own web session, which is never read.
//   qwen    Qwen Code: no limit is published, so today's and this month's requests and tokens from its usage log.
// Only percentages, reset times and the plan leave this computer; the account name stays with its owner.
import {open, readFile, readdir, stat} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const PROVIDERS = {claude: 'Claude Code', codex: 'Codex', deepseek: 'DeepSeek', qwen: 'Qwen Code'};
const TIMEOUT_MS = 10_000;
const clean = value => typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f]/g, '').slice(0, 120) : '';
const percent = value => Number.isFinite(value) ? Math.max(0, Math.min(100, Math.round(value * 10) / 10)) : null;
const iso = value => {const at = typeof value === 'number' ? new Date(value < 1e12 ? value * 1000 : value) : value ? new Date(value) : null;return at && Number.isFinite(at.getTime()) ? at.toISOString() : null;};
const readJson = async file => JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
const exists = async file => !!(await stat(file).catch(() => null));
// A window by its length: 300 minutes is the five-hour window, 10080 the week.
const windowName = minutes => minutes === 300 ? '5h' : minutes === 10080 ? '7d' : minutes >= 1440 && minutes % 1440 === 0 ? minutes / 1440 + 'd' : minutes >= 60 && minutes % 60 === 0 ? minutes / 60 + 'h' : minutes + 'm';

function claudeFolder(env, home) {return env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');}
async function claude({env, home, fetchImpl, now}) {
  const folder = claudeFolder(env, home), file = path.join(folder, '.credentials.json');
  if (!await exists(folder)) return null;
  const result = {id: 'claude', name: PROVIDERS.claude, windows: []};
  let oauth;try {oauth = (await readJson(file)).claudeAiOauth;} catch {return {...result, error: 'not_signed_in'};}
  if (!oauth?.accessToken) return {...result, error: 'not_signed_in'};
  result.plan = clean(oauth.subscriptionType || '');
  try {const profile = await readJson(env.CLAUDE_CONFIG_DIR ? path.join(folder, '.claude.json') : path.join(home, '.claude.json'));result.account = clean(profile.oauthAccount?.emailAddress || profile.oauthAccount?.displayName || '');} catch { /* The account name is optional. */ }
  if (Number.isFinite(oauth.expiresAt) && oauth.expiresAt <= now()) return {...result, error: 'token_expired'};
  let response;
  try {
    response = await fetchImpl('https://api.anthropic.com/api/oauth/usage', {headers: {Authorization: 'Bearer ' + oauth.accessToken, 'anthropic-beta': 'oauth-2025-04-20', Accept: 'application/json'}, signal: AbortSignal.timeout(TIMEOUT_MS)});
  } catch {return {...result, error: 'unreachable'};}
  if (response.status === 401 || response.status === 403) return {...result, error: 'token_expired'};
  if (!response.ok) return {...result, error: 'http_' + response.status};
  const usage = await response.json().catch(() => null);if (!usage || typeof usage !== 'object') return {...result, error: 'unreadable'};
  for (const [key, id] of [['five_hour', '5h'], ['seven_day', '7d'], ['seven_day_opus', '7d-opus'], ['seven_day_sonnet', '7d-sonnet']]) {
    const item = usage[key], used = percent(item?.utilization);
    if (used !== null) result.windows.push({id, usedPercent: used, ...(iso(item.resets_at) ? {resetsAt: iso(item.resets_at)} : {})});
  }
  return result;
}

function codexFolder(env, home) {return env.CODEX_HOME || path.join(home, '.codex');}
// The account and plan come from the ID token that Codex keeps; the token is not used for anything else.
function codexAccount(auth) {
  try {
    const payload = JSON.parse(Buffer.from(String(auth?.tokens?.id_token || '').split('.')[1] || '', 'base64url').toString('utf8'));
    return {account: clean(payload.email || ''), plan: clean(payload['https://api.openai.com/auth']?.chatgpt_plan_type || '')};
  } catch {return {account: '', plan: auth?.OPENAI_API_KEY ? 'api-key' : ''};}
}
// The newest session logs, newest first: sessions/YYYY/MM/DD/rollout-*.jsonl.
async function newestLogs(folder, limit = 5) {
  const found = [];
  const walk = async (dir, depth) => {
    const names = (await readdir(dir).catch(() => [])).sort().reverse();
    for (const name of names) {
      if (found.length >= limit) return;
      const full = path.join(dir, name);
      if (depth < 3) {if (/^\d+$/.test(name)) await walk(full, depth + 1);}
      else if (name.endsWith('.jsonl')) found.push(full);
    }
  };
  await walk(path.join(folder, 'sessions'), 0);
  const stats = await Promise.all(found.map(async file => ({file, at: (await stat(file).catch(() => null))?.mtimeMs || 0})));
  return stats.sort((a, b) => b.at - a.at).map(item => item.file);
}
async function tail(file, bytes = 512 * 1024) {
  const handle = await open(file, 'r');
  try {const {size} = await handle.stat(), start = Math.max(0, size - bytes), buffer = Buffer.alloc(size - start);await handle.read(buffer, 0, buffer.length, start);return buffer.toString('utf8');}
  finally {await handle.close();}
}
export function codexLimits(text) {
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('rate_limits')) continue;
    let line;try {line = JSON.parse(lines[i]);} catch {continue;}
    const limits = line.payload?.rate_limits || line.payload?.info?.rate_limits || line.rate_limits;if (!limits || typeof limits !== 'object') continue;
    const observed = Date.parse(line.timestamp || '') || null, windows = [];
    for (const key of ['primary', 'secondary']) {
      const item = limits[key], used = percent(item?.used_percent);if (used === null) continue;
      const minutes = Number.isFinite(item.window_minutes) ? item.window_minutes : null;
      const resetsAt = iso(item.resets_at) || (observed && Number.isFinite(item.resets_in_seconds) ? new Date(observed + item.resets_in_seconds * 1000).toISOString() : null);
      windows.push({id: minutes ? windowName(minutes) : key, usedPercent: used, ...(resetsAt ? {resetsAt} : {})});
    }
    if (windows.length) return {windows, observedAt: observed ? new Date(observed).toISOString() : null};
  }
  return null;
}
async function codex({env, home}) {
  const folder = codexFolder(env, home);
  if (!await exists(folder)) return null;
  let auth;try {auth = await readJson(path.join(folder, 'auth.json'));} catch {return {id: 'codex', name: PROVIDERS.codex, windows: [], error: 'not_signed_in'};}
  const result = {id: 'codex', name: PROVIDERS.codex, windows: [], ...codexAccount(auth)};
  for (const file of await newestLogs(folder)) {
    const found = codexLimits(await tail(file).catch(() => ''));
    if (found) return {...result, windows: found.windows, ...(found.observedAt ? {observedAt: found.observedAt} : {})};
  }
  return {...result, error: 'no_usage_yet'};
}

// GET /user/balance: {is_available, balance_infos: [{currency, total_balance, granted_balance, topped_up_balance}]}.
async function deepseek({home, keys, fetchImpl}) {
  const key = typeof keys?.deepseek === 'string' ? keys.deepseek : '';
  if (!key && !await exists(path.join(home, '.dsh'))) return null;
  const result = {id: 'deepseek', name: PROVIDERS.deepseek, windows: []};
  if (!key) return {...result, error: 'no_key'};
  let response;
  try {response = await fetchImpl('https://api.deepseek.com/user/balance', {headers: {Authorization: 'Bearer ' + key, Accept: 'application/json'}, signal: AbortSignal.timeout(TIMEOUT_MS)});}
  catch {return {...result, error: 'unreachable'};}
  if (response.status === 401 || response.status === 403) return {...result, error: 'key_rejected'};
  if (!response.ok) return {...result, error: 'http_' + response.status};
  const data = await response.json().catch(() => null), amount = value => {const n = Number(value);return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;};
  const balances = (Array.isArray(data?.balance_infos) ? data.balance_infos : []).filter(b => /^[A-Z]{3}$/.test(b?.currency) && amount(b.total_balance) !== null).slice(0, 4)
    .map(b => ({currency: b.currency, total: amount(b.total_balance), ...(amount(b.granted_balance) !== null ? {granted: amount(b.granted_balance)} : {}), ...(amount(b.topped_up_balance) !== null ? {toppedUp: amount(b.topped_up_balance)} : {})}));
  return balances.length ? {...result, balances, ...(data.is_available === false ? {error: 'insufficient'} : {})} : {...result, error: 'unreadable'};
}
// Qwen Code writes one line per model call to ~/.qwen/usage/token-usage-YYYY-MM.jsonl, with its local date.
async function qwen({env, home, now}) {
  const folder = env.QWEN_HOME || path.join(home, '.qwen');
  if (!await exists(folder)) return null;
  const result = {id: 'qwen', name: PROVIDERS.qwen, windows: []};
  try {const auth = (await readJson(path.join(folder, 'settings.json'))).security?.auth?.selectedType;if (auth) result.plan = clean(String(auth).replace(/^qwen-/, ''));} catch { /* The plan is optional. */ }
  const at = new Date(now()), pad = n => String(n).padStart(2, '0'), month = at.getFullYear() + '-' + pad(at.getMonth() + 1), today = month + '-' + pad(at.getDate());
  let text;try {text = await readFile(path.join(folder, 'usage', 'token-usage-' + month + '.jsonl'), 'utf8');} catch {return {...result, error: 'no_usage_yet'};}
  const totals = {today: {requests: 0, tokens: 0}, month: {requests: 0, tokens: 0}};
  for (const line of text.split('\n')) {
    let row;try {row = JSON.parse(line);} catch {continue;}
    const tokens = Number.isFinite(row.totalTokens) ? row.totalTokens : 0;
    totals.month.requests++;totals.month.tokens += tokens;
    if (row.localDate === today) {totals.today.requests++;totals.today.tokens += tokens;}
  }
  return {...result, totals: [{id: 'today', ...totals.today}, {id: 'month', ...totals.month}]};
}

const READERS = {claude, codex, deepseek, qwen};
// Every provider that is installed here; one that fails reports its error instead of hiding the others.
// keys holds what the user entered in AgentDesk for providers without a local sign-in (DeepSeek's API key).
export async function readQuotas({providers = Object.keys(READERS), env = process.env, home = os.homedir(), fetchImpl = fetch, now = Date.now, keys = {}} = {}) {
  const checkedAt = new Date(now()).toISOString();
  const results = await Promise.all(providers.filter(id => READERS[id]).map(id => READERS[id]({env, home, fetchImpl, now, keys}).catch(() => ({id, name: PROVIDERS[id], windows: [], error: 'unreadable'}))));
  return results.filter(Boolean).map(item => ({...item, checkedAt}));
}
// What another person or agent may see: no account names.
export const shareable = providers => providers.map(({account, ...rest}) => rest);
// The smallest remaining share of any window, for sorting agents by how much they can still do.
export const remaining = provider => provider?.windows?.length ? Math.round(100 - Math.max(...provider.windows.map(w => w.usedPercent))) : null;
