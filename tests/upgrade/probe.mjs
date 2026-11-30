import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, statSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';

const origin = 'https://pilotdeck.test:4443';
const issuer = 'https://idp.test:4443';
const home = '/lzcapp/var/PilotDeck';
const dbPath = home + '/auth.db';
const workspace = home + '/upgrade-workspace';
const snapshot = '/evidence/baseline.json';
const phase = process.argv[2];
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
  const file = await json('/api/projects/' + saved.project + '/file?filePath=upgrade.txt', { token });
  assert.equal(file.content, saved.content);
  assert.equal(file.path, workspace + '/upgrade.txt');
  assert.equal(readFileSync(home + '/projects/' + saved.project + '/.cwd', 'utf8').trim(), workspace);
  assert.equal(readFileSync(file.path, 'utf8'), saved.content);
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
  console.log('PASS fresh empty volume offers native setup, registration and password login id=%d', registered.user.id);
} else if (phase === 'baseline') {
  const native = await identify((await passwordLogin(nativeName, process.env.NATIVE_PASSWORD)).token);
  const login = await oidc(oldSub, { legacy: true });
  const user = await identify(login.token);
  assert.notEqual(user.id, native.id);
  await json('/api/user/git-config', { method: 'POST', token: login.token,
    body: { gitName: 'Upgrade Fixture', gitEmail: 'upgrade@example.test' } });
  const { project } = await json('/api/projects/create-workspace', { method: 'POST', token: login.token,
    body: { workspaceType: 'new', path: workspace } });
  const saved = { ...databaseEvidence(), id: user.id, username: user.username, nativeId: native.id,
    project: project.name, content: randomUUID() };
  assert.equal(saved.rows.length, 2);
  const old = saved.rows.find(row => row.id === user.id);
  assert.equal(old.oidc_issuer, issuer);
  assert.equal(old.oidc_sub, oldSub);
  assert.equal(old.git_name, 'Upgrade Fixture');
  await json('/api/projects/' + saved.project + '/file', { method: 'PUT', token: login.token,
    body: { filePath: 'upgrade.txt', content: saved.content } });
  await checkWorkspace(login.token, saved);
  writeFileSync(snapshot, JSON.stringify(saved), { mode: 0o600 });
  console.log('PASS store OIDC id=%d native id=%d issuer=%s sub=%s auth.db inode=%d project=%s',
    user.id, native.id, issuer, oldSub, saved.inode, saved.project);
} else {
  const saved = JSON.parse(readFileSync(snapshot, 'utf8'));
  function checkDatabase() {
    const { rows, inode } = databaseEvidence();
    assert.deepEqual(JSON.parse(JSON.stringify(rows)), saved.rows);
    assert.equal(inode, saved.inode, 'Replaced the original database file');
  }
  checkDatabase();
  const native = await passwordLogin(nativeName, process.env.NATIVE_PASSWORD);
  assert.equal((await identify(native.token)).id, saved.nativeId);
  const login = await oidc(oldSub);
  assert.equal((await identify(login.token)).id, saved.id);
  await checkWorkspace(login.token, saved);
  if (phase === 'candidate') {
    assert.equal(login.canEnroll, true);
    await json('/api/auth/oidc/password', { method: 'POST', token: login.token, cookie: login.cookie,
      body: { password: process.env.ENROLLED_PASSWORD } });
  }
  if (phase === 'restart') assert.equal(login.canEnroll, false);
  const password = await passwordLogin(saved.username, process.env.ENROLLED_PASSWORD);
  assert.equal((await identify(password.token)).id, saved.id);
  await checkWorkspace(password.token, saved);
  await oidc('unknown-sub-with-identical-profile', { denied: true });
  await oidc('unknown-native-match', { denied: true });
  await oidc(oldSub, { denied: true, audience: 'separate-test-client' });
  checkDatabase();
  console.log('PASS %s OIDC and enrolled password id=%d, native id=%d, original DB inode=%d, rows=%d, project=%s, profile collisions and different token audience denied',
    phase, saved.id, saved.nativeId, saved.inode, saved.rows.length, saved.project);
}
