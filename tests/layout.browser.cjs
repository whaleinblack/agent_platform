// Sizes changed by dragging: side columns, the space above the tabs, the message field and the chat text. They survive a
// reload, stay inside the window, and a double click restores them.
const assert=require('node:assert/strict'),path=require('node:path'),{chatFixture}=require('./chat-fixture.cjs');
const {chromium}=require('playwright');
(async()=>{
 const f=await chatFixture(),{c,ids,origin,cookie}=f;let browser;
 try{
  await c.mutate(state=>{for(const [id,from] of [['wide1',ids.google],['wide2','user:ann']])state.messages.push({id,projectId:'p1',fromAgentId:from,toAgentId:'*',text:'很长的一段话，'.repeat(60),kind:'message',createdAt:new Date().toISOString(),deliveredTo:[],reactions:[]});});
  browser=await chromium.launch({channel:process.env.PLAYWRIGHT_CHANNEL||'msedge',headless:true});const context=await browser.newContext({viewport:{width:1400,height:900},locale:'zh-CN'});await context.addCookies([{name:'chufa_session',value:cookie,url:origin}]);
  const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error'&&!m.location().url.endsWith('/favicon.ico'))errors.push(m.text()+' '+m.location().url);});await page.goto(origin+'/agents/');await page.waitForSelector('#agent-rows tr');
  const shot=async name=>{if(process.env.SHOTS)await page.screenshot({path:path.join(process.env.SHOTS,name)});};
  const size=selector=>page.locator(selector).evaluate(n=>{const r=n.getBoundingClientRect();return {width:r.width,height:r.height,top:r.top,bottom:r.bottom};});
  const drag=async(selector,dx,dy)=>{const r=await page.locator(selector).boundingBox(),x=r.x+r.width/2,y=r.y+r.height/2;await page.mouse.move(x,y);await page.mouse.down();for(let i=1;i<=8;i++)await page.mouse.move(x+dx*i/8,y+dy*i/8);await page.mouse.up();};
  const near=(a,b,what)=>assert.ok(Math.abs(a-b)<=2,`${what}: ${a}, expected ${b}`);
  await shot('layout-default.png');
  // Columns.
  await drag('[data-resize=sidebar]',80,0);near((await size('.sidebar')).width,328,'project list');
  await drag('[data-resize=pane]',-40,0);near((await size('.message-pane')).width,340,'side pane');
  await drag('[data-resize=sidebar]',900,0);const room=async()=>assert.ok(await page.evaluate(()=>document.querySelector('.tabs').lastElementChild.getBoundingClientRect().right<=document.querySelector('.primary-pane').getBoundingClientRect().right+1),'all tabs stay visible');await room();await drag('[data-resize=pane]',-900,0);await room();await shot('layout-columns.png');const widest=(await size('.sidebar')).width;await drag('[data-resize=sidebar]',328-widest,0);near((await size('.sidebar')).width,328,'project list again');
  // Pulling the chat up takes the space of the overview and the header; it always ends at the window's edge.
  await page.click('#tab-messages');await page.locator('[data-message-id=wide2]').first().waitFor();
  const before=await size('.chat');near(before.bottom,876,'chat bottom');await shot('layout-chat.png');
  await drag('.section-toolbar + [data-resize=lift]',0,-100);const taller=await size('.chat');near(taller.bottom,876,'chat bottom after dragging');near(taller.height,before.height+100,'taller chat');
  assert.ok(await page.locator('#message-list').evaluate(n=>n.scrollHeight-n.scrollTop-n.clientHeight<3),'the newest message stays in view');await shot('layout-taller.png');
  await drag('.stats-strip + [data-resize=lift]',0,-600);const tallest=await size('.chat');assert.ok(tallest.height>before.height+140,`fills the window (${tallest.height})`);near(tallest.bottom,876,'chat bottom at the limit');await shot('layout-tallest.png');
  assert.equal(await page.locator('#tab-messages').isVisible(),true);assert.equal(await page.evaluate(()=>getComputedStyle(document.querySelector('.workspace-header')).visibility),'hidden');
  assert.ok(await page.evaluate(()=>document.documentElement.scrollHeight<=innerHeight+50),'the page hardly scrolls');
  // Both sides may use the whole width.
  for(const id of ['wide1','wide2']){const bubble=await page.locator('.chat-message',{has:page.locator(`[data-message-id="${id}"]`)}).locator('.chat-bubble').boundingBox(),log=await size('.chat-log');assert.ok(bubble.width>log.width-110,`${id}: ${bubble.width} of ${log.width}`);}
  // Text size with the buttons and Ctrl + wheel.
  const font=()=>page.locator('.message-body').last().evaluate(n=>getComputedStyle(n).fontSize);assert.equal(await font(),'13px');await page.click('[data-font="1"]');await page.click('[data-font="1"]');assert.equal(await font(),'15px');
  await page.locator('#message-list').hover();await page.keyboard.down('Control');await page.mouse.wheel(0,-100);await page.keyboard.up('Control');await page.waitForFunction(()=>document.getElementById('chat-font').textContent==='16');assert.equal(await page.locator('#message-text').evaluate(n=>getComputedStyle(n).fontSize),'16px');
  // The message field, then everything again after a reload.
  const field=(await size('#message-text')).height;await drag('[data-resize=compose]',0,-90);near((await size('#message-text')).height,field+90,'message field');near((await size('.chat')).bottom,876,'chat bottom with a taller field');await shot('layout-all.png');
  await page.reload();await page.waitForSelector('#panel-messages:not([hidden]) .chat-message');near((await size('.sidebar')).width,328,'stored project list');await page.click('#tab-messages');await page.locator('[data-message-id=wide2]').first().waitFor();near((await size('.chat')).height,tallest.height,'stored chat');near((await size('#message-text')).height,field+90,'stored field');assert.equal(await font(),'16px');
  // Arrow keys work too; double click and the number restore.
  await page.locator('[data-resize=sidebar]').focus();await page.keyboard.press('ArrowLeft');near((await size('.sidebar')).width,312,'arrow key');
  await page.locator('[data-resize=sidebar]').dblclick();near((await size('.sidebar')).width,248,'restored project list');await page.locator('.section-toolbar + [data-resize=lift]').dblclick();near((await size('.chat')).height,before.height,'restored chat');await page.click('#chat-font');assert.equal(await font(),'13px');
  await page.locator('[data-resize=compose]').dblclick();near((await size('#message-text')).height,field,'restored field');
  // With the header shortened its account menu still opens in full; a phone keeps its own layout.
  await drag('.section-toolbar + [data-resize=lift]',0,-95);await page.click('#account-button');await shot('layout-menu.png');const menu=await page.locator('#account-logout').boundingBox();assert.ok(await page.evaluate(({x,y})=>document.elementFromPoint(x,y)?.closest('#account-logout'),{x:menu.x+20,y:menu.y+8}),'the menu is on top');await page.keyboard.press('Escape');
  await page.setViewportSize({width:360,height:760});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no horizontal overflow on a phone');assert.equal(await page.locator('[data-resize]:visible').count(),0);
  // In the conversation a phone shows the project row, the tabs, the messages and the field, all on one screen.
  assert.ok(await page.locator('.project-button[aria-current="page"]').isVisible());const box=await page.locator('#message-text').boundingBox(),log=await page.locator('#message-list').boundingBox();
  assert.ok(box.y+box.height<=760&&log.height>=380,'the field is on screen below a tall conversation: '+JSON.stringify({box,log}));await shot('layout-phone.png');
  await page.click('#tab-agents');assert.ok(await page.locator('#project-title').isVisible(),'other tabs keep the project header');
  assert.deepEqual(errors,[]);console.log('layout ok');
 }finally{await browser?.close();await f.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
