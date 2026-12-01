// Use PLAYWRIGHT_CORE to point at an existing installation when developing locally.
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const { strict: assert } = require('node:assert');
const { readFileSync } = require('node:fs');
const { createServer } = require('node:http');
const { join } = require('node:path');

const inject = readFileSync(join(__dirname, '../content/lazycat-injects/password-login.js'), 'utf8');
const picker = readFileSync(join(__dirname, '../content/lazycat-injects/lzc-file-chooser-inject.js'), 'utf8');
const credential = { username: 'test-account', password: 'local-fixture-password', id: 2 };
const body = register => '<div id="root"><form><input required id="username" autocomplete="username">' +
  '<input required id="password" type="password" autocomplete="' + (register ? 'new' : 'current') + '-password">' +
  (register ? '<input required id="confirmPassword" type="password" autocomplete="new-password">' : '') +
  '<button type="submit">' + (register ? 'Create Account' : 'Sign In') + '</button></form></div>';

async function main() {
  let hits = [];
  let register = false;
  let status = 200;
  let accountId = 2;
  let exported;
  const markdown = '# PilotDeck\n懒猫网盘验收\n';
  const server = createServer(async (req, res) => {
    if (req.url === '/__lazycat_file_bridge/example.md') {
      if (req.method === 'PUT') {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        exported = Buffer.concat(chunks).toString();
      }
      res.writeHead(200, {'Content-Type':'text/markdown'});
      return res.end(markdown);
    }
    if (req.url === '/api/auth/user') {
      res.writeHead(req.headers.authorization === 'Bearer fixture-session' ? 200 : 403);
      return res.end();
    }
    if (req.url.startsWith('/api/auth/')) {
      let data = '';
      for await (const chunk of req) data += chunk;
      assert.equal(req.method, 'POST');
      const { username, password } = JSON.parse(data);
      hits.push(req.url);
      res.writeHead(password === credential.password ? status : 401, {'Content-Type':'application/json'});
      return res.end(JSON.stringify({ success: true, user: { username, id: accountId }, token:'fixture-session' }));
    }
    res.writeHead(200, {'Content-Type':'text/html'});
    res.end(body(register));
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const url = 'http://127.0.0.1:' + server.address().port;
  let browser;
  try {
    browser = await chromium.launch({ executablePath: process.env.CHROME || undefined, headless:true });
    const page = await browser.newPage({locale:'en-US'});
    const persisted = new Map();
    const savedKey = 'pilotdeck.native-login.v1';
    await page.exposeFunction('getCredential', k => persisted.get(k));
    await page.exposeFunction('setCredential', (k, v) => persisted.set(k, v));
    await page.exposeFunction('deleteCredential', k => persisted.delete(k));
    await page.addInitScript(() => {
      window.ctx = { safe_uid: 'test-owner', persist: {
        get: window.getCredential, set: window.setCredential, del: window.deleteCredential,
      }};
    });
    page.setDefaultTimeout(8000);
    await page.goto(url);
    await page.addScriptTag({content:inject});
    await page.locator('#username').fill(credential.username);
    await page.locator('#password').fill(credential.password);
    status = 401;
    await page.getByRole('button',{name:'Sign In',exact:true}).click();
    await page.getByRole('status').filter({hasText:'未能登录'}).waitFor();
    assert.equal(await page.evaluate(() => localStorage.length),0);
    assert.equal(persisted.size, 0);
    status = 200;
    await Promise.all([page.waitForNavigation(), page.getByRole('button',{name:'Sign In',exact:true}).click()]);
    assert.deepEqual(persisted.get(savedKey), credential);
    persisted.clear();
    await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
    register = true;
    await page.reload();
    await page.addScriptTag({content:inject});
    await page.locator('#username').fill(credential.username);
    await page.locator('#password').fill(credential.password);
    await page.locator('#confirmPassword').fill(credential.password);
    await Promise.all([page.waitForNavigation(), page.locator('#confirmPassword').press('Enter')]);
    await page.waitForFunction(() => localStorage.getItem('auth-token') === 'fixture-session');
    assert.deepEqual(persisted.get(savedKey), credential);
    assert.deepEqual(await page.evaluate(() => Object.keys(localStorage)), ['auth-token']);
    register = false;
    await page.evaluate(() => { localStorage.removeItem('auth-token'); });
    await page.reload();
    await page.addScriptTag({content:inject});
    assert.deepEqual(hits, ['/api/auth/login','/api/auth/login','/api/auth/register']);
    await page.evaluate(() => sessionStorage.clear());
    accountId = 19;
    await page.reload();
    await page.addScriptTag({content:inject});
    await page.getByRole('status').filter({hasText:'未能登录'}).waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem('auth-token')),null);
    accountId = 2;
    await page.evaluate(() => {sessionStorage.clear();localStorage.setItem('auth-token','expired-token');});
    await page.reload();
    await page.addScriptTag({content:inject});
    // The upstream auth context removes a rejected existing session and rerenders the form.
    await Promise.all([page.waitForNavigation(), page.evaluate(() => {localStorage.removeItem('auth-token');document.body.append(document.createElement('p'));})]);
    await page.waitForFunction(() => localStorage.getItem('auth-token') === 'fixture-session');
    assert.deepEqual(hits.slice(-2), ['/api/auth/login','/api/auth/login']);
    await page.evaluate(() => {
      window.beforePicker = HTMLInputElement.prototype.showPicker;
      window.beforeClick = HTMLInputElement.prototype.click;
      window.beforeDownload = HTMLAnchorElement.prototype.click;
    });
    // A stand-in for the device iframe emits the official picker result.
    await page.evaluate(() => customElements.define('lzc-file-picker',class extends HTMLElement {}));
    await page.addScriptTag({content:picker});
    assert.ok(await page.evaluate(() => Boolean(customElements.get('lzc-file-picker')) &&
      HTMLInputElement.prototype.showPicker !== window.beforePicker && HTMLInputElement.prototype.click !== window.beforeClick &&
      HTMLAnchorElement.prototype.click !== window.beforeDownload));
    await page.evaluate(() => {
      const input = document.createElement('input');
      input.type = 'file';
      input.id = 'import-file';
      document.body.append(input);
      input.showPicker();
    });
    const chooser = page.locator('lzc-file-picker');
    await chooser.waitFor({state:'attached'});
    const selected = { filename:'/example.md', basename:'example.md', type:'file', webdavUrl:'https://drive.test/files/home/example.md' };
    await chooser.evaluate((el, stat) => el.dispatchEvent(new CustomEvent('submit',{detail:[[stat],'cloud']})), selected);
    await page.waitForFunction(() => document.querySelector('#import-file').files.length === 1);
    assert.equal(await page.locator('#import-file').evaluate(el => el.files[0].text()), markdown);
    await page.evaluate(text => {
      window.savedFile = (async () => {
        const handle = await window.showSaveFilePicker({suggestedName:'example.md'});
        const writer = await handle.createWritable();
        await writer.write(text);
        await writer.close();
      })();
    },markdown);
    await chooser.waitFor({state:'attached'});
    await chooser.evaluate(el => el.dispatchEvent(new CustomEvent('submit',{detail:[[{filename:'/', webdavUrl:'https://drive.test/files/home/', saveName:'example.md'}],'cloud']})));
    await page.evaluate(() => window.savedFile);
    assert.equal(exported,markdown);
    await page.evaluate(() => document.querySelector('#import-file').click());
    const localDialog = page.waitForEvent('filechooser');
    await page.getByRole('dialog').getByRole('button',{name:/local|本地/i}).click();
    await (await localDialog).setFiles({name:'native.md',mimeType:'text/markdown',buffer:Buffer.from(markdown)});
    assert.equal(await page.locator('#import-file').evaluate(el => el.files[0].name),'native.md');
    console.log('Browser passed: failed login, native signup, logout, identity mismatch, automatic login, cloud read/write byte comparison, native file selection.');
  } finally {
    await browser?.close();
    server.close();
  }
}
main().catch(e => { console.error(e); process.exitCode=1; });
