// Optional browser QA: computer pairing, agent origin, shared lists and per-computer folders in the online edition.
// Real HTTP server with OnlineAccess, a fake identity service, temporary state and synthetic projects only.
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {chromium}=require(process.env.PLAYWRIGHT_PATH||'playwright');
(async()=>{
 const {Coordinator}=await import('../lib/coordinator.mjs'),{createHttpServer}=await import('../lib/http-server.mjs'),{OnlineAccess}=await import('../lib/online-access.mjs');
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'devices-ui-')),shots=await fs.mkdtemp(path.join(os.tmpdir(),'devices-shots-'));let browser,server;
 const users={u1:{id:'u1',username:'preview',role:'user'},u2:{id:'u2',username:'alice',role:'user'}},sessions=new Map();
 const cookie=user=>{const value=(user+'-'.repeat(43)).slice(0,43);sessions.set(value,user);return value;};
 const identity={async session(header){const m=/chufa_session=([A-Za-z0-9_-]{43})/.exec(header||''),id=m&&sessions.get(m[1]);return id?{user:users[id],sessionId:'session-'+id}:null;},async lookupUser({id,username}){return Object.values(users).find(u=>u.id===id||u.username===username)||null;},
  async lookupInvitee({id,username}){return Object.values(users).find(u=>u.id===id||u.username===username)||Promise.reject(Object.assign(Error('USER_NOT_FOUND'),{status:404,details:{code:'USER_NOT_FOUND'}}));}};
 try{
  const c=await new Coordinator(path.join(dir,'state'),{metadataOnly:true}).init(),online=new OnlineAccess(c,{identity,origin:'http://localhost:1',basePath:'/agents'});
  server=createHttpServer(c,path.resolve(__dirname,'../public'),{port:0,online});await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const base='http://localhost:'+server.address().port;online.origin=base;
  const call=async(route,{method='GET',body,token,user}={})=>{const headers={'Content-Type':'application/json'};if(token)headers.Authorization='Bearer '+token;if(user){const jar='chufa_session='+cookie(user);headers.Cookie=jar;headers.Origin=base;headers.Authorization='Bearer '+(await (await fetch(base+'/agents/api/auth/session',{headers:{Cookie:jar}})).json()).token;}
   const response=await fetch(base+'/agents'+route,{method,headers,body:body&&JSON.stringify(body)});return {status:response.status,data:await response.json().catch(()=>null)};};
  const ok=async(...args)=>{const r=await call(...args);assert.ok(r.status<300,args[0]+' '+r.status+' '+JSON.stringify(r.data));return r.data;};
  // Fixtures: preview owns a project whose old root became an imported folder; alice shares one with preview as viewer.
  const alpha=(await ok('/api/projects',{method:'POST',user:'u1',body:{name:'Alpha',root:'C:/legacy/alpha',leaseMs:45000,idleMs:300000}})).project;
  const shared=(await ok('/api/projects',{method:'POST',user:'u2',body:{name:'Alice shared',root:'',leaseMs:45000,idleMs:300000}})).project;
  await ok(`/api/projects/${shared.id}/members`,{method:'POST',user:'u2',body:{username:'preview',role:'viewer',baseRevision:0}});
  // The command line starts pairing; its link carries only the short code.
  const pair=await ok('/api/devices/pair',{method:'POST',body:{name:'Laptop'}});assert.match(pair.verifyUrl,/\/agents\/\?pair=/);

  browser=await chromium.launch({channel:process.env.PLAYWRIGHT_CHANNEL||'msedge',headless:true});
  const context=await browser.newContext({viewport:{width:1280,height:900}}),page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  const shot=name=>page.screenshot({path:path.join(shots,name+'.png'),animations:'disabled'});
  // Opening the link while signed out keeps the code across the sign-in round trip and never approves by itself.
  await page.goto(base+new URL(pair.verifyUrl).pathname+new URL(pair.verifyUrl).search);await page.locator('#welcome-login').waitFor();
  assert.equal(new URL(page.url()).search,'','The pairing code is removed from the address bar');
  await context.addCookies([{name:'chufa_session',value:cookie('u1'),url:base}]);await page.locator('#refresh-button').click();
  await page.locator('#devices-dialog[open]').waitFor();assert.equal(await page.locator('#devices-code').inputValue(),pair.userCode);
  assert.match(await page.locator('#devices-command').innerText(),new RegExp(`AGENT_COORD_REMOTE_BASES = "${base}/agents"[\\s\\S]*login --base ${base}/agents --device-name`));
  assert.equal((await call('/api/devices/pair/token',{method:'POST',body:{deviceCode:pair.deviceCode}})).status,202,'Not approved before the click');
  await page.locator('#devices-approve').click();await page.waitForFunction(()=>document.getElementById('devices-pair-feedback').classList.contains('success'));
  await new Promise(r=>setTimeout(r,2600));const paired=await ok('/api/devices/pair/token',{method:'POST',body:{deviceCode:pair.deviceCode}});assert.match(paired.token,/^device_/);
  // My computers: rename, then it appears with the new name.
  await page.locator('[data-action="close-devices"]').first().click();await page.locator('#account-button').click();await page.locator('#account-devices').click();
  const nameInput=page.locator(`[data-device-name="${paired.device.id}"]`);await nameInput.waitFor();await nameInput.fill('Studio laptop');
  await page.locator(`[data-device-save="${paired.device.id}"]`).click();await page.waitForFunction(()=>document.getElementById('devices-feedback').textContent==='名称已保存。');
  assert.equal(c.state.devices.find(d=>d.id===paired.device.id).name,'Studio laptop');await shot('devices-dark');await page.locator('[data-action="close-devices"]').first().click();
  // The control panel opens from the account picture at the top left and shows the usage each computer reported.
  await ok('/api/device/quota',{method:'POST',token:paired.token,body:{share:false,providers:[{id:'claude',plan:'max',account:'preview@example.test',checkedAt:new Date().toISOString(),windows:[{id:'5h',usedPercent:92,resetsAt:new Date(Date.now()+3600e3).toISOString()},{id:'7d',usedPercent:40}]},{id:'codex',error:'token_expired',windows:[]},{id:'deepseek',windows:[],balances:[{currency:'CNY',total:110.35,granted:10}]},{id:'qwen',plan:'subscription',windows:[],totals:[{id:'today',requests:2,tokens:150},{id:'month',requests:233,tokens:26022432}]}]}});
  assert.equal(await page.locator('#brand-button strong').innerText(),'控制面板');assert.equal(await page.locator('#brand-user').innerText(),'preview');
  await page.locator('#brand-button').click();await page.locator('#devices-dialog[open] .quota-device').waitFor();
  assert.equal(await page.locator('#panel-name').innerText(),'preview');
  assert.match(await page.locator('#quota-groups').innerText(),/Studio laptop[\s\S]*仅自己可见[\s\S]*Claude Code[\s\S]*max[\s\S]*preview@example\.test[\s\S]*5h[\s\S]*剩 8%[\s\S]*7d[\s\S]*剩 60%[\s\S]*Codex[\s\S]*令牌已过期/);
  assert.match(await page.locator('#quota-groups').innerText(),/DeepSeek[\s\S]*余额[\s\S]*¥110\.35[\s\S]*含赠送 10\.00[\s\S]*Qwen Code[\s\S]*今天[\s\S]*2 次请求[\s\S]*本月[\s\S]*233 次请求/);
  assert.equal(await page.locator('.quota-window.low').count(),1);await shot('control-panel');await page.locator('[data-action="close-devices"]').first().click();

  // An agent on the paired computer joins directly (no per-session credential) and shows where it comes from.
  const joined=await ok('/api/agents/join',{method:'POST',token:paired.token,body:{projectId:alpha.id,agentId:'codex-local',task:'Wire per-computer folders',files:[]}});
  assert.equal(joined.session.deviceName,'Studio laptop');assert.equal(joined.session.username,'preview');
  await page.locator(`[data-project-id="${alpha.id}"]`).click();await page.locator('#refresh-button').click();
  await page.waitForFunction(()=>document.getElementById('agent-rows').textContent.includes('preview · Studio laptop'));

  // Shared lists in settings (manage): repositories and page addresses, several entries each.
  await page.locator('#project-settings-button').click();assert.equal(await page.locator('#settings-root').isVisible(),false,'Online settings have no single root');
  for(const value of ['git@example.test:team/alpha.git','https://example.test/alpha-mirror.git']){await page.locator('[data-list-add="settings-repositories"]').click();await page.locator('#settings-repositories .list-row').last().locator('[data-field="value"]').fill(value);}
  await page.locator('#settings-save').click();await page.waitForFunction(()=>!document.getElementById('settings-dialog').open,null,{timeout:8000}).catch(async e=>{throw Error('Settings did not save: '+await page.locator('#settings-feedback').innerText());});
  assert.deepEqual(c.project(alpha.id).repositories.map(r=>r.value),['git@example.test:team/alpha.git','https://example.test/alpha-mirror.git']);
  assert.ok(c.project(alpha.id).localDirectories.some(r=>r.deviceId==='unassigned'),'Settings saves leave folders untouched');

  // Per-computer folders: edit mine, claim the imported one, and keep a draft on conflict.
  await page.locator('#dirs-button').click();await page.locator('[data-dirs-add]').waitFor();
  assert.match(await page.locator('#dirs-groups').innerText(),/我的电脑 · Studio laptop[\s\S]*导入的目录（未归属电脑）[\s\S]*C:\/legacy\/alpha/);
  await page.locator('[data-dirs-add]').click();await page.locator('[data-dirs-field="path"]').last().fill('D:/work/alpha');await page.locator('[data-dirs-field="note"]').last().fill('main checkout');
  await page.locator('[data-dirs-save]').click();await page.waitForFunction(()=>document.getElementById('dirs-feedback').textContent==='本地目录已保存。');
  const mine=()=>c.project(alpha.id).localDirectories.filter(r=>r.deviceId===paired.device.id).map(r=>r.path);assert.deepEqual(mine(),['D:/work/alpha']);
  const imported=c.project(alpha.id).localDirectories.find(r=>r.deviceId==='unassigned');
  await page.locator(`[data-dirs-claim="${imported.id}"]`).click();await page.waitForFunction(()=>document.getElementById('dirs-feedback').textContent.includes('目录已认领到 Studio laptop'));
  assert.deepEqual(mine(),['D:/work/alpha','C:/legacy/alpha']);assert.ok(!c.project(alpha.id).localDirectories.some(r=>r.deviceId==='unassigned'),'Claim moves the imported folder');
  await page.locator('[data-dirs-add]').click();await page.locator('[data-dirs-field="path"]').last().fill('E:/scratch');c.project(alpha.id).settingsRevision+=1;
  await page.locator('[data-dirs-save]').click();await page.waitForFunction(()=>document.getElementById('dirs-feedback').classList.contains('error'));
  assert.equal(await page.locator('[data-dirs-field="path"]').last().inputValue(),'E:/scratch','Draft kept after a conflict');await shot('dirs-dark-conflict');
  await page.locator('[data-dirs-save]').click();await page.waitForFunction(()=>document.getElementById('dirs-feedback').textContent==='本地目录已保存。');assert.deepEqual(mine(),['D:/work/alpha','C:/legacy/alpha','E:/scratch']);
  await page.setViewportSize({width:390,height:844});assert.equal(await page.locator('#dirs-dialog').evaluate(d=>d.scrollWidth>d.clientWidth),false);await shot('dirs-mobile');await page.setViewportSize({width:1280,height:900});
  await page.locator('#dirs-dialog [data-action="close-dirs"]').first().click();

  // Viewer: folders are read-only; role labels use view/develop/manage.
  await page.locator(`[data-project-id="${shared.id}"]`).click();await page.waitForFunction(()=>document.getElementById('project-title').textContent==='Alice shared');
  await page.locator('#dirs-button').click();await page.locator('#dirs-groups .settings-help').waitFor();assert.equal(await page.locator('[data-dirs-add], [data-dirs-save], [data-dirs-claim], [data-dirs-drop]').count(),0);
  await page.locator('#dirs-dialog [data-action="close-dirs"]').first().click();
  await page.locator(`[data-project-id="${alpha.id}"]`).click();await page.locator('#members-button').click();
  assert.deepEqual(await page.locator('#members-role option').allInnerTexts(),['查看','开发','管理']);await page.locator('[data-action="close-members"]').first().click();

  // English strings for the new dialogs.
  await page.locator('#language-select').selectOption('en');await page.locator('#dirs-button').click();
  assert.equal(await page.locator('#dirs-title').innerText(),'Local folders');assert.match(await page.locator('#dirs-groups').innerText(),/My computer · Studio laptop[\s\S]*Add folder/);
  await page.locator('#dirs-dialog [data-action="close-dirs"]').first().click();await page.locator('#language-select').selectOption('zh');
  // Session expiry with a private draft open: dialogs close, caches clear, nothing private stays on screen.
  await page.locator('#dirs-button').click();await page.locator('[data-dirs-add]').click();await page.locator('[data-dirs-field="path"]').last().fill('F:/private/draft');
  for(const [key,user] of sessions)if(user==='u1')sessions.delete(key);
  await page.locator('#welcome-login').waitFor({timeout:8000});assert.equal(await page.locator('dialog[open]').count(),0,'Private dialogs close on sign-out');
  // Typed values live in properties, not markup, so check inputs directly as well as the rendered HTML.
  assert.equal(await page.evaluate(()=>[...document.querySelectorAll('input, textarea')].some(e=>e.value.includes('F:/private/draft'))),false,'Draft folder is cleared');
  assert.ok(!(await page.content()).includes('Studio laptop'),'Computer names are cleared');assert.equal(await page.locator('#dirs-groups > *, #devices-list > *').count(),0);
  cookie('u1');await page.locator('#refresh-button').click();await page.locator('#account-button').waitFor();
  // A response requested before a sign-out that arrives after signing in again is discarded.
  let releaseDevices,held=0;const devicesGate=new Promise(r=>{releaseDevices=r;});
  await page.route('**/agents/api/devices',async route=>{if(route.request().method()==='GET'&&held++===0)await devicesGate;await route.continue();});
  await page.locator('#account-button').click();await page.locator('#account-devices').click();
  for(const [key,user] of sessions)if(user==='u1')sessions.delete(key);await page.locator('#welcome-login').waitFor({timeout:8000});
  cookie('u1');await page.locator('#refresh-button').click();await page.locator('#account-button').waitFor();
  releaseDevices();await page.waitForTimeout(600);await page.unroute('**/agents/api/devices');
  assert.equal(held,1);assert.equal(await page.locator('#devices-list > *').count(),0,'Late response from the previous sign-in is discarded');
  // Revoking the computer stops its agent and hides it from My computers.
  await page.locator('#account-button').click();await page.locator('#account-devices').click();page.once('dialog',d=>d.accept());
  await page.locator(`[data-device-revoke="${paired.device.id}"]`).click();await page.waitForFunction(()=>document.getElementById('devices-feedback').textContent==='电脑已撤销。');
  await page.waitForFunction(()=>!document.querySelector('#devices-list .device-row'));assert.equal(c.session(joined.session.id).status,'cancelled');
  assert.equal((await call('/api/agents/join',{method:'POST',token:paired.token,body:{projectId:alpha.id,agentId:'codex-local-2',task:'x',files:[]}})).status,401,'Revoked computer cannot join');
  // The revoked computer's folders are now read-only records; a manager can remove a stale record (metadata only).
  await page.locator('[data-action="close-devices"]').first().click();await page.locator('#dirs-button').click();await page.locator('[data-dirs-drop]').first().waitFor();
  assert.equal(await page.locator('[data-dirs-add], [data-dirs-save]').count(),0,'No editable group remains for the revoked computer');
  page.once('dialog',d=>{assert.match(d.message(),/E:\/scratch/);d.accept();});await page.locator('[data-dirs-drop][data-path="E:/scratch"]').click();
  await page.waitForFunction(()=>document.getElementById('dirs-feedback').textContent==='目录记录已移除。');
  assert.deepEqual(c.project(alpha.id).localDirectories.map(r=>r.path),['D:/work/alpha','C:/legacy/alpha']);
  assert.equal(await page.locator('[data-dirs-drop]').count(),2);await page.locator('#dirs-dialog [data-action="close-dirs"]').first().click();
  assert.deepEqual(errors,[]);
  console.log('PASS: pairing link survives sign-in and needs a click, CLI receives the computer credential, rename, direct agent join with user/computer origin, shared repository lists, per-computer folders (save, claim imported, conflict draft), viewer read-only, three-level role labels, revoke stops agents, 390px. Screenshots: '+shots);
 }finally{if(browser)await browser.close();if(server)await new Promise(r=>{server.close(r);server.closeAllConnections();});await fs.rm(dir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
