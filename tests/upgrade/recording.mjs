// Data-only recording of the synthetic store baseline. The app container must
// be stopped while capturing or restoring this named test volume.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomBytes, createHash } from 'node:crypto';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { gzipSync, gunzipSync } from 'node:zlib';
const requireUI = createRequire('/app/ui/package.json');
const jwt = requireUI('jsonwebtoken');
const bcrypt = requireUI('bcrypt');

const home = '/lzcapp/var/PilotDeck';
const evidence = '/evidence/baseline.json';
const sessionId = 'web:s_6ad9d0d0-89f9-4a91-8fe0-3788ca8ea22a';
const project = 'lzcapp-var-PilotDeck-upgrade-workspace';
const files = {
  cwd: home + '/projects/' + project + '/.cwd',
  workspaceFile: home + '/upgrade-workspace/upgrade.txt',
  history: home + '/projects/lzcapp-var-PilotDeck/chats/' + sessionId + '.jsonl',
};
const origin = { version: 1, package: 'cloud.lazycat.app.pilotdeck', storeVersion: '0.1.0',
  storeLpkSha256: process.env.STORE_LPK_SHA, storeImage: process.env.STORE_IMAGE };
const sessionOptions = { algorithms: ['HS256'] };
const hash = value => createHash('sha256').update(value).digest('hex');
const load = path => JSON.parse(readFileSync(path, 'utf8'));

function emptyOtherTables(db, erase) {
  const names = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name!='users'").all();
  for (const { name } of names) {
    assert.match(name, /^[a-z_]+$/);
    if (erase) db.exec('DELETE FROM "' + name + '"');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM "' + name + '"').get().n, 0);
  }
}

function checkAccounts(db) {
  const allowed = new Set(['id', 'username', 'password_hash', 'email', 'oidc_sub', 'oidc_issuer',
    'created_at', 'last_login', 'is_active', 'git_name', 'git_email', 'has_completed_onboarding']);
  assert.ok(db.prepare('PRAGMA table_info(users)').all().every(column => allowed.has(column.name)));
  const rows = db.prepare('SELECT * FROM users ORDER BY id').all();
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.equal(row.password_hash, 'set-at-replay');
    assert.ok([null, 'fixture-native', 'upgrade-user', 'Upgrade Fixture'].includes(row.git_name));
    assert.ok([null, 'upgrade@example.test'].includes(row.git_email));
  }
  assert.deepEqual(rows.map(row => [row.id, row.username, row.email, row.oidc_issuer, row.oidc_sub]), [
    [1, 'fixture-native', 'native@example.test', null, null],
    [2, 'upgrade-user', 'upgrade@example.test', 'https://idp.test:4443', 'old-sub'],
  ]);
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
}

if (process.argv[2] === 'capture') {
  const saved = load(evidence);
  assert.equal(saved.project, project);
  const oldDb = new DatabaseSync(home + '/auth.db', { readOnly: true });
  oldDb.exec("VACUUM INTO '/tmp/generated.db'");
  oldDb.close();
  const db = new DatabaseSync('/tmp/generated.db');
  db.exec('PRAGMA foreign_keys=OFF; PRAGMA secure_delete=ON');
  emptyOtherTables(db, true);
  db.exec("UPDATE users SET password_hash='set-at-replay'");
  checkAccounts(db);
  db.exec("VACUUM INTO '/tmp/sanitized.db'"); // Excludes freelist pages and deleted keys.
  db.close();
  const sessions = {};
  for (const key of ['oldNativeToken', 'oldOidcToken']) {
    const payload = jwt.verify(saved[key], process.env.JWT_SECRET, sessionOptions);
    assert.deepEqual(Object.keys(payload).sort(), ['exp', 'iat', 'userId', 'username']);
    sessions[key] = { userId: payload.userId, username: payload.username, ttl: payload.exp - payload.iat };
  }
  const contents = Object.fromEntries(Object.entries(files).map(([name, path]) => [name, readFileSync(path, 'utf8')]));
  assert.equal(contents.cwd, home + '/upgrade-workspace');
  assert.equal(hash(contents.history), saved.historyHash);
  // Whitelist public fixture fields. Never serialize the original bearer tokens or secrets.
  const baseline = { id: saved.id, username: saved.username, nativeId: saved.nativeId, rows: saved.rows,
    historyHash: saved.historyHash, content: saved.content, project };
  const config = readFileSync(home + '/pilotdeck.yaml', 'utf8');
  assert.equal(config.split(process.env.MODEL_KEY).length, 2);
  const untouchedConfig = readFileSync('/evidence/untouched-store.yaml', 'utf8');
  assert.ok(untouchedConfig.includes('PLACEHOLDER_RUN_ONBOARDING_TO_REPLACE'));
  const modelConfig = config.replace(process.env.MODEL_KEY, 'SET_MODEL_KEY_AT_REPLAY');
  assert.ok(modelConfig.includes('https://idp.test:4443/model/v1'));
  const sqlite = readFileSync('/tmp/sanitized.db');
  process.stdout.write(JSON.stringify({ origin, baseline, sessions, contents, modelConfig, untouchedConfig,
    sqliteSha256: hash(sqlite), sqliteGzip: gzipSync(sqlite).toString('base64') }, null, 2) + '\n');
} else if (process.argv[2] === 'replay') {
  const recorded = load('/fixture/recorded-store.json');
  assert.deepEqual(recorded.origin, origin);
  assert.equal(recorded.baseline.project, project);
  assert.equal(recorded.contents.cwd, home + '/upgrade-workspace');
  assert.equal(recorded.contents.workspaceFile, recorded.baseline.content);
  assert.equal(hash(recorded.contents.history), recorded.baseline.historyHash);
  const sqlite = gunzipSync(Buffer.from(recorded.sqliteGzip, 'base64'), { maxOutputLength: 1024 * 1024 });
  assert.equal(hash(sqlite), recorded.sqliteSha256);
  assert.equal(recorded.modelConfig.split('SET_MODEL_KEY_AT_REPLAY').length, 2);
  writeFileSync(home + '/pilotdeck.yaml', recorded.modelConfig.replace('SET_MODEL_KEY_AT_REPLAY', process.env.MODEL_KEY),
    { flag: 'wx', mode: 0o600 });
  assert.ok(recorded.untouchedConfig.includes('PLACEHOLDER_RUN_ONBOARDING_TO_REPLACE'));
  writeFileSync('/evidence/untouched-store.yaml', recorded.untouchedConfig, { mode: 0o600 });
  const dbPath = home + '/auth.db';
  writeFileSync(dbPath, sqlite, { flag: 'wx', mode: 0o600 });
  const db = new DatabaseSync(dbPath);
  checkAccounts(db);
  emptyOtherTables(db, false);
  const update = db.prepare('UPDATE users SET password_hash=? WHERE id=?');
  update.run(await bcrypt.hash(process.env.NATIVE_PASSWORD, 12), recorded.baseline.nativeId);
  update.run(await bcrypt.hash(randomBytes(32).toString('hex'), 12), recorded.baseline.id);
  db.close();
  for (const [name, path] of Object.entries(files)) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, recorded.contents[name], { flag: 'wx', mode: 0o600 });
  }
  const saved = { ...recorded.baseline, inode: statSync(dbPath).ino };
  for (const key of ['oldNativeToken', 'oldOidcToken']) {
    const { userId, username, ttl } = recorded.sessions[key];
    assert.equal(ttl, 7 * 24 * 3600);
    assert.equal(userId, key === 'oldNativeToken' ? saved.nativeId : saved.id);
    assert.equal(username, key === 'oldNativeToken' ? 'fixture-native' : saved.username);
    saved[key] = jwt.sign({ userId, username }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: ttl });
  }
  writeFileSync(evidence, JSON.stringify(saved), { mode: 0o600 });
  console.log('PASS restored sanitized store-generated DB, .cwd, workspace and General transcript. Session claims re-signed for this isolated run.');
} else {
  throw new Error('Expected capture or replay');
}
