#!/usr/bin/env node
// Crops the character avatars in public/avatars/ from openly shared community art, and writes their sources next to them.
//   node scripts/build-avatars.mjs WORK_FOLDER     (needs playwright with Edge; downloads missing originals into the folder)
// The crops are adaptations under CC BY-NC-SA 4.0: credit the authors, no commercial use, share alike. See public/avatars/NOTICE.md.
import {mkdir,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {createRequire} from 'node:module';

const root=path.join(import.meta.dirname,'..'),work=path.resolve(process.argv[2]||path.join(root,'desktop/obj/avatars')),out=path.join(root,'public/avatars');
const F='fuzhu-ai-chan/ai-chan-designs',Z='shuaizenge/ai-girls',SIZE=128;
// name: [repository, path, centre x, centre y, side]; the crop is in units of a picture 196 wide.
const variant=(folder,file)=>[F,'衍生差分区/'+folder+'/01_差分立绘/'+file+'_立绘.png'],adult=(name,file)=>[Z,'characters/'+name+'/adult/zipzippipe-pixiv-'+file+'.jpg'],small=(name,second)=>[Z,'characters/'+name+'/chibi/zipzippipe-BV1tE9XBbErS-'+second+'s.png'],own=(name,part,file)=>[F,'角色/'+name+'/'+part+'/'+file+'.png'];
const WHOLE=[98,98,190];
const PICTURES={
 'claude-haiku':[...variant('claude','claude_haiku'),92,37,72],'claude-sonnet':[...variant('claude','claude_sonnet'),93,32,58],'claude-opus':[...variant('claude','claude_opus'),99,28,52],'claude-fable':[...variant('claude','claude_fable'),99,31,56],'claude-mythos':[...variant('claude','claude_mythos'),99,28,52],'claude-original':[...adult('claude','148186519-p02'),100,32,58],'claude-chibi':[...small('claude','17'),97,62,80],
 'gpt-luna':[...variant('chatgpt','gpt_luna'),105,48,82],'gpt-terra':[...variant('chatgpt','gpt_terra'),86,45,68],'gpt-sol':[...variant('chatgpt','gpt_sol'),96,55,60],'gpt-astra':[...variant('chatgpt','gpt_astra'),99,53,58],'gpt-original':[...adult('gpt','148186519-p03'),95,40,68],'gpt-chibi':[...small('gpt','23'),97,68,84],
 'codex-portrait':[...own('codex','05_头像','codex 头像 a'),...WHOLE],'codex-chibi':[...own('codex','04_Q版','codex Q版 a'),97,62,122],
 'gemini-gluon':[...variant('gemini','gemini_gluon'),83,48,92],'gemini-helix':[...variant('gemini','gemini_helix'),99,48,76],'gemini-hydrogen':[...variant('gemini','gemini_hydrogen'),108,40,64],'gemini-neon':[...variant('gemini','gemini_neon'),97,40,64],'gemini-argon':[...variant('gemini','gemini_argon'),97,45,66],'gemini-carbon':[...variant('gemini','gemini_carbon'),90,36,62],'gemini-krypton':[...variant('gemini','gemini_krypton'),97,36,58],'gemini-xenon':[...variant('gemini','gemini_xenon'),94,46,52],'gemini-original':[...adult('gemini','148186519-p04'),93,52,78],'gemini-chibi':[...small('gemini','11'),92,70,94],
 'gemma-portrait':[...own('gemma','05_头像','gemma 头像 a'),...WHOLE],'gemma-chibi':[...own('gemma','04_Q版','gemma Q版 a'),97,68,124],
 'deepseek-flash':[...variant('deepseek','deepseek_flash'),103,32,62],'deepseek-original':[...adult('deepseek','148186519-p00'),93,48,80],'deepseek-chibi':[...small('deepseek','05'),90,70,98],
 'qwen-27b':[...variant('qwen','qwen_27b'),101,45,80],'qwen-flash':[...variant('qwen','qwen_flash'),97,36,62],'qwen-plus':[...variant('qwen','qwen_plus'),93,34,60],'qwen-max':[...variant('qwen','qwen_max'),100,34,58],'qwen-original':[...adult('qwen','148186519-p12'),98,46,70],'qwen-chibi':[...small('qwen','53'),99,68,86],
 'glm-flash':[...variant('glm','glm_flash'),107,53,74],'glm-base':[...variant('glm','glm_旗舰'),97,32,62],'glm-54':[...variant('glm','glm_5_4'),103,33,64],'glm-55':[...variant('glm','glm_5_5'),103,36,58],'glm-chibi':[...small('glm','35'),100,58,86],
 'kimi-pro':[...variant('kimi','kimi_k3_1_pro'),88,28,54],'kimi-original':[...adult('kimi','148186519-p05'),102,44,70],'kimi-chibi':[...small('kimi','41'),93,78,90],
 'doubao-lite':[...variant('doubao','doubao_lite'),99,42,78],'doubao-turbo':[...variant('doubao','doubao_turbo'),77,33,60],'doubao-pro':[...variant('doubao','doubao_pro'),103,30,50],'doubao-evolving':[...variant('doubao','doubao_evolving'),102,31,52],
 'grok-original':[...adult('grok','148186519-p07'),112,72,74],'grok-chibi':[...small('grok','29'),112,95,88],'mistral-original':[...adult('mistral','148186519-p09'),103,42,80],'llama-original':[...adult('llama','148186519-p13'),95,48,74]
};
for(const [name,file] of [['hermes','hermes'],['hunyuan','hunyuan'],['ling','ling'],['longcat','longcat'],['mai','mai'],['mimo','mimo'],['minimax','minimax'],['moss','moss'],['muse','muse'],['nemotron','nemotron']]){
 const chibi={hermes:[98,70,114],hunyuan:[103,85,128],ling:[85,100,150],longcat:[110,100,140],mai:[100,70,128],mimo:[95,75,132],minimax:[95,62,108],moss:[97,95,160],muse:[118,62,100],nemotron:[105,62,106]}[name],portrait={hermes:[98,98,166],hunyuan:[99,106,174],longcat:[98,98,184]}[name]||WHOLE;
 PICTURES[name+'-portrait']=[F,{find:['角色/'+file+'/','/05_头像/']},...portrait];PICTURES[name+'-chibi']=[F,{find:['角色/'+file+'/','/04_Q版/']},...chibi];
}

const sha=bytes=>createHash('sha256').update(bytes).digest('hex'),known=JSON.parse(await readFile(path.join(work,'sources.json'),'utf8').catch(()=>'{}'));
const get=async url=>{const response=await fetch(url,{signal:AbortSignal.timeout(120_000)});if(!response.ok)throw Error('HTTP '+response.status+' '+url);return Buffer.from(await response.arrayBuffer());};
let tree;await mkdir(path.join(work,'src'),{recursive:true});await mkdir(out,{recursive:true});
const sources={};
for(const [name,picture] of Object.entries(PICTURES)){
 let [repository,file]=picture;
 if(file.find){if(known[name])file=known[name].path;else{tree??=JSON.parse(await get('https://api.github.com/repos/'+F+'/git/trees/main?recursive=1')).tree.map(item=>item.path);file=tree.filter(item=>item.startsWith(file.find[0])&&item.includes(file.find[1])&&item.endsWith('.png')).sort()[0];}}
 const local=path.join(work,'src',name+path.extname(file));let bytes=await readFile(local).catch(()=>null);if(!bytes){bytes=await get('https://raw.githubusercontent.com/'+repository+'/main/'+file.split('/').map(encodeURIComponent).join('/'));await writeFile(local,bytes);}
 sources[name]={repository,path:file,sha256:sha(bytes),local};
}
const {chromium}=createRequire(import.meta.url)('playwright'),browser=await chromium.launch({channel:process.env.PLAYWRIGHT_CHANNEL||'msedge'}),page=await browser.newPage();
for(const name of await readdir(out))if(name.endsWith('.jpg'))await rm(path.join(out,name));
let total=0;
for(const [name,picture] of Object.entries(PICTURES)){
 const [x,y,side]=picture.slice(2),{local}=sources[name],data='data:image/'+(local.endsWith('.png')?'png':'jpeg')+';base64,'+(await readFile(local)).toString('base64');
 const result=await page.evaluate(async({data,x,y,side,size})=>{
  const image=new Image();image.src=data;await image.decode();const unit=image.naturalWidth/196,bitmap=await createImageBitmap(image,Math.round((x-side/2)*unit),Math.round((y-side/2)*unit),Math.round(side*unit),Math.round(side*unit),{resizeWidth:size,resizeHeight:size,resizeQuality:'high'});
  const canvas=Object.assign(document.createElement('canvas'),{width:size,height:size}),context=canvas.getContext('2d');context.fillStyle='#fff';context.fillRect(0,0,size,size);context.drawImage(bitmap,0,0);return canvas.toDataURL('image/jpeg',.87).split(',')[1];
 },{data,x,y,side,size:SIZE});
 const bytes=Buffer.from(result,'base64');total+=bytes.length;await writeFile(path.join(out,name+'.jpg'),bytes);delete sources[name].local;
}
// One sheet of all results for a look by eye.
const names=Object.keys(PICTURES).sort();await page.setViewportSize({width:1200,height:Math.ceil(names.length/10)*130});
await page.setContent('<body style="margin:0;background:#15181e;color:#ddd;font:11px sans-serif;display:grid;grid-template-columns:repeat(10,120px)">'+(await Promise.all(names.map(async name=>'<div style="height:130px;text-align:center"><img style="width:100px;border-radius:50%" src="data:image/jpeg;base64,'+(await readFile(path.join(out,name+'.jpg'))).toString('base64')+'"><br>'+name+'</div>'))).join('')+'</body>');
await page.screenshot({path:path.join(work,'result.png')});await browser.close();
await writeFile(path.join(out,'sources.json'),JSON.stringify(sources,null,1)+'\n');console.log(names.length+' avatars, '+Math.round(total/1024)+' KB');
