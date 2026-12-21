import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {codexLimits, readQuotas, remaining, shareable} from '../lib/quota.mjs';

async function home(t) {const dir = await mkdtemp(path.join(os.tmpdir(), 'agent-quota-'));t.after(() => rm(dir, {recursive: true, force: true}));return dir;}
const jwt = payload => ['e30', Buffer.from(JSON.stringify(payload)).toString('base64url'), 'sig'].join('.');

test('Claude Code usage is read with its own token, which is never changed or reported', async t => {
  const dir = await home(t), now = Date.parse('2026-12-21T00:00:00Z');await mkdir(path.join(dir, '.claude'));
  await writeFile(path.join(dir, '.claude', '.credentials.json'), JSON.stringify({claudeAiOauth: {accessToken: 'secret-access', refreshToken: 'secret-refresh', expiresAt: now + 3600_000, subscriptionType: 'max'}}));
  await writeFile(path.join(dir, '.claude.json'), JSON.stringify({oauthAccount: {emailAddress: 'ann@example.test'}}));
  const calls = [];
  const fetchImpl = async (url, options) => {calls.push({url, auth: options.headers.Authorization});return new Response(JSON.stringify({five_hour: {utilization: 38, resets_at: '2026-12-21T03:00:00Z'}, seven_day: {utilization: 61.25, resets_at: '2026-12-25T00:00:00Z'}, seven_day_opus: null}), {status: 200});};
  const [claude] = await readQuotas({providers: ['claude'], env: {}, home: dir, fetchImpl, now: () => now});
  assert.deepEqual(calls, [{url: 'https://api.anthropic.com/api/oauth/usage', auth: 'Bearer secret-access'}]);
  assert.equal(claude.plan, 'max');assert.equal(claude.account, 'ann@example.test');
  assert.deepEqual(claude.windows, [{id: '5h', usedPercent: 38, resetsAt: '2026-12-21T03:00:00.000Z'}, {id: '7d', usedPercent: 61.3, resetsAt: '2026-12-25T00:00:00.000Z'}]);
  assert.equal(remaining(claude), 39);assert.doesNotMatch(JSON.stringify(claude), /secret/);assert.equal(shareable([claude])[0].account, undefined);
  // An expired token is reported, not refreshed.
  await writeFile(path.join(dir, '.claude', '.credentials.json'), JSON.stringify({claudeAiOauth: {accessToken: 'old', expiresAt: now - 1}}));
  const [expired] = await readQuotas({providers: ['claude'], env: {}, home: dir, fetchImpl, now: () => now});assert.equal(expired.error, 'token_expired');assert.equal(calls.length, 1);
});

test('Codex limits come from its newest session log, and clients that are not installed are left out', async t => {
  const dir = await home(t),day = path.join(dir, '.codex', 'sessions', '2026', '12', '20');await mkdir(day, {recursive: true});
  await writeFile(path.join(dir, '.codex', 'auth.json'), JSON.stringify({tokens: {id_token: jwt({email: 'ann@example.test', 'https://api.openai.com/auth': {chatgpt_plan_type: 'pro'}}), access_token: 'secret'}}));
  const event = (at, primary, secondary) => JSON.stringify({timestamp: at, type: 'event_msg', payload: {type: 'token_count', rate_limits: {primary, secondary}}});
  await writeFile(path.join(day, 'rollout-a.jsonl'), [event('2026-12-20T10:00:00Z', {used_percent: 10, window_minutes: 300, resets_in_seconds: 600}, {used_percent: 20, window_minutes: 10080, resets_at: 1798000000}), event('2026-12-20T11:00:00Z', {used_percent: 42.5, window_minutes: 300, resets_in_seconds: 3600}, {used_percent: 55, window_minutes: 10080, resets_at: 1798000000}), '{"type":"response_item"}'].join('\n'));
  const quotas = await readQuotas({env: {}, home: dir});
  assert.deepEqual(quotas.map(q => q.id), ['codex'], 'Claude Code is not installed here');
  const [codex] = quotas;assert.equal(codex.plan, 'pro');assert.equal(codex.account, 'ann@example.test');assert.equal(codex.observedAt, '2026-12-20T11:00:00.000Z');
  assert.deepEqual(codex.windows, [{id: '5h', usedPercent: 42.5, resetsAt: '2026-12-20T12:00:00.000Z'}, {id: '7d', usedPercent: 55, resetsAt: new Date(1798000000 * 1000).toISOString()}]);
  assert.doesNotMatch(JSON.stringify(codex), /secret/);assert.equal(codexLimits('not json\n'), null);
});

test('DeepSeek reports its balance for a key the user entered, and Qwen Code what it used', async t => {
  const dir = await home(t);await mkdir(path.join(dir, '.dsh'));await mkdir(path.join(dir, '.qwen', 'usage'), {recursive: true});
  const now = () => new Date(2026, 11, 21, 9, 0).getTime();
  assert.equal((await readQuotas({providers: ['deepseek'], env: {}, home: dir, now}))[0].error, 'no_key', 'installed without a key');
  const calls = [];
  const fetchImpl = async (url, options) => {calls.push([url, options.headers.Authorization]);return new Response(JSON.stringify({is_available: true, balance_infos: [{currency: 'CNY', total_balance: '110.35', granted_balance: '10.00', topped_up_balance: '100.35'}]}));};
  const [deep] = await readQuotas({providers: ['deepseek'], env: {}, home: dir, now, fetchImpl, keys: {deepseek: 'sk-test-key'}});
  assert.deepEqual(calls, [['https://api.deepseek.com/user/balance', 'Bearer sk-test-key']]);
  assert.deepEqual(deep.balances, [{currency: 'CNY', total: 110.35, granted: 10, toppedUp: 100.35}]);assert.doesNotMatch(JSON.stringify(deep), /sk-test-key/);
  const rejected = await readQuotas({providers: ['deepseek'], env: {}, home: dir, now, keys: {deepseek: 'sk-bad'}, fetchImpl: async () => new Response('{}', {status: 401})});assert.equal(rejected[0].error, 'key_rejected');
  await writeFile(path.join(dir, '.qwen', 'settings.json'), JSON.stringify({security: {auth: {selectedType: 'qwen-subscription'}}}));
  const row = (date, tokens) => JSON.stringify({localDate: date, totalTokens: tokens});
  await writeFile(path.join(dir, '.qwen', 'usage', 'token-usage-2026-12.jsonl'), [row('2026-12-20', 500), row('2026-12-21', 100), row('2026-12-21', 50), 'broken'].join('\n'));
  const [qwen] = await readQuotas({providers: ['qwen'], env: {}, home: dir, now});
  assert.equal(qwen.plan, 'subscription');assert.deepEqual(qwen.totals, [{id: 'today', requests: 2, tokens: 150}, {id: 'month', requests: 3, tokens: 650}]);
});
