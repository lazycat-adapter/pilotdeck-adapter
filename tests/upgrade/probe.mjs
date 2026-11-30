import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, statSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';

const origin = 'https://pilotdeck.test:4443';
const issuer = 'https://idp.test:4443';
const home = '/lzcapp/var/PilotDeck';
const phase = process.argv[2];
const state = phase === 'baseline' ? home : home + '/.pilotdeck-state';
const dbPath = state + '/auth.db';
const workspace = home + '/upgrade-workspace';
const snapshot = '/evidence/baseline.json';
const sessionId = 'web:s_6ad9d0d0-89f9-4a91-8fe0-3788ca8ea22a';
const nativeName = 'fixture-native';
const oldSub = 'old-sub';

async function request(path, { method = 'GET', body, token, cookie, headers = {} } = {}) {
  const url = new URL(path, origin);
  assert.ok([origin, issuer].includes(url.origin));
  return fetch(url, { method, redirect: 'manual', signal: AbortSignal.timeout(12000), headers: {
    ...(body ? { 'Content-Type': 'application/json', Origin: origin } : {}),
    ...(token ? { Authorization: 'Bearer ' + token } : {}),
    ...(cookie ? { Cookie: cookie } : {}), ...headers,
  }, body: body ? JSON.stringify(body) : undefined });
}

async function json(path, options = {}) {
  const result = await request(path, options);
  assert.ok(result.ok, (options.method || 'GET') + ' ' + path + ' returned ' + result.status);
  return result.json();
}

async function ready() {
  for (let i = 0; i < 90; i++) {
    try {
      if ((await request('/health')).ok) return;
    } catch { /* Wait for container startup and DNS. */ }
    await delay(1000);
  }
  throw new Error('App failed its HTTPS health check');
}

// The simulated browser sends application cookies only to the application.
async function oidc(sub, { legacy = false, denied = false, audience = 'upgrade-client' } = {}) {
  const jar = new Map();
  const cookie = () => [...jar].map(([key, value]) => key + '=' + value).join('; ');
  function capture(response) {
    for (const header of response.headers.getSetCookie()) {
      const [nameValue] = header.split(';');
      const split = nameValue.indexOf('=');
      const key = nameValue.slice(0, split), value = nameValue.slice(split + 1);
      if (value) jar.set(key, value);
      else jar.delete(key);
    }
  }
  const start = await request('/api/auth/oidc/login');
  assert.ok([302, 303].includes(start.status), 'OIDC start returned ' + start.status);
  capture(start);
  const auth = new URL(start.headers.get('location'), origin);
  assert.equal(auth.origin, issuer);
  if (!legacy) {
    assert.equal(auth.searchParams.get('code_challenge_method'), 'S256');
    assert.ok(auth.searchParams.get('nonce'));
  }
  const authorized = await request(auth, { headers: { 'x-fixture-sub': sub, 'x-fixture-audience': audience } });
  assert.equal(authorized.status, 302);
  const callback = new URL(authorized.headers.get('location'));
  assert.equal(callback.origin, origin);
  const complete = await request(callback, { cookie: cookie() });
  if (denied) {
    assert.equal(complete.status, 403, 'Expected provider identity to be refused');
    return;
  }
  assert.ok([302, 303].includes(complete.status), 'OIDC callback returned ' + complete.status);
  capture(complete);
  const target = new URL(complete.headers.get('location'), origin);
  assert.equal(target.origin, origin);
  if (legacy) {
    assert.ok(target.searchParams.has('token'), 'Store OIDC callback failed');
    return { token: target.searchParams.get('token') };
  }
  assert.equal(target.pathname, '/api/auth/oidc/finish');
  assert.ok(!target.searchParams.has('token'));
  assert.equal((await request(target, { cookie: cookie() })).status, 200);
  const session = await request('/api/auth/oidc/session', { method: 'POST', body: {}, cookie: cookie() });
  assert.equal(session.status, 200, 'Could not redeem OIDC session');
  capture(session);
  return { ...await session.json(), cookie: cookie() };
}

async function passwordLogin(username, password) {
  return json('/api/auth/login', { method: 'POST', body: { username, password } });
}

async function identify(token) {
  assert.ok(typeof token === 'string' && token.length > 0, 'Login returned no bearer token');
  return (await json('/api/auth/user', { token })).user;
}

function databaseEvidence() {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    const rows = db.prepare('SELECT id, username, oidc_issuer, oidc_sub, git_name FROM users ORDER BY id').all();
    return { rows, inode: statSync(dbPath).ino };
  } finally {
    db.close();
  }
}

async function checkWorkspace(token, saved) {
  const profile = await json('/api/user/git-config', { token });
  assert.equal(profile.gitName, 'Upgrade Fixture');
  assert.equal(profile.gitEmail, 'upgrade@example.test');
  const result = await request('/api/projects/' + saved.project + '/file?filePath=upgrade.txt', { token });
  const file = await result.json();
  assert.equal(result.status, 200, 'Registered workspace read failed: ' + (file.error?.code || result.status));
  assert.equal(file.content, saved.content);
  assert.equal(file.path, workspace + '/upgrade.txt');
  assert.equal(readFileSync(state + '/projects/' + saved.project + '/.cwd', 'utf8').trim(), workspace);
  assert.equal(readFileSync(file.path, 'utf8'), saved.content);
}

async function configureStoreModel(token) {
  const url = issuer + '/model/v1', apiKey = process.env.MODEL_KEY;
  const config = { schemaVersion: 1, agent: { model: 'fixture/chat' }, model: { providers: { fixture: {
    protocol: 'openai', url, apiKey, models: { chat: { capabilities: { maxOutputTokens: 4096 } } },
  } } } };
  const checked = await json('/api/config/test-connection', { method: 'POST', token,
    body: { providerType: 'openai', baseUrl: url, apiKey, model: 'chat' } });
  assert.equal(checked.ok, true, 'Store could not reach the internal model fixture');
  await json('/api/config', { method: 'PUT', token, body: { raw: JSON.stringify(config) } });
  assert.equal((await json('/api/config', { token })).config.agent.model, 'fixture/chat');
}

async function checkGeneralHistory(token) {
  const projectId = state.split('/').filter(Boolean).join('-');
  const transcript = readFileSync(state + '/projects/' + projectId + '/chats/' + sessionId + '.jsonl');
  const projects = await json('/api/projects', { token });
  const general = projects.find(project => project.name === 'general');
  assert.equal(general?.path, state);
  assert.ok(general.sessions.some(session => session.id === sessionId), 'General view is missing legacy history');
  const result = await json('/api/sessions/' + encodeURIComponent(sessionId) + '/messages?projectPath=' +
    encodeURIComponent(general.path), { token });
  const messages = result.messages.filter(item => item.kind === 'text').map(item => [item.role, item.content]);
  assert.deepEqual(messages, [['user', 'Remember this General conversation.'],
    ['assistant', 'The original General history is here.']]);
  return createHash('sha256').update(transcript).digest('hex');
}

async function checkGeneralWorkspace(token) {
  const settings = await json('/api/settings/general-workspace', { token });
  assert.equal(settings.unavailable, false);
  assert.equal(settings.effectiveDirectory, home + '/PilotDeckGeneral');
  const marker = JSON.parse(readFileSync(settings.effectiveDirectory + '/.pilotdeck-workspace', 'utf8'));
  assert.equal(marker.product, 'PilotDeck');
  assert.ok(marker.id);
}

await ready();
const status = await json('/api/auth/status');
assert.notEqual(status.authDisabled, true);
assert.equal((await request('/api/auth/user')).status, 401);
if (phase === 'fresh') {
  assert.equal(status.needsSetup, true);
  const link = await request('/api/auth/oidc/link.js');
  assert.equal(link.status, 200);
  assert.equal((await link.text()).trim(), '');
  assert.equal((await request('/api/auth/oidc/login')).status, 403);
  const account = { username: 'fresh-native', password: process.env.NATIVE_PASSWORD };
  const registered = await json('/api/auth/register', { method: 'POST', body: account });
  const loggedIn = await passwordLogin(account.username, account.password);
  assert.equal((await identify(loggedIn.token)).id, registered.user.id);
  const onboarding = await json('/api/user/onboarding-status', { token: loggedIn.token });
  assert.equal(onboarding.hasCompletedOnboarding, false);
  assert.equal(onboarding.configuration.state, 'needs_configuration');
  await checkGeneralWorkspace(loggedIn.token);
  console.log('PASS fresh empty volume offers native setup, registration and password login id=%d', registered.user.id);
} else if (phase === 'placeholder') {
  const saved = JSON.parse(readFileSync(snapshot, 'utf8'));
  const login = await oidc(oldSub);
  assert.equal((await identify(login.token)).id, saved.id);
  const onboarding = await json('/api/user/onboarding-status', { token: login.token });
  assert.equal(onboarding.configuration.state, 'needs_configuration');
  assert.equal(onboarding.configuration.reason, 'legacy_placeholder');
  assert.equal(onboarding.hasCompletedOnboarding, false);
  assert.equal(readFileSync(state + '/pilotdeck.yaml', 'utf8'), readFileSync('/evidence/untouched-store.yaml', 'utf8'));
  await checkWorkspace(login.token, saved);
  assert.equal(await checkGeneralHistory(login.token), saved.historyHash);
  console.log('PASS untouched store placeholder config retained, General sidebar and transcript readable before model setup');
} else if (phase === 'baseline') {
  const nativeLogin = await passwordLogin(nativeName, process.env.NATIVE_PASSWORD);
  const native = await identify(nativeLogin.token);
  const untouched = readFileSync(state + '/pilotdeck.yaml', 'utf8');
  assert.ok(untouched.includes('PLACEHOLDER_RUN_ONBOARDING_TO_REPLACE'));
  writeFileSync('/evidence/untouched-store.yaml', untouched, { mode: 0o600 });
  const login = await oidc(oldSub, { legacy: true });
  const user = await identify(login.token);
  assert.notEqual(user.id, native.id);
  await json('/api/user/git-config', { method: 'POST', token: login.token,
    body: { gitName: 'Upgrade Fixture', gitEmail: 'upgrade@example.test' } });
  const { project } = await json('/api/projects/create-workspace', { method: 'POST', token: login.token,
    body: { workspaceType: 'new', path: workspace } });
  const historyHash = await checkGeneralHistory(login.token);
  const saved = { ...databaseEvidence(), historyHash, id: user.id, username: user.username, nativeId: native.id,
    project: project.name, content: randomUUID(), oldOidcToken: login.token, oldNativeToken: nativeLogin.token };
  assert.equal(saved.rows.length, 2);
  const old = saved.rows.find(row => row.id === user.id);
  assert.equal(old.oidc_issuer, issuer);
  assert.equal(old.oidc_sub, oldSub);
  assert.equal(old.git_name, 'Upgrade Fixture');
  await json('/api/projects/' + saved.project + '/file', { method: 'PUT', token: login.token,
    body: { filePath: 'upgrade.txt', content: saved.content } });
  await checkWorkspace(login.token, saved);
  writeFileSync(snapshot, JSON.stringify(saved), { mode: 0o600 });
  await configureStoreModel(nativeLogin.token);
  console.log('PASS store OIDC id=%d native id=%d issuer=%s sub=%s auth.db inode=%d project=%s General history listed and replayed',
    user.id, native.id, issuer, oldSub, saved.inode, saved.project);
} else {
  const saved = JSON.parse(readFileSync(snapshot, 'utf8'));
  function checkDatabase() {
    const { rows, inode } = databaseEvidence();
    assert.deepEqual(JSON.parse(JSON.stringify(rows)), saved.rows);
    assert.equal(inode, saved.inode, 'Replaced the original database file');
  }
  checkDatabase();
  assert.equal((await identify(saved.oldNativeToken)).id, saved.nativeId);
  assert.equal((await identify(saved.oldOidcToken)).id, saved.id);
  const native = await passwordLogin(nativeName, process.env.NATIVE_PASSWORD);
  assert.equal((await identify(native.token)).id, saved.nativeId);
  const login = await oidc(oldSub);
  assert.equal((await identify(login.token)).id, saved.id);
  if (phase === 'candidate') {
    assert.equal(login.canEnroll, true);
    await json('/api/auth/oidc/password', { method: 'POST', token: login.token, cookie: login.cookie,
      body: { password: process.env.ENROLLED_PASSWORD } });
  }
  if (phase === 'restart') assert.equal(login.canEnroll, false);
  const password = await passwordLogin(saved.username, process.env.ENROLLED_PASSWORD);
  assert.equal((await identify(password.token)).id, saved.id);
  await oidc('unknown-sub-with-identical-profile', { denied: true });
  await oidc('unknown-native-match', { denied: true });
  await oidc(oldSub, { denied: true, audience: 'separate-test-client' });
  checkDatabase();
  await checkWorkspace(login.token, saved);
  await checkWorkspace(password.token, saved);
  const onboarding = await json('/api/user/onboarding-status', { token: login.token });
  assert.equal(onboarding.configuration.state, 'ready', 'The configured store model did not survive upgrade');
  assert.equal(await checkGeneralHistory(login.token), saved.historyHash);
  await checkGeneralWorkspace(login.token);
  // The volume root contains private state. Registering it must not enable browsing.
  const originalRoot = await request('/api/projects/create-workspace', { method: 'POST', token: login.token,
    body: { workspaceType: 'existing', path: home } });
  if (originalRoot.ok) {
    const { project } = await originalRoot.json();
    const blocked = await request('/api/projects/' + project.name + '/files', { token: login.token });
    assert.equal(blocked.status, 403, 'Original volume root was exposed via the project browser');
  } else {
    assert.ok([400, 403].includes(originalRoot.status), 'Unexpected volume-root registration result');
  }
  console.log('PASS %s both existing sessions retained, OIDC and enrolled password id=%d, native id=%d, original DB inode=%d, rows=%d, project=%s, General history and execution directory verified, state root and account collisions denied',
    phase, saved.id, saved.nativeId, saved.inode, saved.rows.length, saved.project);
}
