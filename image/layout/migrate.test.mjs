import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrateLayout, prepareLayout } from './migrate.mjs';

function fixture(t, legacy = true) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pilotdeck-volume-'));
  t.after(() => fs.rmSync(root, { recursive:true, force:true }));
  const state = path.join(root,'.pilotdeck-state');
  const oldId = root.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-|-$/g,'');
  const newId = oldId + '-.pilotdeck-state';
  function write(name, value='marker') {
    const file = path.join(root,name);
    fs.mkdirSync(path.dirname(file), {recursive:true});
    fs.writeFileSync(file,value);
  }
  if (legacy) {
    const db = new DatabaseSync(path.join(root,'auth.db'));
    db.exec("CREATE TABLE users(id INTEGER PRIMARY KEY,username TEXT,password_hash TEXT); INSERT INTO users VALUES(7,'historic','hash')");
    db.close();
    write('projects/' + oldId + '/chats/history.jsonl');
    write('projects/' + oldId + '/.cwd',root);
    write('projects/custom-id/.cwd',path.join(root,'original-space'));
    write('original-space/file.txt','original');
    write('pilotdeck.yaml','model: { providers: {} }');
    write('weixin-credentials.json','{}');
  }
  return {root,state,oldId,newId,write};
}

test('retains the original workspace, SQLite inode, storage id and General transcript', t => {
  const {root,state,oldId,newId} = fixture(t);
  const inode = fs.statSync(path.join(root,'auth.db')).ino;
  migrateLayout(root);
  migrateLayout(root);
  assert.equal(fs.statSync(path.join(state,'auth.db')).ino,inode);
  assert.equal(fs.readFileSync(path.join(root,'original-space/file.txt'),'utf8'),'original');
  assert.equal(fs.readFileSync(path.join(state,'projects/custom-id/.cwd'),'utf8'),path.join(root,'original-space'));
  assert.equal(fs.readFileSync(path.join(state,'projects',newId,'chats/history.jsonl'),'utf8'),'marker');
  assert.equal(fs.readFileSync(path.join(state,'projects',newId,'.cwd'),'utf8').trim(),state);
  assert(!fs.existsSync(path.join(state,'projects',oldId)));
  assert(!fs.existsSync(path.join(root,'weixin-credentials.json')));
});

test('resumes after the journal was published and the database rename completed', t => {
  const {root,state} = fixture(t);
  prepareLayout(root);
  fs.renameSync(path.join(root,'auth.db'),path.join(state,'auth.db'));
  migrateLayout(root);
  assert(fs.existsSync(path.join(state,'projects/custom-id/.cwd')));
});

test('leaves unrecognized workspace data in place on first installation', t => {
  const {root,state,write} = fixture(t,false);
  write('user-documents/notes.txt');
  migrateLayout(root);
  assert(fs.statSync(state).isDirectory());
  assert(fs.existsSync(path.join(root,'user-documents/notes.txt')));
});

for (const scenario of ['unowned state directory','linked private file','registered private workspace','occupied General destination']) {
  test('preflights ' + scenario + ' before moving any data', t => {
    const {root,state,write,newId} = fixture(t);
    if (scenario === 'unowned state directory') write('.pilotdeck-state/notes.txt');
    if (scenario === 'linked private file') fs.symlinkSync('original-space/file.txt',path.join(root,'permissions.json'));
    if (scenario === 'registered private workspace') write('projects/conflicted/.cwd',path.join(root,'skills/work'));
    if (scenario === 'occupied General destination') write('projects/' + newId + '/chats/collision.jsonl');
    assert.throws(() => migrateLayout(root));
    assert(fs.existsSync(path.join(root,'auth.db')));
    assert(!fs.existsSync(path.join(state,'auth.db')));
  });
}

test('refuses a destination created after planning without replacing either file', t => {
  const {root,state} = fixture(t);
  prepareLayout(root);
  fs.writeFileSync(path.join(state,'auth.db'),'foreign data');
  assert.throws(() => migrateLayout(root),/conflicts/);
  assert.equal(fs.readFileSync(path.join(state,'auth.db'),'utf8'),'foreign data');
  assert(fs.existsSync(path.join(root,'auth.db')));
});

test('retains committed uncheckpointed SQLite WAL transactions', async t => {
  const {root,state} = fixture(t);
  const {execFileSync} = await import('node:child_process');
  execFileSync(process.execPath,['--input-type=module','-e',`
    import {DatabaseSync} from 'node:sqlite';
    const db = new DatabaseSync(process.argv[1]);
    db.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; INSERT INTO users VALUES(8,'wal-user','hash')");
    process.exit(0);
  `,path.join(root,'auth.db')],{stdio:'ignore'});
  assert(fs.statSync(path.join(root,'auth.db-wal')).size > 32);
  migrateLayout(root);
  const recovered = new DatabaseSync(path.join(state,'auth.db'),{readOnly:true});
  try { assert.equal(recovered.prepare('SELECT username FROM users WHERE id=8').get().username,'wal-user'); }
  finally { recovered.close(); }
});

test('a missing original account database on restart must not trigger fresh setup', t => {
  const {root,state} = fixture(t);
  migrateLayout(root);
  fs.renameSync(path.join(state,'auth.db'),path.join(state,'offline-restoration-copy'));
  assert.throws(() => migrateLayout(root),/database/i);
});

test('fails before moving absolute references embedded in legacy launch configuration', t => {
  const {root,write} = fixture(t);
  write('mcp.json',JSON.stringify({command:path.join(root,'skills/local/start')}));
  assert.throws(() => migrateLayout(root),/absolute references.*mcp.json/);
  assert(fs.existsSync(path.join(root,'auth.db')));
});
