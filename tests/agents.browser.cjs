// The agent list: one row per agent with online ones first, where it runs, its model, effort and model history; the
// card that a left click on an avatar opens, @ by right click, names with the owner's name, and leaving a project.
const assert=require('node:assert/strict'),path=require('node:path'),{chatFixture}=require('./chat-fixture.cjs');
const {chromium}=require('playwright');
(async()=>{
 const f=await chatFixture(),{c,ids,origin,cookie}=f;let browser;
 try{
  const at=minutes=>new Date(Date.now()-minutes*60000).toISOString();
  await c.mutate(state=>{
   const s=id=>state.sessions.find(item=>item.agentId===id);
   Object.assign(s(ids.claude),{model:'claude-opus-5-5-20260901',effort:'medium',models:[{model:'claude-fable-5-2',effort:'high',at:at(90)},{model:'claude-opus-5-5-20260901',effort:'high',at:at(30)},{model:'claude-opus-5-5-20260901',effort:'medium',at:at(10)}]});
   Object.assign(s(ids.codex1),{effort:'xhigh'});
   // A cloud agent: its computer has no local service, so nothing is linked.
   state.sessions.push({...s(ids.claude),id:'s-cloud',agentId:'4bbde206-f485-4344-a059-4014a46cffe3',model:'Muse Spark 1.3',effort:'high',models:undefined,deviceId:'cloud',deviceName:'Muse-remote',tokenHash:'y'});
   // A subagent is not listed; it counts under its parent.
   state.sessions.push({...s(ids.claude),id:'s-child',agentId:'helper-subagent',parentAgentId:ids.claude,parentSessionId:s(ids.claude).id,tag:undefined,models:undefined,tokenHash:'z'});
  });
  browser=await chromium.launch({channel:process.env.PLAYWRIGHT_CHANNEL||'msedge',headless:true});const context=await browser.newContext({viewport:{width:1280,height:900},locale:'zh-CN'});await context.addCookies([{name:'chufa_session',value:cookie,url:origin}]);
  const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error'&&!m.location().url.endsWith('/favicon.ico'))errors.push(m.text());});
  const shot=async name=>{if(process.env.SHOTS)await page.screenshot({path:path.join(process.env.SHOTS,name)});};
  await page.goto(origin+'/agents/');await page.waitForSelector('#agent-rows tr');
  const row=id=>page.locator('#agent-rows tr',{has:page.locator(`[data-session-id="${c.state.sessions.find(s=>s.agentId===id).id}"]`)});
  // One row per agent; the finished one is listed after those online.
  assert.equal(await page.locator('#agent-rows tr').count(),6);assert.match(await row('4bbde206-f485-4344-a059-4014a46cffe3').locator('.agent-owner').innerText(),/Muse-remote · 远程/);assert.match(await page.locator('#agent-rows tr').last().getAttribute('class'),/offline/);
  assert.match(await row(ids.codex1).locator('.agent-owner').innerText(),/ann · Desk[\s\S]*本地/);assert.doesNotMatch(await row(ids.deep).locator('.agent-owner').innerText(),/远程/);
  assert.equal(await row('4bbde206-f485-4344-a059-4014a46cffe3').locator('.wake-light').innerText(),'不可唤醒');assert.match(await row('4bbde206-f485-4344-a059-4014a46cffe3').locator('.wake-light').getAttribute('class'),/off/);
  assert.equal(await page.locator('[data-session-id="s-child"]').count(),0,'subagents are not listed');assert.equal(await row(ids.claude).locator('.subagent-chip').innerText(),'子代理 1');
  // The grid: avatar, name, owner and computer; the border tells active from idle, offline tiles are grey.
  await page.click('[data-agent-layout="grid"]');await page.waitForSelector('#agent-grid .agent-tile');assert.equal(await page.locator('#agent-table-wrap').isHidden(),true);
  assert.equal(await page.locator('#agent-grid .agent-tile').count(),6);assert.match(await page.locator('#agent-grid .agent-tile').last().getAttribute('class'),/offline/);
  assert.ok(await page.locator('#agent-grid .agent-tile.active, #agent-grid .agent-tile.idle').count()>=4);assert.equal(await page.locator('#agent-grid .agent-tile .model-cell').count(),0,'tiles show no model details');
  await shot('agents-grid.png');await page.reload();await page.waitForSelector('#agent-grid .agent-tile');await page.click('[data-agent-layout="list"]');await page.waitForSelector('#agent-rows tr');
  // Model for people, the ID it was declared with, and the effort.
  assert.match(await row(ids.claude).locator('.model-cell').innerText(),/Claude Opus 5\.5 medium[\s\S]*claude-opus-5-5-20260901/);assert.match(await row(ids.codex1).locator('.model-cell').innerText(),/xhigh/);
  // The model history, newest first.
  await row(ids.claude).locator('[data-action="model-history"]').click();await page.locator('#who-card').waitFor();
  assert.deepEqual((await page.locator('#who-card .model-history li b').allInnerTexts()),['Claude Opus 5.5','Claude Opus 5.5','Claude Fable 5.2']);await shot('agents-history.png');
  await page.keyboard.press('Escape');assert.equal(await page.locator('#who-card').isHidden(),true);
  // A left click on an avatar opens the card; @ from there notifies with the next message.
  await page.click('#tab-messages');const box=id=>page.locator('.chat-message',{has:page.locator(`[data-message-id="${id}"]`)});await box('m5').waitFor();
  for(let i=0;i<4&&!await box('m1').count();i++){await page.locator('#message-list').evaluate(n=>{n.scrollTop=0;});await page.locator('#message-list').hover();await page.mouse.wheel(0,-300);await page.waitForTimeout(600);}
  await box('m1').locator('.avatar').first().click();await page.locator('#who-card').waitFor();
  assert.match(await page.locator('#who-card').innerText(),/Claude Opus 5\.5 c924[\s\S]*本地[\s\S]*思考强度 medium[\s\S]*ann · Desk/);await shot('agents-card.png');
  await page.locator('#who-card [data-action="card-notify"]').click();assert.match(await page.locator('#recipient-more').innerText(),/Claude Opus 5\.5 c924/);
  // A right click on an avatar does the same without the card.
  await box('m3').locator('.avatar').first().click({button:'right'});assert.match(await page.locator('#recipient-more').innerText(),/GPT-6\.3 Astra a401/);assert.equal(await page.locator('#who-card').isHidden(),true);
  // With a second person in the project, agents carry their owner's name.
  await c.mutate(state=>{Object.assign(state.sessions.find(s=>s.agentId===ids.codex2),{username:'bob',userDisplayName:'bob',issuedByUserId:'u2',deviceId:'pc2',deviceName:'Laptop'});});
  await page.reload();await page.click('#tab-agents');await page.waitForSelector('#agent-rows tr');
  assert.match(await row(ids.codex2).locator('.agent-name').innerText(),/^bob's GPT-6 Luna/);assert.match(await row(ids.codex1).locator('.agent-name').innerText(),/^ann's GPT-6\.3 Astra a401/);
  // The owner sends the finished agent away; it is hidden until the history switch shows it.
  await row(ids.deep).locator('[data-action="depart-agent"]').click();await page.locator('#depart-dialog[open]').waitFor();await shot('agents-leave.png');
  await page.click('#confirm-depart-button');await page.waitForFunction(()=>!document.getElementById('depart-dialog').open);
  assert.deepEqual(c.project('p1').departed.map(d=>d.agentId),[ids.deep]);await page.waitForFunction(()=>document.querySelectorAll('#agent-rows tr').length===5);
  await page.locator('#show-history').check();await page.waitForFunction(()=>document.querySelectorAll('#agent-rows tr').length===6);assert.match(await row(ids.deep).innerText(),/已退出项目/);
  await page.setViewportSize({width:390,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'no horizontal overflow on a phone');await shot('agents-phone.png');
  assert.deepEqual(errors,[]);console.log('PASS agents');
 }finally{await browser?.close();await f.close();}
})().catch(error=>{console.error(error);process.exit(1);});
