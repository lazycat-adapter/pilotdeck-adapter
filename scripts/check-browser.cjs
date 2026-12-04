// Run --api-only for the request and response checks without Chromium.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const os = require('node:os');
const {createServer} = require('node:https');
const dir = path.join(__dirname, '../content/lazycat-injects');
const source = name => fs.readFileSync(path.join(dir,name),'utf8');
const stage = name => new Function('ctx', source(name));
const capture = stage('password-request.js'), commit = stage('password-response.js');
const inject = source('password-login.js'), picker = source('lzc-file-chooser-inject.js');
const key = 'pilotdeck1.native-login.v1', header = 'X-LazyCat-PilotDeck-Login';
const credential = {username:'test-account',password:'fixture-password'};
const success = {success:true,user:{id:2,username:credential.username},token:'fixture-session'};
const store = new Map();
function request({uid='alice',host='pilotdeck.test',origin='https://' + host,endpoint='/api/auth/login',mode='',body=credential} = {}) {
  const flow = new Map(), headers = new Headers({'Origin':origin,'Sec-Fetch-Site':'same-origin',[header]:mode});
  const data = {body,status:0};
  function context(phase,status) {
    return {phase,safe_uid:uid,request:{method:'POST',path:endpoint,host},status,
      headers:{get:name=>headers.get(name),del:name=>headers.delete(name)},
      body:{getJSON:()=>data.body,set:value=>{data.body=value;}},
      flow:{set:(k,v)=>flow.set(k,v),get:k=>flow.get(k)},
      persist:{get:k=>structuredClone(store.get(uid+':'+k)),set:(k,v)=>store.set(uid+':'+k,structuredClone(v)),del:k=>store.delete(uid+':'+k)},
      response:{send:(status,body)=>Object.assign(data,{status,body})}};
  }
  capture(context('request',0));
  data.reply = (status,body) => {Object.assign(data,{status,body});commit(context('response',status));return data;};
  return data;
}
function apiChecks() {
  request().reply(200,success);
  request({mode:'remember'}).reply(401,success);
  request({mode:'remember'}).reply(200,{...success,success:false});
  request({mode:'remember'}).reply(200,{...success,user:{id:2,username:'different'}});
  request({origin:'https://other.test',mode:'remember'}).reply(200,success);
  request({uid:'',mode:'remember'}).reply(200,success);
  assert.equal(store.size,0);
  request({endpoint:'/api/auth/register',mode:'remember'}).reply(200,success);
  assert.equal(store.get('alice:'+key)?.password,credential.password,'persist verified native registration');
  const unknown = request({uid:'bob',mode:'auto',body:{}});
  assert.equal(unknown.status,204);
  const replay = request({mode:'auto',body:{}});
  assert.deepEqual(replay.body,credential);
  assert.equal(replay.reply(200,{...success,user:{id:77,username:credential.username}}).status,409);
  const delayed = request({mode:'auto',body:{}});
  const current = request({endpoint:'/api/auth/logout',body:{}});
  assert.equal(current.status,0);
  assert.equal(delayed.reply(200,success).status,409);
  assert.equal(request({mode:'auto',body:{}}).status,409);
  const manual = request({mode:'manual',body:{}});
  assert.deepEqual(manual.body,credential);
  assert.equal(manual.reply(200,success).status,200);
  assert.equal(request({mode:'auto',body:{}}).status,0);
  assert.equal(request({origin:'https://other.test',mode:'auto',body:{}}).status,403);
  assert.equal(request({mode:'forget',body:{}}).status,204);
  assert.equal(request({mode:'auto',body:{}}).status,204);
  assert.equal(store.size,0);
  console.log('PASS native response confirmation, per-user isolation, account binding, same-origin replay, logout and forget.');
}
apiChecks();

async function browserChecks() {
  const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pilotdeck-browser-'));
  const cert = path.join(temp, 'cert.pem'), privateKey = path.join(temp, 'key.pem');
  let browser, server;
  let register = true, accountId = 2, exported;
  let nativeCalls = 0;
  const markdown = '# PilotDeck\n懒猫网盘验收\n';
  try {
    execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-subj','/CN=localhost',
      '-keyout',privateKey,'-out',cert,'-days','1'],{stdio:'ignore'});
    server = createServer({key:fs.readFileSync(privateKey),cert:fs.readFileSync(cert)}, async (req,res) => {
      if (req.url === '/__lazycat_file_bridge/example.md') {
        if (req.method === 'PUT') {
          const chunks = [];
          for await (const chunk of req) chunks.push(chunk);
          exported = Buffer.concat(chunks).toString();
        }
        res.writeHead(200, {'Content-Type':'text/markdown'});
        return res.end(markdown);
      }
      if (req.url.startsWith('/api/auth/')) {
        assert.equal(req.method,'POST');
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const data = request({host:req.headers.host,origin:req.headers.origin || '',
          endpoint:req.url,mode:req.headers[header.toLowerCase()] || '',
          body:JSON.parse(Buffer.concat(chunks).toString() || '{}')});
        if (!data.status) {
          nativeCalls++;
          if (req.url === '/api/auth/logout') data.reply(200,{success:true});
          else if (data.body.username === credential.username && data.body.password === credential.password) {
            if (req.url === '/api/auth/register') register = false;
            data.reply(200,{...success,user:{...success.user,id:accountId}});
          } else data.reply(401,{success:false});
        }
        res.writeHead(data.status,{'Content-Type':'application/json'});
        return res.end(JSON.stringify(data.body));
      }
      res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});
      res.end('<div id="root"><form><input required id="username" autocomplete="username">' +
        '<input required id="password" type="password" autocomplete="' + (register ? 'new' : 'current') + '-password">' +
        (register ? '<input required id="confirmPassword" type="password" autocomplete="new-password">' : '') +
        '<button type="submit">Submit</button></form></div><script>' +
        'if(localStorage.getItem("auth-token"))document.getElementById("root").replaceChildren();' +
        'document.querySelector("form")?.addEventListener("submit",e=>{e.preventDefault();document.body.dataset.nativeSubmit="yes"});' +
        '</script>');
    });
    await new Promise(done => server.listen(0,'127.0.0.1',done));
    const url = 'https://127.0.0.1:' + server.address().port;
    browser = await chromium.launch({executablePath:process.env.CHROME || undefined,headless:true});
    const page = await browser.newPage({locale:'en-US',ignoreHTTPSErrors:true});
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror',error=>errors.push(error.message));
    await page.addInitScript(({inject})=>{
      window.ctx = {safe_uid:'alice'};
      document.addEventListener('DOMContentLoaded',()=>new Function(inject)());
    },{inject});
    await page.goto(url);
    const checkbox = page.getByRole('checkbox');
    assert.ok(await checkbox.isChecked());
    await page.locator('#username').fill(credential.username);
    await page.locator('#password').fill('wrong-password');
    await page.locator('#confirmPassword').fill('wrong-password');
    await checkbox.uncheck();
    await page.locator('#confirmPassword').press('Enter');
    assert.equal(await page.locator('body').getAttribute('data-native-submit'),'yes');
    assert.equal(nativeCalls,0);
    await checkbox.check();
    await page.locator('#confirmPassword').press('Enter');
    await page.getByRole('status').filter({hasText:'未能登录'}).waitFor();
    assert.equal(store.size,0);
    await page.locator('#password').fill(credential.password);
    await page.locator('#confirmPassword').fill(credential.password);
    await Promise.all([page.waitForNavigation(),page.locator('#confirmPassword').press('Enter')]);
    const session = () => page.evaluate(()=>localStorage.getItem('auth-token'));
    assert.equal(await session(),'fixture-session');
    assert.equal(store.get('alice:'+key).password,credential.password);
    assert.equal(nativeCalls,2);
    // Native logout clears local auth and calls the native logout endpoint.
    await page.evaluate(async ()=>{
      localStorage.removeItem('auth-token');
      await fetch('/api/auth/logout',{method:'POST'});
    });
    await page.reload();
    const savedLogin = page.getByRole('button',{name:'使用已记住的账号登录'});
    await savedLogin.waitFor();
    assert.equal(await session(),null);
    accountId = 77;
    await savedLogin.click();
    await page.getByRole('status').filter({hasText:'未能登录'}).waitFor();
    assert.equal(await session(),null);
    accountId = 2;
    await Promise.all([page.waitForNavigation(),savedLogin.click()]);
    assert.equal(await session(),'fixture-session');
    await page.evaluate(()=>localStorage.clear());
    await page.reload();
    await page.waitForFunction(()=>localStorage.getItem('auth-token') === 'fixture-session');
    await page.waitForFunction(()=>document.querySelector('#root form') === null);
    assert.deepEqual(await page.evaluate(()=>Object.keys(localStorage)), ['auth-token']);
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
    const tree = {'/QA': ['a & 中/', 'notes.md'], '/QA/a & 中': ['notes.md']};
    const fileContents = {'/QA/notes.md': 'root', '/QA/a & 中/notes.md': 'nested'};
    let reads = 0, rejectRead = false;
    await page.route(url + '/__lazycat_file_bridge/QA**', async route => {
      const req = route.request();
      const dirPath = decodeURIComponent(new URL(req.url()).pathname.slice('/__lazycat_file_bridge'.length)).replace(/\/$/, '');
      assert.equal(req.headers().owner, 'alice');
      if (req.method() === 'PROPFIND') {
        assert.equal(req.headers().depth, '1');
        const rows = ['', ...tree[dirPath]].map(child => {
          const full = dirPath + '/' + child;
          const href = '/files/home' + full.split('/').map(encodeURIComponent).join('/');
          return '<d:response><d:href>' + href + '</d:href><d:propstat><d:prop><d:resourcetype>' +
            (full.endsWith('/') ? '<d:collection/>' : '') + '</d:resourcetype></d:prop>' +
            '<d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>';
        });
        return route.fulfill({status:207,contentType:'application/xml',body:'<d:multistatus xmlns:d="DAV:">' + rows.join('') + '</d:multistatus>'});
      }
      assert.equal(req.method(), 'GET');
      assert.ok(Object.hasOwn(fileContents, dirPath));
      reads++;
      return route.fulfill({status:rejectRead ? 403 : 200, body:fileContents[dirPath]});
    });
    await page.evaluate(() => {
      const input = Object.assign(document.createElement('input'), {id:'folder',type:'file',multiple:true,webkitdirectory:true});
      const button = Object.assign(document.createElement('button'), {textContent:'文件夹',onclick:()=>input.click()});
      input.onchange = () => input.dataset.changes = String(Number(input.dataset.changes || 0) + 1);
      document.body.append(input, button);
    });
    const folderButton = page.getByRole('button',{name:'文件夹',exact:true});
    const chooseFolder = async () => {
      await folderButton.click();
      await chooser.waitFor({state:'attached',timeout:1800});
      assert.equal(await chooser.evaluate(el=>el.type), 'directory');
      await chooser.evaluate(el=>el.dispatchEvent(new CustomEvent('submit',{detail:[[{filename:'/QA',basename:'QA',owner:'alice',type:'directory'}],'cloud']})));
    };
    await chooseFolder();
    const folder = page.locator('#folder');
    await page.waitForFunction(()=>document.querySelector('#folder').dataset.changes === '1');
    assert.deepEqual((await folder.evaluate(el=>Promise.all(Array.from(el.files,async file=>[file.webkitRelativePath,await file.text()])))).sort(),
      [['QA/a & 中/notes.md','nested'],['QA/notes.md','root']]);
    assert.equal(reads, 2);
    rejectRead = true;
    const failed = page.waitForEvent('dialog');
    await chooseFolder();
    await (await failed).accept();
    assert.equal(await folder.getAttribute('data-changes'),'1');
    await folderButton.click();
    await page.keyboard.press('Escape');
    assert.equal(await folder.getAttribute('data-changes'),'1');
    const localFolder = path.join(temp,'native-folder');
    fs.mkdirSync(localFolder);
    fs.writeFileSync(path.join(localFolder,'from-local.txt'),'local');
    await folderButton.click();
    const localFolderDialog = page.waitForEvent('filechooser');
    await page.getByRole('dialog').getByRole('button',{name:/local|本地/i}).click();
    await (await localFolderDialog).setFiles(localFolder);
    await page.waitForFunction(()=>document.querySelector('#folder').dataset.changes === '2');
    assert.equal(await folder.evaluate(el=>el.files[0].webkitRelativePath), 'native-folder/from-local.txt');
    console.log('PASS directory chooser, nested duplicate names, cloud bytes, read failure, cancellation and native folder.');
    assert.deepEqual(errors,[]);
    console.log('PASS Chrome native registration, opt-out, failed login, logout, remembered login, identity mismatch, cloud read/write and local file selection.');
  } finally {
    await browser?.close();
    if (server) await new Promise(done => server.close(done));
    fs.rmSync(temp,{recursive:true,force:true});
  }
}
if (!process.argv.includes('--api-only')) browserChecks().catch(error=>{console.error(error);process.exitCode=1;});
