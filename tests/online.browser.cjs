// Optional browser QA for the online edition: real HTTP server with OnlineAccess, a fake identity service,
// temporary state and synthetic projects. The central /account/ service is simulated by request interception.
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {chromium}=require(process.env.PLAYWRIGHT_PATH||'playwright');
(async()=>{
 const {Coordinator}=await import('../lib/coordinator.mjs'),{createHttpServer}=await import('../lib/http-server.mjs'),{OnlineAccess}=await import('../lib/online-access.mjs');
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'online-ui-')),shots=await fs.mkdtemp(path.join(os.tmpdir(),'online-shots-'));let browser,server;
 const users={u1:{id:'u1',username:'preview',role:'user'},u2:{id:'u2',username:'alice',role:'user'},u3:{id:'u3',username:'bob',role:'user'}};
 const sessions=new Map();let identityDown=false;
 // Invite eligibility by login username, and central sessions that are signed in but not allowed here.
 const ineligible={nobody:[404,'USER_NOT_FOUND'],noaccess:[403,'APP_ACCESS_REQUIRED'],disabled:[403,'ACCOUNT_DISABLED'],temppass:[403,'PASSWORD_CHANGE_REQUIRED'],outage:[503,'IDENTITY_UNAVAILABLE']};
 const deniedSessions={noaccess:'APP_ACCESS_REQUIRED',temppass:'PASSWORD_CHANGE_REQUIRED',disabled:'ACCOUNT_DISABLED'};
 const fail=(status,code)=>{throw Object.assign(Error(code),{status,details:{code}});};
 const cookie=user=>{const value=(user+'_'.repeat(43)).slice(0,43);sessions.set(value,user);return value;};
 const identity={
  async session(header){if(identityDown)throw Object.assign(Error('Account verification is temporarily unavailable.'),{status:503,details:{code:'IDENTITY_UNAVAILABLE'}});const m=/chufa_session=([A-Za-z0-9_-]{43})/.exec(header||''),id=m&&sessions.get(m[1]);if(deniedSessions[id])fail(403,deniedSessions[id]);return id?{user:users[id],sessionId:'session-'+m[1].slice(0,8)}:null;},
  // Sponsor checks for agents keep using lookupUser; project invites go through the eligibility lookup.
  async lookupUser({id,username}){return Object.values(users).find(u=>u.id===id||u.username===username)||null;},
  async lookupInvitee({id,username}){if(ineligible[username])fail(...ineligible[username]);return Object.values(users).find(u=>u.id===id||u.username===username)||fail(404,'USER_NOT_FOUND');}
 };
 try{
  const c=await new Coordinator(path.join(dir,'state'),{metadataOnly:true}).init(),online=new OnlineAccess(c,{identity,origin:'http://localhost:1',basePath:'/agents'});
  server=createHttpServer(c,path.resolve(__dirname,'../public'),{port:0,online});await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const base='http://localhost:'+server.address().port;online.origin=base;
  // Alice owns a second project and invites preview as a viewer, all through the online HTTP API.
  const as=async(user,route,method='GET',body)=>{const jar='chufa_session='+cookie(user),session=await (await fetch(base+'/agents/api/auth/session',{headers:{Cookie:jar}})).json();
   const response=await fetch(base+'/agents'+route,{method,headers:{Cookie:jar,Origin:base,Authorization:'Bearer '+session.token,'Content-Type':'application/json'},body:body&&JSON.stringify(body)});assert.ok(response.ok,route+' '+response.status+' '+await response.clone().text());return response.json();};
  const shared=(await as('u2','/api/projects','POST',{name:'Alice shared',root:'',leaseMs:45000,idleMs:300000})).project;
  await as('u2',`/api/projects/${shared.id}/members`,'POST',{username:'preview',role:'viewer',baseRevision:0});

  browser=await chromium.launch({channel:process.env.PLAYWRIGHT_CHANNEL||'msedge',headless:true});
  const context=await browser.newContext({viewport:{width:1280,height:900}}),page=await context.newPage(),errors=[],requests=[];
  page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{const u=new URL(r.url());if(u.origin===base)requests.push({method:r.method(),path:u.pathname,auth:r.headers().authorization||'',body:r.postData()});});
  let logouts=0;await context.route('**/account/api/logout',async route=>{logouts++;assert.equal(route.request().method(),'POST');assert.equal(route.request().postData(),'{}');for(const [key,user] of sessions)if(user==='u1')sessions.delete(key);await route.fulfill({status:200,contentType:'application/json',body:'{"ok":true}'});});
  const shot=name=>page.screenshot({path:path.join(shots,name+'.png'),animations:'disabled'});
  const visible=selector=>page.locator(selector).isVisible();

  // Identity outage on first load is a connection error, not a sign-out.
  identityDown=true;await page.goto(base+'/agents');assert.equal(new URL(page.url()).pathname,'/agents/','Bare base path redirects to the trailing slash');
  await page.locator('#sync-error').waitFor();assert.equal(await visible('#welcome-login'),false);assert.equal(await visible('#account-login'),false);
  // Signed out: only the central sign-in entry, no project requests, no local owner launcher.
  identityDown=false;await page.locator('#sync-error [data-action="refresh"]').click();await page.locator('#welcome-login').waitFor();
  assert.equal(await page.locator('#welcome-login').getAttribute('href'),'/account/?next=/agents/');assert.equal(await page.locator('#account-login').getAttribute('href'),'/account/?next=/agents/');
  assert.equal(await page.locator('#connection-text').innerText(),'未登录');assert.equal(await page.locator('#project-empty').innerText(),'登录后查看项目');
  assert.equal(await visible('#owner-sign-in'),false);assert.equal(await visible('#sync-error'),false);assert.equal(await visible('#welcome [data-action="open-project"]'),false);
  assert.ok(!requests.some(r=>/\/api\/(bootstrap|projects)/.test(r.path)),'No project data is requested while signed out');await shot('signed-out-dark');

  // Sign in through the central cookie; the page picks it up on refresh.
  await context.addCookies([{name:'chufa_session',value:cookie('u1'),url:base}]);await page.locator('#refresh-button').click();
  await page.locator('#account-button').waitFor();assert.equal(await page.locator('#account-name').innerText(),'preview');assert.equal(await visible('#account-login'),false);
  await page.locator(`[data-project-id="${shared.id}"]`).waitFor();
  // Create a project online: root is an optional note and rule installation is not offered.
  await page.locator('.sidebar [data-action="open-project"]').click();assert.equal(await visible('#new-project-policy'),false);assert.equal(await page.locator('#new-project-root').getAttribute('required'),null);
  await page.locator('#new-project-name').fill('Online alpha');await page.locator('#create-project-button').click();await page.waitForFunction(()=>document.getElementById('project-title').textContent==='Online alpha');
  const alpha=c.visibleProjects().find(p=>p.name==='Online alpha');assert.equal(alpha.ownerUsername,'preview');
  assert.match(await page.locator('#project-access').innerText(),/所有者 preview · 你的角色：所有者/);assert.equal(await visible('#policy-button'),false);
  assert.equal(await page.locator('#project-settings-button').isEnabled(),true);assert.equal(await page.locator('#members-button').isEnabled(),true);

  // Members: add, change role, each ineligible account, already a member, stale revision, remove.
  await page.locator('#members-button').click();await page.locator('#members-list .member-row').first().waitFor();
  assert.match(await page.locator('#members-list').innerText(),/preview[\s\S]*所有者/);
  await page.locator('#members-username').fill('bob');await page.locator('#members-role').selectOption('editor');await page.locator('#members-add').click();
  await page.waitForFunction(()=>document.getElementById('members-feedback').textContent==='成员已添加。');assert.equal(await page.locator('[data-member-role="u3"]').inputValue(),'editor');
  await page.locator('[data-member-role="u3"]').selectOption('viewer');await page.waitForFunction(()=>document.getElementById('members-feedback').textContent==='角色已更新。');
  assert.equal(c.project(alpha.id).members.find(m=>m.userId==='u3').role,'viewer');
  const membersLoads=()=>requests.filter(r=>r.method==='GET'&&r.path===`/agents/api/projects/${alpha.id}/members`).length,loadsBefore=membersLoads();
  const inviteError=async(username,text)=>{await page.locator('#members-username').fill(username);await page.locator('#members-add').click();
   await page.waitForFunction(t=>{const f=document.getElementById('members-feedback');return f.classList.contains('error')&&f.textContent===t;},text);};
  await inviteError('nobody','找不到这个账号。请输入准确的登录用户名（昵称可能重名）。');
  await inviteError('noaccess','这个账号还没有开通 Agent 协调台使用权限，请先在 chufa.wang 用户管理中为其开通 agents 服务。');
  await inviteError('disabled','这个账号已停用，无法加入项目。');
  await inviteError('temppass','这个账号需要本人先登录 chufa.wang 修改临时密码，之后才能加入项目。');
  await inviteError('outage','账户服务暂时不可用，请稍后重试。');
  await inviteError('bob','这个用户已经是项目成员。');
  assert.equal(membersLoads(),loadsBefore,'Eligibility errors and MEMBER_EXISTS keep the list without reloading');assert.equal(await page.locator('#members-username').inputValue(),'bob','The typed username is kept');
  await page.locator('#language-select').selectOption('en');await inviteError('nobody','Account not found. Enter the exact login username (display names can repeat).');await page.locator('#language-select').selectOption('zh');
  c.project(alpha.id).membershipRevision+=1;await page.locator('[data-member-role="u3"]').selectOption('editor');
  await page.waitForFunction(()=>document.getElementById('members-feedback').textContent==='成员列表已被其他操作更新，已重新载入。');
  assert.ok(membersLoads()>loadsBefore,'Only MEMBERSHIP_CONFLICT reloads the list');
  await shot('members-dark');
  page.once('dialog',d=>d.accept());await page.locator('[data-member-remove="u3"]').click();await page.waitForFunction(()=>document.getElementById('members-feedback').textContent==='成员已移除。');
  assert.ok(!c.project(alpha.id).members.some(m=>m.userId==='u3'));await page.locator('[data-action="close-members"]').click();


  // Rules: local AGENTS.md is not reachable online.
  await page.locator('#tab-rules').click();await page.locator('#rules-content').waitFor();
  assert.equal(await page.locator('#rules-local-access').innerText(),'需连接本地设备');assert.equal(await visible('#rules-local-text'),false);

  // Viewer project: read-only controls, disabled menu commands that keyboard navigation skips.
  await page.locator(`[data-project-id="${shared.id}"]`).click();await page.waitForFunction(()=>document.getElementById('project-title').textContent==='Alice shared');
  assert.match(await page.locator('#project-access').innerText(),/所有者 alice · 你的角色：查看/);
  assert.equal(await page.locator('#project-settings-button').isDisabled(),true);assert.equal(await page.locator('#message-fields').evaluate(f=>f.disabled),true);assert.equal(await page.locator('#send-button').isDisabled(),true);
  await page.locator('#tab-board').click();assert.equal(await page.locator('[data-action="open-note"]').isDisabled(),true);
  await page.locator('#tab-roadmap').click();await page.locator('[data-roadmap-view="code"]').click();assert.equal(await page.locator('#roadmap-html').isDisabled(),true);assert.equal(await page.locator('#roadmap-assign').isDisabled(),true);
  await page.locator(`[data-project-id="${shared.id}"]`).focus();await page.keyboard.press('Shift+F10');
  assert.equal(await page.evaluate(()=>document.activeElement.dataset.projectCommand),'rules','Disabled settings is skipped');
  assert.equal(await page.locator('[data-project-command="settings"]').isDisabled(),true);assert.equal(await page.locator('[data-project-command="delete"]').isDisabled(),true);
  await page.keyboard.press('ArrowDown');assert.equal(await page.evaluate(()=>document.activeElement.dataset.projectCommand),'members');await page.keyboard.press('Enter');
  await page.locator('#members-list .member-row').nth(1).waitFor();assert.equal(await visible('#members-add-fields'),false);assert.equal(await page.locator('#members-list select').count(),0);
  await page.locator('[data-action="close-members"]').click();
  // The page still thinks preview manages the shared project, but the server has demoted them.
  const self=()=>c.project(shared.id).members.find(m=>m.userId==='u1');self().role='admin';await page.locator('#refresh-button').click();
  await page.waitForFunction(()=>!document.getElementById('project-settings-button').disabled);await page.locator('#members-button').click();await page.locator('#members-add-fields').waitFor();
  self().role='viewer';await page.locator('#members-username').fill('bob');await page.locator('#members-add').click();
  await page.waitForFunction(()=>document.getElementById('members-feedback').textContent==='你在此项目中的角色不能管理成员。');
  await page.locator('[data-action="close-members"]').click();await page.locator('#refresh-button').click();await page.waitForFunction(()=>document.getElementById('project-settings-button').disabled);

  // Account menu keyboard behaviour.
  await page.locator('#account-button').click();assert.equal(await page.evaluate(()=>document.activeElement.id),'account-devices');
  await page.keyboard.press('ArrowDown');assert.equal(await page.evaluate(()=>document.activeElement.id),'account-settings-link');
  await page.keyboard.press('End');assert.equal(await page.evaluate(()=>document.activeElement.id),'account-logout');
  await page.keyboard.press('Escape');assert.equal(await visible('#account-menu'),false);assert.equal(await page.evaluate(()=>document.activeElement.id),'account-button');

  // Every app request uses the base path; writes carry the central-session CSRF token, never a local owner credential.
  const outside=requests.filter(r=>!r.path.startsWith('/agents/')&&!(r.path==='/agents'&&r.method==='GET'));
  assert.deepEqual(outside.map(r=>r.path),[],'All app requests stay under /agents/ (only the first bare navigation is redirected)');
  assert.ok(requests.filter(r=>r.method!=='GET').every(r=>r.auth.startsWith('Bearer csrf_')),'Writes use the central-session CSRF token');

  // Light theme and phone layout.
  await page.locator('#theme-select').selectOption('light');await page.setViewportSize({width:390,height:844});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,'No overflow at 390px');await shot('signed-in-light-mobile');
  await page.setViewportSize({width:1280,height:900});

  // Sign out through the central service; local data is cleared and no further project requests are made.
  await page.locator('#account-button').click();await page.locator('#account-logout').click();await page.locator('#welcome-login').waitFor();
  assert.equal(logouts,1);assert.equal(await page.locator('#project-list .project-button').count(),0);assert.equal(await visible('#account-button'),false);
  const after=requests.length;await page.locator('#refresh-button').click();await page.waitForTimeout(500);
  assert.ok(!requests.slice(after).some(r=>/\/api\/(bootstrap|projects)/.test(r.path)),'Signed out again: no project requests');

  // Signed in centrally but not allowed here: the welcome page explains why, with the right next step.
  const notices=[['noaccess','暂无 Agent 协调台使用权限',/还没有开通 Agent 协调台/,'切换账号','/account/?next=/agents/'],
   ['temppass','需要先修改密码',/临时密码/,'前往修改密码','/account/'],['disabled','账号已停用',/已停用/,'切换账号','/account/?next=/agents/']];
  for(const [user,title,text,action,href] of notices){
   const denied=await browser.newContext({viewport:{width:1280,height:900}}),deniedPage=await denied.newPage(),deniedPaths=[];deniedPage.on('pageerror',e=>errors.push(e.message));
   deniedPage.on('request',r=>deniedPaths.push(new URL(r.url()).pathname));await denied.addCookies([{name:'chufa_session',value:cookie(user),url:base}]);
   await deniedPage.goto(base+'/agents/');await deniedPage.locator('#welcome-login').waitFor();
   assert.equal(await deniedPage.locator('#welcome-title').innerText(),title);assert.match(await deniedPage.locator('#welcome-text').innerText(),text);
   assert.equal(await deniedPage.locator('#welcome-login-text').innerText(),action);assert.equal(await deniedPage.locator('#welcome-login').getAttribute('href'),href);
   assert.ok(!deniedPaths.some(p=>/\/api\/(bootstrap|projects)/.test(p)),'No project data for a denied account');
   if(user==='noaccess'){await deniedPage.screenshot({path:path.join(shots,'denied-dark.png'),animations:'disabled'});
    await deniedPage.locator('#language-select').selectOption('en');assert.equal(await deniedPage.locator('#welcome-title').innerText(),'No access to Agent Coordinator');assert.equal(await deniedPage.locator('#welcome-login-text').innerText(),'Switch account');}
   await denied.close();
  }
  assert.deepEqual(errors,[]);
  console.log('PASS: base path + 308, identity outage vs sign-out, central sign-in link, online create without local rules, owner/viewer permission gating, members add/role/each invite code/already-member without reload/conflict reload/remove, server-side demotion message, denied-account welcome pages (no access, temporary password, disabled), unavailable local rules, menu keyboard skipping disabled commands, account menu, CSRF-token writes, 390px light, central sign-out. Screenshots: '+shots);
 }finally{if(browser)await browser.close();if(server)await new Promise(r=>{server.close(r);server.closeAllConnections();});await fs.rm(dir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
