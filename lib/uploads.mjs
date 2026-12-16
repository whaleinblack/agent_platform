// Files and pictures in the conversation. They are a cache, not an archive: up to 10 MB each, deleted after 30 days or
// when the oldest must make room. The bytes lie next to the state file; the state only knows what was sent.
import {randomUUID} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {appendFile,mkdir,open,readdir,rm,stat} from 'node:fs/promises';
import path from 'node:path';
import {pipeline} from 'node:stream/promises';
import {CoordinatorError} from './coordinator.mjs';
export const MAX_FILE=10*1024*1024,CHUNK=96*1024,MAX_FILES=10;
const KEEP_MS=30*24*3600_000,PENDING_MS=3600_000,MAX_PENDING=20,CACHE_BYTES=1024*1024*1024;
const fail=(message,status=400,code='INVALID_UPLOAD')=>{throw new CoordinatorError(message,status,{code});};
// Only these are ever shown in a page; everything else is offered as a download.
const PICTURES={png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',gif:'image/gif',webp:'image/webp'};
const SIGNATURES={'image/png':b=>b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])),'image/jpeg':b=>b[0]===0xff&&b[1]===0xd8&&b[2]===0xff,'image/gif':b=>/^GIF8[79]a/.test(b.subarray(0,6).toString('latin1')),'image/webp':b=>b.subarray(0,4).toString('latin1')==='RIFF'&&b.subarray(8,12).toString('latin1')==='WEBP'};
export function fileName(value){
 if(typeof value!=='string')fail('Give the file a name.');
 const name=value.split(/[\\/]/).at(-1).replace(/[\x00-\x1f\x7f<>:"|?*‪-‮⁦-⁩]/g,'').replace(/[. ]+$/,'').trim();
 if(!name||/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name))fail('Give the file a usual name.');
 if(name.length<=150)return name;const extension=path.extname(name).slice(0,20);return name.slice(0,150-extension.length)+extension;
}
export class Uploads{
 constructor(coordinator,{maxBytes=CACHE_BYTES}={}){Object.assign(this,{c:coordinator,maxBytes});this.pending=new Map();}
 get folder(){return path.join(this.c.directory,'uploads');}
 file(id){return path.join(this.folder,id+'.bin');}
 author(principal){return principal.userId?'user:'+principal.username:principal.owner?'owner':principal.agentId;}
 async begin(input,token){
  const principal=this.c.authorizeProject(input.projectId,token);this.c.requireProjectWrite(input.projectId,token);const name=fileName(input.name);
  if(!Number.isSafeInteger(input.size)||input.size<1)fail('The file is empty.');if(input.size>MAX_FILE)fail('A file may have at most 10 MB.',413,'FILE_TOO_LARGE');
  await this.clean();const by=this.author(principal);if([...this.pending.values()].filter(u=>u.by===by).length>=MAX_PENDING)fail('Too many unfinished uploads. Send or wait first.',429);
  const id=randomUUID();await mkdir(this.folder,{recursive:true,mode:0o700});await (await open(this.file(id),'wx',0o600)).close();
  this.pending.set(id,{id,projectId:input.projectId,by,name,size:input.size,received:0,at:this.c.now(),queue:Promise.resolve()});return {id,chunk:CHUNK};
 }
 own(id,token){const upload=this.pending.get(id);if(!upload)fail('The upload was not found. Start again.',404);if(upload.by!==this.author(this.c.authorizeProject(upload.projectId,token)))fail('The upload was not found. Start again.',404);return upload;}
 // Parts arrive in order; repeating the last one after a lost answer is fine.
 async part(id,offset,bytes,token){
  const upload=this.own(id,token),step=upload.queue.then(async()=>{
   if(!bytes.length||bytes.length>CHUNK)fail('Send parts of at most '+CHUNK+' bytes.',413);
   if(offset+bytes.length<=upload.received)return {received:upload.received};
   if(offset!==upload.received||offset+bytes.length>upload.size)fail('The parts do not fit together. Start again.',409);
   await appendFile(this.file(id),bytes);upload.received+=bytes.length;return {received:upload.received};
  });upload.queue=step.catch(()=>{});return step;
 }
 async drop(id,token){const upload=this.own(id,token);this.pending.delete(id);await upload.queue;await rm(this.file(id),{force:true});return {removed:true};}
 // Called while the message is written: turns finished uploads into attachments of that message.
 async claim(ids,projectId,by){
  if(!Array.isArray(ids)||ids.length>MAX_FILES||new Set(ids).size!==ids.length)fail('Attach at most '+MAX_FILES+' files.');const files=[];
  for(const id of ids){
   const upload=this.pending.get(id);if(!upload||upload.projectId!==projectId||upload.by!==by)fail('An attached file was not found. Attach it again.',404);await upload.queue;if(upload.received!==upload.size)fail('An attached file is still being uploaded.',409);
   const wanted=PICTURES[path.extname(upload.name).slice(1).toLowerCase()];let type='application/octet-stream';
   if(wanted){const handle=await open(this.file(id),'r');try{const head=Buffer.alloc(16);await handle.read(head,0,16,0);if(SIGNATURES[wanted](head))type=wanted;}finally{await handle.close();}}
   files.push({id,name:upload.name,size:upload.size,type});
  }
  return {files,done:()=>{for(const id of ids)this.pending.delete(id);}};
 }
 find(id){for(const message of this.c.state.messages){const file=message.attachments?.find(f=>f.id===id);if(file)return {message,file};}return null;}
 async send(id,token,req,res,download){
  const found=this.find(id);if(!found)fail('File not found.',404);this.c.authorizeProject(found.message.projectId,token,{requireActive:false});
  const {file}=found;let size;try{size=(await stat(this.file(id))).size;}catch{fail('This file has expired.',410,'FILE_EXPIRED');}
  const inline=file.type.startsWith('image/')&&!download;
  res.writeHead(200,{'Content-Type':file.type,'Content-Length':size,'Content-Disposition':(inline?'inline':'attachment')+"; filename*=UTF-8''"+encodeURIComponent(file.name).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16)),'Cache-Control':'private, max-age=86400, immutable','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; sandbox",'Cross-Origin-Resource-Policy':'same-origin'});
  if(req.method==='HEAD')return res.end();await pipeline(createReadStream(this.file(id)),res).catch(()=>res.destroy());
 }
 // Unfinished uploads after an hour, sent files after 30 days, and the oldest ones when the cache is full.
 async clean(){
  const now=this.c.now();if(this.cleanedAt&&now-this.cleanedAt<60_000)return;this.cleanedAt=now;
  for(const [id,upload] of this.pending)if(now-upload.at>PENDING_MS){this.pending.delete(id);await rm(this.file(id),{force:true});}
  const files=[];for(const name of await readdir(this.folder).catch(()=>[])){const info=await stat(path.join(this.folder,name)).catch(()=>null);if(info)files.push({name,size:info.size,at:info.mtimeMs,waiting:this.pending.has(name.slice(0,-4))});}
  let total=files.reduce((sum,f)=>sum+f.size,0);
  for(const f of files.sort((a,b)=>a.at-b.at)){if(f.waiting)continue;const sent=this.find(f.name.slice(0,-4));if(sent&&Date.now()-f.at<KEEP_MS&&total<=this.maxBytes)continue;await rm(path.join(this.folder,f.name),{force:true});total-=f.size;}
 }
}
