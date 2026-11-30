import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';

test('native passwords remain usable only for local or enrolled users', async t => {
  const root = mkdtempSync(join(tmpdir(), 'pilotdeck-identity-install-'));
  t.after(() => rmSync(root, { recursive:true, force:true }));
  for (const dir of ['ui/server/routes','ui/server/identity','ui/dist']) mkdirSync(join(root,dir), {recursive:true});
  const authPath = join(root,'ui/server/routes/auth.js');
  writeFileSync(join(root,'ui/package.json'),'{"type":"module"}');
  writeFileSync(join(root,'ui/server/identity/router.mjs'),'export default {};');
  writeFileSync(join(root,'ui/dist/index.html'),'<html><head></head><body></body></html>');
  writeFileSync(authPath, `const express = { Router: () => ({ use() {} }) };
const router = express.Router();
export function acceptsPassword(user) {
    if (!user) {
      return false;
    }
    return true;
}`);
  const installer = fileURLToPath(new URL('../install.mjs', import.meta.url));
  execFileSync(process.execPath,[installer,root]);
  const firstInstall = readFileSync(authPath,'utf8');
  execFileSync(process.execPath,[installer,root]);
  assert.equal(readFileSync(authPath,'utf8'),firstInstall);
  const { acceptsPassword } = await import(pathToFileURL(authPath));
  assert.equal(acceptsPassword({ oidc_sub:'old-oidc-sub' }),false);
  assert.equal(acceptsPassword({ oidc_sub:'old-oidc-sub', lazycat_password_enrolled:1 }),true);
  assert.equal(acceptsPassword({ oidc_sub:null }),true);
  assert.equal(acceptsPassword({}),true);
  assert.equal(acceptsPassword(null),false);
});
