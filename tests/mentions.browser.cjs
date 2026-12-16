// People in the chat: @ completion in the text, people with several computers, mentions, and read marks.
const assert=require('node:assert/strict'),path=require('node:path'),{chatFixture}=require('./chat-fixture.cjs');
const {chromium}=require('playwright');
(async()=>{
 const f=await chatFixture(),{c,ids,origin,cookie}=f;let browser;
 await c.mutate(state=>{
  state.projects[0].members=[{userId:'u2',username:'bob',role:'editor'},{userId:'u3',username:'eve',role:'viewer'}];
  state.devices.push({id:'bob-desk',userId:'u2',name:'Bob Desk',createdAt:new Date().toISOString(),tokenHash:'y'},{id:'bob-laptop',userId:'u2',name:'Bob Laptop',createdAt:new Date().toISOString(),tokenHash:'z'},{id:'elsewhere',userId:'u2',name:'Not in this project',createdAt:new Date().toISOString(),tokenHash:'w'});
  const at=new Date().toISOString();
  state.messages.push({id:'b1',projectId:'p1',fromAgentId:'user:bob',fromDevice:{id:'bob-desk',name:'Bob Desk'},toAgentId:'user:ann',text:'你看下这个？',kind:'message',createdAt:at,deliveredTo:[]},{id:'b2',projectId:'p1',fromAgentId:'user:bob',fromDevice:{id:'bob-laptop',name:'Bob Laptop'},toAgentId:'*',text:'我换了台电脑',kind:'message',createdAt:at,deliveredTo:[]});
 });
 try{
  browser=await chromium.launch({channel:process.env.PLAYWRIGHT_CHANNEL||'msedge',headless:true});const context=await browser.newContext({viewport:{width:1280,height:900},locale:'zh-CN'});await context.addCookies([{name:'chufa_session',value:cookie,url:origin}]);
  const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));await page.goto(origin+'/agents/');await page.waitForSelector('#agent-rows tr');
  const shot=async name=>{if(process.env.SHOTS)await page.screenshot({path:path.join(process.env.SHOTS,name)});},until=async(check,what)=>{for(const end=Date.now()+8000;Date.now()<end;){if(await check())return;await new Promise(r=>setTimeout(r,50));}throw Error('Timed out: '+what);},last=()=>c.state.messages.at(-1);
  // A message to me is counted until it is on screen.
  assert.equal(await page.locator('.project-button .unread').innerText(),'1');assert.match(await page.title(),/^\(1\)/);assert.deepEqual(c.state.messages.find(m=>m.id==='b1').deliveredTo,[]);
  await page.click('#tab-messages');await until(()=>c.state.messages.find(m=>m.id==='b1').deliveredTo.includes('user:ann'),'read mark');assert.ok(!c.state.messages.find(m=>m.id==='b2').deliveredTo.length,'a broadcast is not for me alone');await page.locator('.project-button .unread').waitFor({state:'detached'});
  const box=id=>page.locator('.chat-message',{has:page.locator(`[data-message-id="${id}"]`)});assert.equal(await box('b1').locator('.chat-name strong').innerText(),'bob（Bob Desk）');assert.equal(await box('b2').locator('.chat-name strong').innerText(),'bob（Bob Laptop）');assert.match(await box('b1').getAttribute('class'),/for-me/);
  // The list: people, their computers when there is more than one, then agents. Not myself, and no computer from elsewhere.
  const text=page.locator('#message-text'),names=()=>page.locator('#mention-panel b').allInnerTexts();
  await text.click();await text.pressSequentially('@');await page.locator('#mention-panel').waitFor();assert.deepEqual((await names()).slice(0,5),['全体','bob','bob（Bob Desk）','bob（Bob Laptop）','eve']);await shot('mention-list.png');
  await text.pressSequentially('lap');assert.deepEqual(await names(),['bob（Bob Laptop）']);await page.keyboard.press('Enter');assert.equal(await text.inputValue(),'');assert.equal(await page.locator('#recipient-current > span').innerText(),'@bob（Bob Laptop）');
  // Later in the text it mentions others as well; a mail address does not open the list.
  await text.pressSequentially('写信给 a@b');assert.equal(await page.locator('#mention-panel').isVisible(),false);await text.fill('');await text.pressSequentially('请和@c924');await page.keyboard.press('Tab');assert.equal(await text.inputValue(),'请和@Claude Opus 5.5 c924 ');
  await text.pressSequentially('还有 @ev');await page.locator('#mention-panel [data-mention="user:eve"]').click();await text.pressSequentially('一起看');await page.keyboard.press('Enter');await until(()=>last().text.endsWith('一起看'),'sent');
  assert.equal(last().toAgentId,'user:bob:bob-laptop');assert.deepEqual(last().mentions,[ids.claude,'user:eve']);assert.equal(last().fromAgentId,'user:ann');await page.locator(`[data-message-id="${last().id}"]`).first().waitFor();assert.deepEqual(await box(last().id).locator('.chat-to .mention').allInnerTexts(),['@bob（Bob Laptop）','@Claude Opus 5.5 c924','@eve']);
  // A mention that was deleted again is not sent. Arrow keys move, Escape closes without sending.
  await text.pressSequentially('好 @ev');await page.keyboard.press('Enter');await text.fill('算了');await text.press('End');await page.keyboard.press('Enter');await until(()=>last().text==='算了','second message');await page.waitForFunction(()=>document.getElementById('message-text').value===''&&!document.getElementById('message-fields').disabled);assert.equal(last().mentions,undefined);
  await text.pressSequentially('@');await page.keyboard.press('ArrowDown');await page.keyboard.press('ArrowDown');assert.equal(await page.locator('#mention-panel [aria-selected="true"] b').innerText(),'bob（Bob Desk）');await page.keyboard.press('Escape');assert.equal(await page.locator('#mention-panel').isVisible(),false);assert.equal(last().text,'算了');
  await text.fill('');await text.pressSequentially('@全');await page.keyboard.press('Enter');assert.equal(await page.locator('#recipient-current > span').innerText(),'@全体');await shot('mention-chat.png');
  // Quoting: the author's computer becomes the recipient, the quote is sent, shown and leads back to the original.
  await box('b2').locator('[data-action="reply"]').click();assert.equal(await page.locator('#message-quote').isVisible(),true);assert.equal(await page.locator('#message-quote-name').innerText(),'bob（Bob Laptop）');assert.equal(await page.locator('#recipient-current > span').innerText(),'@bob（Bob Laptop）');
  await page.click('[data-action="drop-quote"]');assert.equal(await page.locator('#message-quote').isVisible(),false);await page.locator('.chat-entry, .chat-message').first().waitFor();
  await box('b1').locator('[data-action="reply"]').click();await page.click('#tab-board');await page.click('#tab-messages');assert.equal(await page.locator('#message-quote').isVisible(),true,'the quote stays with the draft');await text.fill('看过了');await page.keyboard.press('Enter');await until(()=>last().text==='看过了','reply');
  assert.deepEqual(last().replyTo,{id:'b1',fromAgentId:'user:bob',fromDevice:{id:'bob-desk',name:'Bob Desk'},text:'你看下这个？'});assert.equal(last().toAgentId,'user:bob:bob-desk');assert.equal(await page.locator('#message-quote').isVisible(),false);
  const own=page.locator(`[data-entry="${last().id}"]`);await own.waitFor();assert.match(await own.locator('.chat-quote').innerText(),/bob（Bob Desk）\s+你看下这个？/);await shot('quote.png');await own.locator('.chat-quote').click();await page.locator('[data-entry="b1"].found').waitFor();
  // Several recipients: the plus appears next to the first one, every further one is a chip that can be removed, and a
  // mention in the text shows up as a chip as well.
  const chips=()=>page.locator('#recipient-more .recipient-chip > span').allInnerTexts(),choose=async name=>{await page.locator('#recipient-options .recipient-option',{has:page.locator('b',{hasText:new RegExp('^'+name+'$')})}).click();};
  await page.click('#recipient-button');await page.locator('#recipient-options [data-recipient="*"]').click();assert.equal(await page.locator('#recipient-add').isVisible(),false,'everyone needs no plus');
  await page.click('#recipient-button');await choose('bob');await page.click('#recipient-add');assert.equal(await page.locator('#recipient-options [data-recipient="*"], #recipient-options [data-recipient="user:bob"]').count(),0);await choose('eve');await page.click('#recipient-add');await choose('GPT-6 Luna b402');assert.deepEqual(await chips(),['@eve','@GPT-6 Luna b402']);
  await text.fill('');await text.pressSequentially('@c924');await page.keyboard.press('Enter');assert.deepEqual(await chips(),['@eve','@GPT-6 Luna b402','@Claude Opus 5.5 c924'],'@ adds to chosen recipients');await text.pressSequentially('大家看 @a401');await page.keyboard.press('Enter');assert.equal((await chips()).at(-1),'@GPT-6.3 Astra a401');await shot('recipients.png');
  await page.locator('[data-action="drop-recipient"][data-recipient="user:eve"]').click();await page.click('#tab-board');await page.click('#tab-messages');assert.equal((await chips()).length,3);await text.press('End');await page.keyboard.press('Enter');await until(()=>last().text.startsWith('大家看'),'message to several');
  assert.equal(last().toAgentId,'user:bob');assert.deepEqual([...last().mentions].sort(),[ids.codex1,ids.codex2,ids.claude].sort());await page.waitForFunction(()=>document.getElementById('message-text').value===''&&!document.getElementById('message-fields').disabled);assert.deepEqual(await chips(),[]);
  await page.setViewportSize({width:360,height:760});await text.pressSequentially('@');await page.locator('#mention-panel').waitFor();assert.ok(await page.evaluate(()=>{const r=document.getElementById('mention-panel').getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.top>=0;}));await shot('mention-phone.png');
  assert.deepEqual(errors,[]);console.log('PASS mentions');
 }finally{await browser?.close();await f.close();}
})().catch(error=>{console.error(error);process.exit(1);});
