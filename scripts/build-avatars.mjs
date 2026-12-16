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
// One character per model family, so that people recognise it: the chibi picture for small models, the detailed one for
// the others. The two pictures of a family always show the same person.
const PICTURES={};
// ZipZipPipe's characters: the second of the chibi in the video, and the page of the detailed picture.
for(const [name,second,chibi,page,portrait] of [
 ['claude','17',[97,62,80],'p02',[100,32,58]],['gpt','23',[97,68,84],'p03',[95,40,68]],['deepseek','05',[90,70,98],'p00',[93,48,80]],['gemini','11',[92,70,94],'p04',[93,52,78]],
 ['qwen','53',[99,68,86],'p12',[98,46,70]],['glm','35',[100,58,86],'p06',[102,48,74]],['kimi','41',[93,78,90],'p05',[102,44,70]],['grok','29',[112,95,88],'p07',[112,72,74]],
 ['mistral','','','p09',[103,42,80]],['llama','','','p13',[95,48,74]]]){
 if(second)PICTURES[name+'-chibi']=[Z,'characters/'+name+'/chibi/zipzippipe-BV1tE9XBbErS-'+second+'s.png',...chibi];
 PICTURES[name+'-portrait']=[Z,'characters/'+name+'/adult/zipzippipe-pixiv-148186519-'+page+'.jpg',...portrait];
}
for(const [name,file,crop] of [['doubao-chibi','lite',[99,42,78]],['doubao-portrait','pro',[103,30,50]]])PICTURES[name]=[F,'衍生差分区/doubao/01_差分立绘/doubao_'+file+'_立绘.png',...crop];
// 甶丶's characters: chibi "a" and the large standing picture "a".
for(const [name,chibi,portrait] of [
 ['codex',[97,62,122],[118,62,64]],['gemma',[97,68,124],[100,40,52]],['hermes',[98,70,114],[102,36,50]],['hunyuan',[103,85,128],[100,48,52]],['ling',[85,100,150],[76,44,54]],['longcat',[110,100,140],[106,30,56]],
 ['mai',[100,70,128],[92,32,50]],['mimo',[95,75,132],[100,46,66]],['minimax',[95,62,108],[95,33,46]],['moss',[97,95,160],[110,42,52]],['muse',[118,62,100],[93,50,50]],['nemotron',[105,62,106],[113,64,46]],
 ['ergo',[98,72,120],[98,38,56]],['diandian',[98,72,120],[97,36,56]],['mercury',[98,72,120],[96,38,48]],['minicpm',[98,72,120],[97,37,44]],['nanbeige',[98,72,120],[95,38,56]],['nanobanana',[98,72,120],[95,50,52]],
 ['step',[98,72,120],[94,33,40]],['unisound',[98,72,120],[95,32,52]],['wan',[98,72,120],[100,49,46]]]){
 PICTURES[name+'-chibi']=[F,{find:['角色/'+name+'/','/04_Q版/']},...chibi];PICTURES[name+'-portrait']=[F,{find:['角色/'+name+'/','/01_立绘/'],large:true},...portrait];
}

const sha=bytes=>createHash('sha256').update(bytes).digest('hex'),known=JSON.parse(await readFile(path.join(work,'sources.json'),'utf8').catch(()=>'{}'));
const get=async url=>{const response=await fetch(url,{signal:AbortSignal.timeout(120_000)});if(!response.ok)throw Error('HTTP '+response.status+' '+url);return Buffer.from(await response.arrayBuffer());};
let tree;await mkdir(path.join(work,'src'),{recursive:true});await mkdir(out,{recursive:true});
const sources={};
for(const [name,picture] of Object.entries(PICTURES)){
 let [repository,file]=picture;
 if(file.find){if(known[name])file=known[name].path;else{tree??=JSON.parse(await get('https://api.github.com/repos/'+F+'/git/trees/main?recursive=1')).tree.map(item=>item.path);file=tree.filter(item=>item.startsWith(file.find[0])&&item.includes(file.find[1])&&item.endsWith('.png')&&(!file.find.large||/ a (大|wonder)\.png$/.test(item))).sort()[0];}}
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
