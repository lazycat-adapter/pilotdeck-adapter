import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';

const upstream = process.env.PILOTDECK_TEST_UPSTREAM || '/app';
test('General never claims or imports existing ordinary workspace folders', {
  skip: !fs.existsSync(path.join(upstream,'ui/server/utils/generalWorkspace.js')) && 'requires pinned upstream source or the runtime image',
}, async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(),'lazycat-general-'));
  t.after(() => fs.rmSync(temp,{recursive:true,force:true}));
  const app = path.join(temp,'app');
  const workspace = path.join(temp,'volume');
  const utils = 'ui/server/utils/';
  for (const relative of [...['generalWorkspace','generalWorkspaceMigration','pathSafety','pilotPaths'].map(name => utils + name + '.js'),
    'ui/server/services/pilotdeckConfig.js','ui/package.json']) {
    fs.mkdirSync(path.dirname(path.join(app,relative)),{recursive:true});
    fs.copyFileSync(path.join(upstream,relative),path.join(app,relative));
  }
  const installer = fileURLToPath(new URL('./install.mjs',import.meta.url));
  execFileSync(process.execPath,[installer,app]);
  execFileSync(process.execPath,[installer,app]);
  const {ensureGeneralWorkspaceDirectory} = await import(pathToFileURL(path.join(app,utils,'generalWorkspace.js')));
  const state = path.join(workspace,'.pilotdeck-state');
  const id = state.replace(/[^A-Za-z0-9._-]+/g,'-').replace(/^-+|-+$/g,'');
  fs.mkdirSync(path.join(state,'projects',id,'chats'),{recursive:true});
  fs.writeFileSync(path.join(state,'projects',id,'chats','fixture.jsonl'),'{}\n');
  for (const name of ['PilotDeck','general','PilotDeckGeneral']) {
    fs.mkdirSync(path.join(workspace,name));
    fs.writeFileSync(path.join(workspace,name,'keep.txt'),'ordinary project data');
  }
  for (let i=0;i<2;i++) {
    const actual = await ensureGeneralWorkspaceDirectory({WORKSPACES_ROOT:workspace,PILOT_HOME:state});
    assert.equal(actual,path.join(workspace,'PilotDeckGeneral2'));
    assert.deepEqual(fs.readdirSync(actual),['.pilotdeck-workspace']);
  }
});
