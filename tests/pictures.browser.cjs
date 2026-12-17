// A picture of the chat opens over the page: keys and arrows go through all pictures of the project, zoom, an expired one, closing.
const assert=require('node:assert/strict'),path=require('node:path'),{chatFixture,pictures}=require('./chat-fixture.cjs');
const {chromium}=require('playwright');
(async()=>{
 const f=await chatFixture(),{c,origin,cookie}=f;let browser;
 try{
  await pictures(f);
  browser=await chromium.launch({channel:process.env.PLAYWRIGHT_CHANNEL||'msedge',headless:true});const context=await browser.newContext({viewport:{width:1280,height:900},locale:'zh-CN'});await context.addCookies([{name:'chufa_session',value:cookie,url:origin}]);
  const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));await page.goto(origin+'/agents/');await page.waitForSelector('#agent-rows tr');await page.click('#tab-messages');
  const shot=async name=>{if(process.env.SHOTS)await page.screenshot({path:path.join(process.env.SHOTS,name)});},until=async(check,what)=>{for(const end=Date.now()+10000;Date.now()<end;){if(await check())return;await new Promise(r=>setTimeout(r,50));}throw Error('Timed out: '+what);};
  const place=async()=>await page.locator('#picture-name').innerText()+' '+await page.locator('#picture-count').innerText(),open=()=>page.locator('#picture-dialog').evaluate(d=>d.open),loaded=width=>until(()=>page.locator('#picture').evaluate((i,w)=>i.complete&&i.naturalWidth===w,width),'picture '+width),box=()=>page.locator('#picture').boundingBox();
  await page.click('[data-picture="pic-wide"]');assert.equal(await place(),'宽图.png 2 / 5');await loaded(2400);const fitted=await box();assert.ok(fitted.width<=1280&&fitted.width>1200,'fits the page');assert.equal(context.pages().length,1,'no new tab');await shot('picture-wide.png');
  // The wheel zooms at the pointer, dragging moves without a gap, a double click goes back and to actual size.
  await page.mouse.move(400,450);for(let i=0;i<3;i++)await page.mouse.wheel(0,-100);await until(async()=>(await box()).width>fitted.width*1.7,'zoom');await page.mouse.down();await page.mouse.move(1200,450,{steps:4});await page.mouse.up();let now=await box();assert.ok(Math.abs(now.x)<1,'the left edge stops at the side: '+now.x);assert.ok(await open(),'dragging does not close it');
  await page.mouse.dblclick(600,450);await until(async()=>Math.abs((await box()).width-fitted.width)<1,'fitting again');await page.mouse.dblclick(600,450);await until(async()=>(await box()).width>=2400,'actual size');
  // Keys pass the document; a photograph stands upright by itself; an expired picture says so and the next one shows again.
  await page.keyboard.press('ArrowRight');assert.equal(await place(),'竖拍.jpg 3 / 5');await loaded(128);assert.ok((await box()).width<=128,'zoom starts anew');
  await page.click('#picture-next');assert.equal(await place(),'过期.png 4 / 5');await until(async()=>await page.locator('#picture-status').innerText()==='文件已过期','expired');assert.equal(await page.locator('#picture').isVisible(),false);await shot('picture-expired.png');
  await page.keyboard.press('ArrowRight');assert.equal(await place(),'最新.jpg 5 / 5');await loaded(128);assert.ok(await page.locator('#picture').isVisible());assert.equal(await page.locator('#picture-status').innerText(),'');assert.equal(await page.locator('#picture-next').isVisible(),false);await page.keyboard.press('ArrowRight');assert.equal(await place(),'最新.jpg 5 / 5');
  // The first one lies before the messages the chat has loaded. New messages change the count, not the picture.
  for(let i=0;i<4;i++)await page.keyboard.press('ArrowLeft');assert.equal(await place(),'最早.jpg 1 / 5');assert.equal(await page.locator('[data-picture="pic-first"]').count(),0);assert.equal(await page.locator('#picture-previous').isVisible(),false);
  await c.mutate(state=>{state.messages.push({...state.messages.find(m=>m.id==='p-last'),id:'p-new',createdAt:new Date().toISOString(),attachments:[{id:'pic-new',name:'<b>新.jpg',size:9000,type:'image/jpeg'}]});});await until(async()=>await place()==='最早.jpg 1 / 6','new picture counted');
  const [saved]=await Promise.all([page.waitForEvent('download'),page.click('#picture-save')]);assert.equal(saved.suggestedFilename(),'最早.jpg');
  await page.keyboard.press('Escape');assert.equal(await open(),false);await page.click('[data-picture="pic-last"]');await loaded(128);await page.mouse.click(200,500);assert.equal(await open(),false,'a click beside it closes it');await page.click('[data-picture="pic-last"]');await page.click('[data-action="close-picture"]');assert.equal(await open(),false);
  const [tab]=await Promise.all([context.waitForEvent('page'),page.click('[data-picture="pic-last"]',{modifiers:['Control']})]);await tab.close();assert.equal(await open(),false,'Ctrl still opens a tab');
  await page.setViewportSize({width:360,height:760});await page.click('[data-picture="pic-last"]');await loaded(128);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no horizontal overflow on a phone');await shot('picture-phone.png');
  assert.deepEqual(errors,[]);console.log('PASS pictures');
 }finally{await browser?.close();await f.close();}
})().catch(error=>{console.error(error);process.exit(1);});
