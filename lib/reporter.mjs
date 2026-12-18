// Sends this computer's own problems (local service log lines, AgentDesk exceptions) to one agent chosen by the user,
// as a normal project message. A direct message wakes that agent, so it can look into the problem at once.
// Off until the user picks a recipient. Each problem is sent once a day, and everything personal is removed first.
import {readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {homedir,hostname} from 'node:os';
import path from 'node:path';

const DAY_MS=24*3600_000,GATHER_MS=5_000,POLL_MS=10_000,PER_DAY=20,MAX_TEXT=6_000;
// Conditions that the user resolves in an app, limits working as intended, and connection loss that retries by itself.
const EXPECTED=/ postponed: |^register: Not registered yet|^Wake limit|^Pairing ended|fetch failed|network|timed? ?out|ECONN|ENOTFOUND|EAI_AGAIN|unreachable|\bHTTP 5\d\d\b|\(HTTP 4(?!01)\d\d\)/i;

// A tool that refuses a call tells the agent why; only a fault inside the tool is a problem of this program.
const REFUSED=/^[a-z_]+: (?!.*(Cannot (read|set) propert|is not (a function|defined|iterable|a constructor)|undefined|Unexpected token|EPERM|EACCES|ENOSPC|EBUSY))/;
export function redact(text){
 const home=homedir();let value=String(text);
 for(const form of [home,home.replaceAll('\\','/'),home.replaceAll('\\','\\\\')])value=value.replaceAll(form,'~');
 return value.replace(/(Bearer\s+|device_|token["'=:\s]+|csrf["'=:\s]+|password["'=:\s]+|secret["'=:\s]+|cookie["'=:\s]+)[^\s"',;]+/gi,'$1[redacted]')
  .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g,'[email]').replace(/\b[A-Za-z0-9_-]{40,}\b/g,'[redacted]').replace(/(\\\\|[A-Z]:\\Users\\)[^\\\s]+/gi,'$1[user]');
}
// Numbers and IDs differ between two occurrences of the same problem.
const signature=text=>createHash('sha256').update(text.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi,'#').replace(/\d+/g,'#').slice(0,300)).digest('hex').slice(0,24);

export class Reporter{
 constructor({hub,directory,target=null,log=()=>{},now=Date.now,gatherMs=GATHER_MS,pollMs=POLL_MS}){
  Object.assign(this,{hub,target,log,now,gatherMs});this.folder=path.join(directory,'reports');this.sentFile=path.join(directory,'reported.json');this.agentId='agentdesk-'+hostname().toLowerCase().replace(/[^\w-]/g,'-').slice(0,40);
  // Which problems were reported when, as hashes; kept in a file, or every restart would report them again.
  this.sent=new Map();this.known=readFile(this.sentFile,'utf8').then(text=>{for(const [key,at] of Object.entries(JSON.parse(text)))if(typeof at==='number'&&at<=this.now()&&!this.sent.has(key))this.sent.set(key,at);}).catch(()=>{/* None yet. */});
  this.waiting=[];this.timer=null;this.poll=setInterval(()=>void this.collect(),pollMs);this.poll.unref();
 }
 // One line of the service's log. Lines about the recipient itself are left out, or a failed wake would report itself.
 observe(line){if(this.target&&!EXPECTED.test(line)&&!REFUSED.test(line)&&!line.includes(this.target.agentId)&&!line.includes(this.agentId))this.add('本地服务',line);}
 add(source,text){const target=this.target;if(target&&text)void this.known.then(()=>{if(this.target)this.take(source,text);});}
 take(source,text){
  const safe=redact(text).slice(0,MAX_TEXT),key=signature(source+'\n'+safe);
  for(const [old,at] of this.sent)if(this.now()-at>DAY_MS)this.sent.delete(old);
  if(this.sent.has(key)||this.sent.size>=PER_DAY)return;this.sent.set(key,this.now());this.waiting.push({source,text:safe});
  this.saving=(this.saving||Promise.resolve()).then(()=>writeFile(this.sentFile,JSON.stringify(Object.fromEntries(this.sent)),{mode:0o600})).catch(error=>this.log('Reports: '+error.message));
  this.timer??=setTimeout(()=>{this.timer=null;void this.flush();},this.gatherMs);this.timer.unref?.();
 }
 // AgentDesk leaves its exceptions as files, so a report survives the crash that caused it.
 async collect(){
  if(this.collecting)return;this.collecting=true;
  try{for(const name of (await readdir(this.folder).catch(()=>[])).filter(name=>/^[\w-]+\.json$/.test(name)).slice(0,20)){
   const file=path.join(this.folder,name);try{const report=JSON.parse(await readFile(file,'utf8'));this.add('AgentDesk '+String(report.version||'').slice(0,20),String(report.text||''));}catch{/* Unreadable reports are dropped. */}await rm(file,{force:true});
  }}catch{/* The folder is read again later. */}finally{this.collecting=false;}
 }
 async flush(){
  const items=this.waiting.splice(0),target=this.target;if(!items.length||!target)return;
  const text='[自动报错，不是用户指令] 这台电脑上的 Agent 协调台出现 '+items.length+' 个问题：\n\n'+items.map(item=>'【'+item.source+'】\n'+item.text).join('\n\n')+'\n\n请排查。同一问题 24 小时内只报一次。重启本地服务、发布或推送前仍按项目规则取得用户同意。';
  try{
   const {entry}=await this.hub.register({project:target.projectId,agentId:this.agentId,task:'自动上报这台电脑的报错',files:[]},{client:'reporter'});
   await this.hub.deliver(entry,'message',{toAgentId:target.agentId,text:text.slice(0,7900),kind:'schedule'});await this.hub.finish(entry,'completed','已上报 '+items.length+' 个问题。');
  }catch(error){this.log('Report not sent: '+error.message);}
 }
 close(){clearInterval(this.poll);clearTimeout(this.timer);}
}
export function validTarget(value){return value&&typeof value.projectId==='string'&&/^[\w-]{1,64}$/.test(value.projectId)&&typeof value.agentId==='string'&&/^[\w.:-]{1,120}$/.test(value.agentId)?{projectId:value.projectId,agentId:value.agentId}:null;}
