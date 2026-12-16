// Optional browser QA for project status lights. Every request is intercepted; no coordinator state is created.
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {chromium}=require(process.env.PLAYWRIGHT_PATH||'playwright');
(async()=>{
 const pub=path.resolve(__dirname,'../public'),assets=new Map();
 for(const file of ['index.html','styles.css','icons.js','agent-icons.js','agent-models.js','roadmap.js','layout.js','app.js'])assets.set('/'+file,await fs.readFile(path.join(pub,file),'utf8'));
 const shots=await fs.mkdtemp(path.join(os.tmpdir(),'signals-shots-')),origin='http://localhost:49241',token='signals-fixture-token',now=()=>new Date().toISOString();
 const project=(id,name,signal)=>({id,name,root:'C:/fixture/'+id,description:'',leaseMs:45000,idleMs:300000,createdAt:now(),...(signal?{activity:{signal}}:{})});
 const projects=[project('p-green','Working project','green'),project('p-yellow','Needs you','yellow'),project('p-red','Has an alert','red'),project('p-off','Quiet project','off'),project('p-live','Live fallback')];
 const agent=(status,extra={})=>({id:'s-'+status,agentId:status+'.fixture',task:'Fixture task',files:[],claimedFiles:[],status,progress:'',conflicts:[],joinedAt:now(),lastHeartbeatAt:now(),lastActivityAt:now(),leaseExpiresAt:new Date(Date.now()+300000).toISOString(),...extra});
 let liveAgents=[agent('working')];
 const snapshotFor=id=>({project:projects.find(p=>p.id===id),agents:id==='p-live'?liveAgents:[],messages:[],notes:[],events:[],cursor:1});
 const browser=await chromium.launch({...(process.env.PLAYWRIGHT_CHANNEL?{channel:process.env.PLAYWRIGHT_CHANNEL}:{}),headless:true});
 try{
  const context=await browser.newContext({viewport:{width:1280,height:800},colorScheme:'dark',deviceScaleFactor:2}),errors=[];
  await context.route('**/*',async route=>{
   const url=new URL(route.request().url());assert.equal(url.origin,origin,'No external requests');
   const p=url.pathname;let body;
   if(p==='/api/bootstrap')body={token,snapshot:{projects,cursor:1}};
   else if(p==='/api/projects')body={projects};
   else if(p.startsWith('/api/projects/')&&p.split('/').length===4)body=snapshotFor(decodeURIComponent(p.split('/')[3]));
   if(body)return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(body)});
   const file=p==='/'?'/index.html':p;assert.ok(assets.has(file),'Unexpected request '+p);
   return route.fulfill({status:200,contentType:file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'text/html',body:assets.get(file)});
  });
  const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
  const signalOf=id=>page.locator(`[data-project-id="${id}"]`).getAttribute('data-signal');
  const glow=id=>page.locator(`[data-project-id="${id}"] .project-signal`).evaluate(e=>{const s=getComputedStyle(e);return {display:s.display,shadow:s.boxShadow,image:s.backgroundImage,color:s.backgroundColor.match(/[\d.]+/g).slice(0,3).map(Number),width:e.getBoundingClientRect().width};});
  await page.goto(origin+'/');await page.locator('[data-project-id="p-off"]').waitFor();
  // Server summary drives every project's light.
  for(const [id,signal] of [['p-green','green'],['p-yellow','yellow'],['p-red','red'],['p-off','off']])assert.equal(await signalOf(id),signal);
  for(const id of ['p-green','p-yellow','p-red']){const g=await glow(id);assert.equal(g.display,'block');assert.notEqual(g.shadow,'none');assert.equal(g.image,'none','No gradient along the line');assert.ok(g.color.every(v=>v>=228),'Near-white line, only faintly tinted');assert.ok(g.width>=20&&g.width<=40,'Short bar');}
  assert.equal((await glow('p-off')).display,'none','No light without active agents');
  assert.match(await page.locator('[data-project-id="p-yellow"]').getAttribute('title'),/等待用户判断或暂停/);
  // Without a server summary only the selected project's live snapshot lights it (no stale lights elsewhere).
  assert.equal(await signalOf('p-live'),'off');
  await page.locator('[data-project-id="p-live"]').click();await page.waitForFunction(()=>document.querySelector('[data-project-id="p-live"]').dataset.signal==='green');
  liveAgents=[agent('working'),agent('waiting')];await page.locator('#refresh-button').click();await page.waitForFunction(()=>document.querySelector('[data-project-id="p-live"]').dataset.signal==='yellow');
  liveAgents=[agent('working',{attention:'paused'})];await page.locator('#refresh-button').click();await page.waitForFunction(()=>document.querySelector('[data-project-id="p-live"]').dataset.signal==='yellow');
  liveAgents=[agent('working'),agent('failed',{endedAt:now()})];await page.locator('#refresh-button').click();await page.waitForFunction(()=>document.querySelector('[data-project-id="p-live"]').dataset.signal==='red');
  await page.screenshot({path:path.join(shots,'sidebar-dark.png'),clip:{x:0,y:180,width:250,height:350},animations:'disabled'});
  await page.locator('[data-project-id="p-green"]').click();await page.waitForFunction(()=>document.querySelector('[data-project-id="p-live"]').dataset.signal==='off');
  // Translations, light theme and phone width.
  await page.locator('#language-select').selectOption('en');assert.match(await page.locator('[data-project-id="p-green"]').getAttribute('title'),/In development/);await page.locator('#language-select').selectOption('zh');
  await page.locator('#theme-select').selectOption('light');assert.notEqual((await glow('p-green')).shadow,'none');await page.screenshot({path:path.join(shots,'sidebar-light.png'),clip:{x:0,y:180,width:250,height:350},animations:'disabled'});
  await page.setViewportSize({width:390,height:844});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);await page.screenshot({path:path.join(shots,'mobile.png')});
  assert.deepEqual(errors,[]);
  console.log('PASS: server-driven green/yellow/red/off lights, short glowing bar, hidden when idle, selected-project fallback (working, waiting, paused, recent failure), no stale lights, translations, light theme, 390px. Screenshots: '+shots);
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
