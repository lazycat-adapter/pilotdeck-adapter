import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { findLegacyUser, enablePassword } from '../users.mjs';

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE users(id INTEGER PRIMARY KEY, username TEXT UNIQUE, email TEXT,
    password_hash TEXT, oidc_sub TEXT, oidc_issuer TEXT, is_active INTEGER DEFAULT 1);
    INSERT INTO users VALUES
      (27,'local','same@example.test','keep-local',NULL,NULL,1),
      (34,'old','same@example.test','old-generated','sub-2','https://issuer.test',1),
      (51,'disabled',NULL,'keep-disabled','sub-3','https://issuer.test',0);
    CREATE TABLE projects(user_id INTEGER, name TEXT);
    INSERT INTO projects VALUES (34,'keep workspace');`);
  return db;
}

test('requires the exact active legacy issuer and subject even with profile collisions', () => {
  const db = fixture();
  assert.deepEqual(findLegacyUser(db, 'https://issuer.test', 'sub-2'), { id:34, username:'old', canEnroll:true });
  for (const [iss, sub] of [['https://other.test','sub-2'], ['https://issuer.test/','sub-2'],
    ['https://issuer.test','local'], ['https://issuer.test','same@example.test'],
    ['https://issuer.test','sub-3'], ['https://issuer.test',null]]) {
    assert.equal(findLegacyUser(db,iss,sub), null);
  }
});

test('password enrollment updates the verified identity exactly once and keeps dependent rows', () => {
  const db = fixture();
  assert.equal(enablePassword(db,34,'https://other.test','sub-2','wrong'),false);
  assert.equal(enablePassword(db,27,'https://issuer.test','sub-2','wrong'),false);
  assert.equal(enablePassword(db,34,'https://issuer.test','sub-2','new-bcrypt'),true);
  assert.equal(enablePassword(db,34,'https://issuer.test','sub-2','wrong'),false);
  assert.equal(findLegacyUser(db,'https://issuer.test','sub-2').canEnroll,false);
  assert.deepEqual(db.prepare('SELECT password_hash FROM users ORDER BY id').all().map(r=>r.password_hash),
    ['keep-local','new-bcrypt','keep-disabled']);
  assert.equal(db.prepare('SELECT name FROM projects WHERE user_id = 34').get().name,'keep workspace');
});

test('ordinary new databases need no OIDC migration', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE users(id INTEGER PRIMARY KEY,username TEXT,password_hash TEXT,is_active INTEGER)');
  assert.equal(findLegacyUser(db,'https://issuer.test','sub-2'),null);
  assert.equal(db.prepare('PRAGMA table_info(users)').all().length,4);
});
