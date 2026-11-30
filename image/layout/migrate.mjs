// This runs under flock on the volume before either upstream process starts.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const privateName = '.pilotdeck-state';
const pending = '.lazycat-layout-v1.pending';
const completed = '.lazycat-layout-v1.complete';
// Names consumed by the store image. external-projects contains real cloned workspaces.
const directories = new Set(['.pilotdeck','always-on','commands','cron','memory','plugins','projects','router','rules','sessions','skills','telemetry']);
const files = new Set(['.env','auth.db','auth.db-wal','auth.db-shm','auth.db-journal','mcp.json','permissions.json','PILOTDECK.md',
  'pilotdeck.yaml','plugins.json','router-events.jsonl','router-stats.json','server-token','settings.json','weixin-credentials.json']);
const slug = value => value.replace(/[^A-Za-z0-9._-]+/g,'-').replace(/^-+|-+$/g,'');
const stat = file => fs.lstatSync(file,{bigint:true,throwIfNoEntry:false});
const identity = st => `${st.dev}:${st.ino}`;
const inside = (root,file) => file === root || file.startsWith(root + path.sep);

function stop(message) {
  throw new Error(message + '. Stop the app, back up the volume and resolve the named conflict before restarting.');
}

function syncFile(file) {
  const fd = fs.openSync(file,fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function readRegular(file, maxSize = 1 << 20) {
  const st = stat(file);
  if (!st?.isFile() || st.size > BigInt(maxSize)) stop('Expected a small regular file at ' + file);
  const fd = fs.openSync(file,fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try { return fs.readFileSync(fd,'utf8'); } finally { fs.closeSync(fd); }
}

function move(from,to) {
  if (stat(to) || stat(from).dev !== stat(path.dirname(to)).dev) stop('Target occupied or on another filesystem: ' + to);
  // GNU coreutils uses a no-replace rename on Linux. No cross-device copies.
  execFileSync('mv',['--no-clobber','--no-target-directory','--',from,to]);
  if (stat(from)) stop('No-overwrite rename refused: ' + to);
  syncFile(path.dirname(to));
  if (path.dirname(to) !== path.dirname(from)) syncFile(path.dirname(from));
}

function inspectTree(file, base, device) {
  const st = stat(file);
  if (!st || st.dev !== device) stop('Unexpected mount or missing private entry: ' + file);
  if (st.isSymbolicLink()) {
    const target = fs.readlinkSync(file);
    if (file === base || path.isAbsolute(target) || !inside(base,path.resolve(path.dirname(file),target))) {
      stop('Private state contains a link outside its movable tree: ' + file);
    }
    return; // Relative internal links move with their tree, never dereference them.
  }
  if (st.isDirectory()) {
    for (const entry of fs.readdirSync(file)) inspectTree(path.join(file,entry),base,device);
  } else if (!st.isFile() || (file === base && st.nlink !== 1n)) {
    stop('Unsafe private state file: ' + file);
  }
}

function validateDatabase(file) {
  // A read-only connection includes committed WAL pages. No backup copy,
  // checkpoint or writes are needed before the application reopens the database.
  const db = new DatabaseSync(file,{readOnly:true});
  try {
    const names = new Set(db.prepare('PRAGMA table_info(users)').all().map(col => col.name));
    if (!['id','username','password_hash'].every(name => names.has(name))) stop('Unrecognized account database: ' + file);
  } finally { db.close(); }
}

function generalPlan(root,state) {
  const registry = path.join(root,'projects');
  if (!stat(registry)) return null;
  const oldId = slug(root), newId = slug(state);
  let general = null;
  for (const id of fs.readdirSync(registry)) {
    const bucket = path.join(registry,id);
    if (!stat(bucket).isDirectory()) stop('Unexpected entry in the private project registry: ' + bucket);
    const marker = path.join(bucket,'.cwd');
    const hasMarker = Boolean(stat(marker));
    const cwd = hasMarker ? readRegular(marker,32768).trim() : null;
    if (cwd && !path.isAbsolute(cwd)) stop('Invalid registered workspace marker: ' + marker);
    if (cwd && inside(root,path.resolve(cwd)) && path.resolve(cwd) !== root) {
      const first = path.relative(root,path.resolve(cwd)).split(path.sep)[0];
      if (directories.has(first) || files.has(first) || first === privateName) {
        stop('A registered workspace overlaps private state: ' + marker);
      }
    }
    if (id === oldId && hasMarker && cwd !== root) stop('Legacy General slug belongs to a different registered workspace: ' + marker);
    if ((id === oldId && !hasMarker) || cwd === root) {
      if (general) stop('Multiple possible legacy General transcript buckets');
      general = { id, bucket:identity(stat(bucket)), marker:hasMarker ? identity(stat(marker)) : null };
    }
  }
  if (general?.id !== newId && stat(path.join(registry,newId))) stop('General transcript destination already exists: ' + newId);
  return general;
}

// Relative references inside each moved tree remain valid. Arbitrary commands
// containing absolute paths cannot be safely rewritten without understanding
// that user's configuration. Match only exact private top-level path segments.
function checkConfigReferences(root) {
  for (const name of ['pilotdeck.yaml','mcp.json','plugins.json','settings.json','permissions.json']) {
    const file = path.join(root,name);
    if (!stat(file)) continue;
    const source = readRegular(file, 16 << 20);
    for (const line of source.split('\n')) {
      if (name === 'pilotdeck.yaml' && /^\s*(?:databasePath|DATABASE_PATH):\s*/.test(line)) continue;
      for (const part of line.split(root + '/').slice(1)) {
        const top = part.match(/^[A-Za-z0-9._-]+/)?.[0];
        if (files.has(top) || directories.has(top)) stop('Update absolute references to the old private state in ' + file);
      }
    }
  }
}

function makePlan(root,state) {
  const names = fs.readdirSync(root).filter(name => files.has(name) || directories.has(name));
  if (names.length && !names.includes('auth.db')) stop('Legacy-looking private entries without the original auth.db in ' + root);
  const device = stat(root).dev;
  for (const name of names) {
    const source = path.join(root,name), st = stat(source);
    if (directories.has(name) ? !st.isDirectory() : !st.isFile()) stop('Unexpected type for private entry: ' + source);
    inspectTree(source,source,device);
  }
  if (names.length) validateDatabase(path.join(root,'auth.db'));
  checkConfigReferences(root);
  const general = generalPlan(root,state);
  // SQLite can create its shared-memory index while reading an existing WAL.
  const entries = fs.readdirSync(root).filter(name => files.has(name) || directories.has(name)).map(name =>
    ({name, key:identity(stat(path.join(root,name)))}));
  return {version:1,root,entries,general};
}

export function prepareLayout(root) {
  if (fs.realpathSync(root) !== root || !stat(root).isDirectory()) stop('The workspace mount must be a real directory: ' + root);
  const state = path.join(root,privateName);
  if (stat(state)) {
    if (!stat(state).isDirectory() || (stat(state).mode & 0o077n) !== 0n ||
        stat(state).uid !== BigInt(process.getuid()) || (!stat(path.join(state,pending)) && !stat(path.join(state,completed)))) {
      stop('Existing private directory is not an owned LazyCat migration: ' + state);
    }
    return;
  }
  const plan = makePlan(root,state);
  // The private directory is published with a fully durable journal. A crash
  // before publication leaves an unused staging directory, with originals intact.
  const stage = fs.mkdtempSync(path.join(root,'.lazycat-layout-staging-'));
  if (plan.general?.marker) {
    const replacement = path.join(stage,'.new-general-cwd');
    fs.writeFileSync(replacement,state + '\n',{flag:'wx',mode:0o600});
    syncFile(replacement);
    plan.general.replacement = identity(stat(replacement));
  }
  const journal = path.join(stage,pending);
  fs.writeFileSync(journal,JSON.stringify(plan),{flag:'wx',mode:0o600});
  syncFile(journal);
  syncFile(stage);
  move(stage,state);
}

function readPlan(file,root) {
  const plan = JSON.parse(readRegular(file));
  if (plan.version !== 1 || plan.root !== root || !Array.isArray(plan.entries)) stop('Invalid migration journal');
  for (const {name,key} of plan.entries) {
    if ((!files.has(name) && !directories.has(name)) || !/^\d+:\d+$/.test(key)) stop('Invalid private entry in migration journal');
  }
  return plan;
}

function resumeMove(from,to,expected,allowedReplacement) {
  const dest = stat(to), source = stat(from);
  if (dest && identity(dest) === expected && (!source || identity(source) === allowedReplacement)) return;
  if (dest || !source || identity(source) !== expected) stop('Migration journal conflicts with ' + from + ' or ' + to);
  move(from,to);
}

export function migrateLayout(root) {
  prepareLayout(root);
  const state = path.join(root,privateName);
  const done = path.join(state,completed), journal = path.join(state,pending);
  if (stat(done)) {
    if (!stat(done).isFile() || stat(journal) || stat(path.join(root,'auth.db'))) stop('Conflicting layout state or original-root account database');
    const prior = readPlan(done,root);
    const database = stat(path.join(state,'auth.db'));
    if ((database && !database.isFile()) || (!database && prior.entries.some(entry => entry.name === 'auth.db'))) {
      stop('Migrated account database is missing or has an unexpected type in ' + state);
    }
    return;
  }
  const plan = readPlan(journal,root);
  for (const {name,key} of plan.entries) {
    resumeMove(path.join(root,name),path.join(state,name),key);
  }
  if (plan.general) {
    const {id,bucket,marker,replacement} = plan.general;
    if (!id || id === '.' || id === '..' || path.basename(id) !== id) stop('Invalid General storage ID in migration journal');
    const registry = path.join(state,'projects');
    if (!stat(registry)?.isDirectory()) stop('Unsafe private registry');
    const oldBucket = path.join(registry,id), newBucket = path.join(registry,slug(state));
    if (oldBucket !== newBucket) resumeMove(oldBucket,newBucket,bucket);
    if (!stat(newBucket)?.isDirectory() || identity(stat(newBucket)) !== bucket) stop('Unexpected General transcript directory');
    if (marker) {
      const cwd = path.join(newBucket,'.cwd');
      resumeMove(cwd,path.join(state,'.original-general-cwd'),marker,replacement);
      resumeMove(path.join(state,'.new-general-cwd'),cwd,replacement);
    }
  }
  move(journal,done);
}

const script = fileURLToPath(import.meta.url);
if (process.argv[1] === script) {
  try {
    const root = '/lzcapp/var/PilotDeck', state = path.join(root,privateName);
    if (process.env.WORKSPACES_ROOT !== root || process.env.PILOT_HOME !== state || process.env.DATABASE_PATH !== path.join(state,'auth.db')) {
      stop('LazyCat storage paths do not match the packaged layout');
    }
    if (fs.realpathSync(root) !== root) stop('Workspace mount path contains a symbolic link');
    if (process.argv[2] === '--locked') migrateLayout(root);
    else {
      const result = spawnSync('flock',['--exclusive','--nonblock',root,process.execPath,script,'--locked'],{stdio:'inherit'});
      if (result.error) throw result.error;
      if (result.status !== 0) throw new Error('Layout preparation failed or another migration holds the volume lock');
    }
  } catch (error) {
    console.error('[PilotDeck storage]',error.message);
    process.exitCode = 1;
  }
}
