// The message panel as a chat: client avatars, @recipients, acknowledgements, emoji, and safe rendering of message text.
const assert=require('node:assert/strict'),path=require('node:path'),{chatFixture}=require('./chat-fixture.cjs');
const {chromium}=require('playwright');
(async()=>{
 const f=await chatFixture(),{c,ids,origin,cookie}=f;let browser;
 try{
  browser=await chromium.launch({channel:process.env.PLAYWRIGHT_CHANNEL||'msedge',headless:true});const context=await browser.newContext({viewport:{width:1280,height:900},locale:'zh-CN'});await context.addCookies([{name:'chufa_session',value:cookie,url:origin}]);
  const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error'&&!m.location().url.endsWith('/favicon.ico'))errors.push(m.text()+' '+m.location().url);});await page.goto(origin+'/agents/');await page.waitForSelector('#agent-rows tr');
  const shot=async name=>{if(process.env.SHOTS)await page.screenshot({path:path.join(process.env.SHOTS,name)});};
  assert.match(await page.locator('#agent-rows').innerText(),/GPT-6\.3 Astra a401/);assert.equal(await page.locator('#side-compose #message-form').count(),1);await shot('chat-side.png');
  await page.click('#tab-messages');const box=id=>page.locator('.chat-message',{has:page.locator(`[data-message-id="${id}"]`)});await box('m5').waitFor();assert.equal(await page.locator('#chat-compose #message-form').count(),1);
  // The newest day first; the day before opens when the reader keeps scrolling up at the top.
  assert.equal(await box('m1').count(),0,'yesterday stays folded');assert.match(await page.locator('.chat-more').innerText(),/继续上滑查看/);
  for(let i=0;i<4&&!await box('m1').count();i++){await page.locator('#message-list').evaluate(n=>{n.scrollTop=0;});await page.locator('#message-list').hover();await page.mouse.wheel(0,-300);await page.waitForTimeout(600);}
  await box('m1').waitFor();assert.ok(await page.locator('#message-list').evaluate(n=>n.scrollTop>0),'the reader keeps their place');
  await page.locator('#message-list').evaluate(n=>{n.scrollTop=n.scrollHeight;});
  // Short names, with the whole ID on hover; two sessions of one client differ in colour.
  assert.equal(await box('m1').locator('.chat-name strong').innerText(),'Claude Opus 5.5 c924');assert.equal(await box('m1').locator('.chat-name strong').getAttribute('title'),ids.claude);assert.equal(await box('m1').locator('.mention').innerText(),'@GPT-6.3 Astra a401');assert.equal(await box('m4').locator('.mention').innerText(),'@全体');assert.equal(await box('m5').locator('.mention').innerText(),'@DeepSeek 89ab');
  const fill=id=>box(id).locator('.avatar').first().locator('circle').getAttribute('fill');assert.notEqual(await fill('m3'),await fill('m4'));
  assert.equal(await box('m2').locator('.chat-name').count(),0,'consecutive messages share a heading');assert.ok(await box('m5').evaluate(n=>n.classList.contains('mine')));
  assert.equal(await box('m4').locator('.chat-ack .avatar').count(),4,'the sender is not listed as a reader');assert.match(await box('m4').locator('.chat-ack').innerText(),/已确认：/);assert.match(await box('m2').locator('.chat-ack').innerText(),/等待确认/);
  assert.equal(await page.evaluate(()=>window.bad),undefined);assert.match(await box('m1').locator('.message-body').innerText(),/<img src=x/);
  assert.ok(await page.locator('#message-list').evaluate(n=>n.scrollHeight-n.scrollTop-n.clientHeight<4),'the newest message is in view');await shot('chat-dark.png');
  // Reactions: add, toggle off, and an emoji panel for any of them.
  const reactions=id=>c.state.messages.find(m=>m.id===id).reactions.map(r=>r.emoji+r.by);await box('m1').locator('.reaction.mine').click();await page.waitForFunction(()=>!document.querySelector('[data-message-id="m1"].mine'));assert.ok(!reactions('m1').includes('👍user:ann'));
  await box('m3').hover();await box('m3').locator('[data-action="emoji-react"]').click();await shot('chat-emoji.png');await page.locator('#emoji-panel [data-emoji="🚀"]').click();await box('m3').locator('.reaction.mine').waitFor();assert.deepEqual(reactions('m3'),['🚀user:ann']);
  // Choose @someone, insert an emoji, Shift+Enter for a line, Enter sends.
  await page.click('#recipient-button');assert.equal(await page.locator('.recipient-option b').first().innerText(),'全体');await page.fill('#recipient-search','a401');await page.keyboard.press('Enter');assert.deepEqual(await page.locator('#recipient-more .recipient-chip > span').allInnerTexts(),['@GPT-6.3 Astra a401']);
  await page.fill('#message-text','好的');await page.click('[data-action="emoji-insert"]');await page.locator('#emoji-panel [data-emoji="👌"]').click();await page.keyboard.press('Shift+Enter');await page.keyboard.type('第二行');await page.keyboard.press('Enter');await page.waitForFunction(()=>document.getElementById('message-text').value==='');
  const sent=c.state.messages.at(-1);assert.equal(sent.toAgentId,ids.codex1);assert.equal(sent.text,'好的👌\n第二行');assert.equal(sent.kind,'message');
  // Earlier messages load on request; the form returns to the side with its recipient on other tabs.
  await page.locator('#message-list').evaluate(n=>{n.scrollTop=0;});for(let i=0;i<5&&await page.locator('[data-action="more-messages"]').count();i++)await page.click('[data-action="more-messages"]');assert.ok(await page.locator('.chat-message').count()>=95,'every day can be opened');await page.click('#tab-board');assert.equal(await page.locator('#side-compose #message-form').count(),1);assert.match(await page.locator('#recipient-more').innerText(),/a401/);
  await page.click('#tab-messages');await page.selectOption('#theme-select','light');await shot('chat-light.png');await page.setViewportSize({width:360,height:760});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no horizontal overflow on a phone');await shot('chat-phone.png');
  // The project's avatar style: characters by model, chibi for small models, and a ring for a second session of one look.
  await page.setViewportSize({width:1280,height:900});await page.click('[data-action="edit-project"]');assert.equal(await page.locator('[name="avatarStyle"]:checked').inputValue(),'logo');await shot('chat-settings.png');
  await page.locator('.avatar-choice',{has:page.locator('[value="scale"]')}).click();await page.click('#settings-save');await page.waitForFunction(()=>!document.getElementById('settings-dialog').open);assert.equal(c.project('p1').avatarStyle,'scale');
  const face=id=>box(id).locator('.avatar').first().getAttribute('src');await page.waitForFunction(()=>document.querySelector('.chat-message img.avatar'));
  assert.equal(await face('m3'),'avatars/gpt-t5.jpg','Astra is the flagship tier');assert.equal(await face('m4'),'avatars/gpt-t1.jpg','Luna is the lowest tier');assert.ok(await page.evaluate(()=>[...document.querySelectorAll('.chat-message img.avatar')].filter(i=>i.complete).every(i=>i.naturalWidth===128)));
  // Without a declared model, a Codex agent is shown as GPT.
  await c.mutate(state=>{for(const s of state.sessions)if(s.agentId===f.ids.codex1)delete s.model;});await page.reload();await page.waitForFunction(()=>document.querySelector('.chat-message img.avatar'));assert.equal(await face('m3'),'avatars/gpt-t3.jpg','an unknown model shows the middle tier');
  // An agent that chose its ID is named like the others.
  await c.mutate(state=>{for(const s of state.sessions)if(s.agentId===ids.codex1)Object.assign(s,{agentId:'codex',model:'gpt-6.3-astra',tag:'beef'});for(const m of state.messages)if(m.fromAgentId===ids.codex1)m.fromAgentId='codex';});await page.reload();await page.waitForFunction(()=>document.querySelector('.chat-message img.avatar'));assert.equal(await box('m3').locator('.chat-name strong').innerText(),'GPT-6.3 Astra beef');await page.click('#tab-board');assert.match(await page.locator('#agent-rows').innerText(),/GPT-6\.3 Astra beef/);await page.click('#tab-messages');await page.waitForFunction(()=>document.querySelector('.chat-message img.avatar'));
  await page.locator('#message-list').evaluate(n=>{n.scrollTop=n.scrollHeight;});await page.waitForTimeout(300);await shot('chat-scale.png');
  // A reload, as phones do with pages in the background, comes back to the same project and tab.
  await page.reload();await page.waitForSelector('#panel-messages:not([hidden]) .chat-message');assert.equal(await page.evaluate(()=>document.querySelector('[data-tab][aria-selected="true"]').dataset.tab),'messages');
  assert.deepEqual(errors,[]);console.log('PASS chat');
 }finally{await browser?.close();await f.close();}
})().catch(error=>{console.error(error);process.exit(1);});
