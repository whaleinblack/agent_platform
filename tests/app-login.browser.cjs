// Sign-in of the Windows client through the browser, the download button, and frames that show whose agent runs where.
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),http=require('node:http'),path=require('node:path'),{createHash,randomBytes}=require('node:crypto'),{chatFixture}=require('./chat-fixture.cjs');
const {chromium}=require('playwright');
(async()=>{
 const f=await chatFixture({downloads:true}),{c,ids,origin,cookie}=f;let browser,returned=null;
 const program=http.createServer((req,res)=>{if(req.url.startsWith('/signed-in?'))returned=new URL(req.url,'http://127.0.0.1').searchParams;res.end('back in the program');});await new Promise(r=>program.listen(0,'127.0.0.1',r));
 const port=program.address().port,verifier=randomBytes(32).toString('base64url'),challenge=createHash('sha256').update(verifier).digest('base64url'),state=randomBytes(32).toString('base64url'),link=origin+'/agents/?app-login='+port+'.'+state+'.'+challenge+'&app-name='+encodeURIComponent('Desk <b>1</b>');
 const until=async(check,what)=>{for(const end=Date.now()+8000;Date.now()<end;){if(await check())return;await new Promise(r=>setTimeout(r,50));}throw Error('Timed out: '+what);};
 try{
  browser=await chromium.launch({channel:process.env.PLAYWRIGHT_CHANNEL||'msedge',headless:true});const context=await browser.newContext({viewport:{width:1280,height:900},locale:'zh-CN'}),page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  const shot=async name=>{if(process.env.SHOTS)await page.screenshot({path:path.join(process.env.SHOTS,name)});};
  // Signed out: straight to the account page, and the request is still there after signing in.
  await context.route('**/account/?next=**',route=>route.fulfill({contentType:'text/html',body:'account page'}));await page.goto(link);await page.waitForURL('**/account/?next=/agents/');
  await context.addCookies([{name:'chufa_session',value:cookie,url:origin}]);await page.goto(origin+'/agents/');await page.locator('#app-login-dialog').waitFor();
  assert.equal(await page.locator('#app-login-user').innerText(),'ann');assert.equal(await page.locator('#app-login-avatar').innerText(),'A');assert.match(await page.locator('#app-login-text').innerText(),/Desk <b>1<\/b>/);assert.ok(!page.url().includes(state),'nothing stays in the address');await shot('app-login.png');
  assert.equal(returned,null,'nothing happens without a click');await page.click('#app-login-confirm');await until(()=>returned,'return to the program');await page.waitForURL('**/signed-in?**');assert.equal(returned.get('state'),state);
  const call=(route,{token,method='GET',body}={})=>fetch(origin+'/agents'+route,{method,headers:{...(token?{Authorization:'Bearer '+token}:{}),...(body?{'Content-Type':'application/json'}:{})},body:body&&JSON.stringify(body)}),exchange=body=>call('/api/app-sessions/token',{method:'POST',body});
  const {token}=await (await exchange({code:returned.get('code'),verifier})).json();assert.match(token,/^app_/);assert.equal((await (await call('/api/auth/session',{token})).json()).user.username,'ann');assert.equal((await call('/api/projects',{token})).status,200);
  // Cancelling tells the program, and the question does not come back.
  returned=null;await page.goto(link);await page.locator('#app-login-dialog').waitFor();await page.keyboard.press('Escape');await until(()=>returned,'cancelled');assert.equal(returned.get('error'),'cancelled');assert.equal(returned.get('code'),null);await page.waitForURL('**/signed-in?**');
  await page.goto(origin+'/agents/');await page.waitForSelector('#agent-rows tr');assert.equal(await page.locator('#app-login-dialog').isVisible(),false);
  // A link that is not from the program is ignored.
  await page.goto(origin+'/agents/?app-login=80.'+state+'.'+challenge);await page.waitForSelector('#agent-rows tr');assert.equal(await page.locator('#app-login-dialog').isVisible(),false);
  // The client is listed and can be signed out here.
  await page.click('#account-button');await page.click('#account-devices');await page.locator('#app-sessions-list li').waitFor();assert.match(await page.locator('#app-sessions-list').innerText(),/Desk <b>1<\/b>/);await page.click('[data-app-revoke]');await page.locator('#app-sessions').waitFor({state:'hidden'});assert.equal((await call('/api/projects',{token})).status,401);await page.click('[data-action="close-devices"]');
  // Download button.
  const button=page.locator('#client-download');assert.equal(await button.getAttribute('href'),'downloads/AgentDesk-1.2.3-Portable.zip');assert.match(await button.getAttribute('title'),/1\.2\.3/);const [file]=await Promise.all([page.waitForEvent('download'),button.click()]);assert.equal(file.suggestedFilename(),'AgentDesk-1.2.3-Portable.zip');assert.equal(await fs.readFile(await file.path(),'utf8'),'package');
  // One computer: no frames. A second user's computer: one colour per user and computer, with names in the list and the tip.
  assert.equal(await page.locator('[class*="frame-"]').count(),0);assert.match(await page.locator('#agent-rows').innerText(),/用户 ann · 电脑 Desk/);
  await c.mutate(state=>{Object.assign(state.sessions.find(s=>s.agentId===ids.codex2),{username:'bob',issuedByUserId:'u2',deviceId:'pc2',deviceName:'Laptop'});});await page.reload();await page.waitForSelector('#agent-rows tr');
  const frame=async id=>(await page.locator('#agent-rows tr',{has:page.locator(`[data-session-id="${c.state.sessions.find(s=>s.agentId===id).id}"]`)}).locator('.avatar').first().getAttribute('class')).match(/frame-\d/)?.[0];
  assert.equal(await frame(ids.codex1),await frame(ids.claude));assert.ok(await frame(ids.codex2));assert.notEqual(await frame(ids.codex1),await frame(ids.codex2));assert.match(await page.locator('#agent-rows').innerText(),/用户 bob · 电脑 Laptop/);
  await page.click('#tab-messages');const tip=await page.locator('.chat-message',{has:page.locator('[data-message-id="m4"]')}).locator('.avatar title').first().textContent();assert.match(tip,/用户：bob\n电脑：Laptop/);assert.ok(tip.includes('ID：'+ids.codex2));await shot('frames-chat.png');await page.click('#tab-board');await shot('frames-list.png');
  await page.setViewportSize({width:360,height:760});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no horizontal overflow on a phone');await shot('frames-phone.png');
  assert.deepEqual(errors,[]);console.log('PASS app sign-in, download and frames');
 }finally{await browser?.close();program.close();await f.close();}
})().catch(error=>{console.error(error);process.exit(1);});
