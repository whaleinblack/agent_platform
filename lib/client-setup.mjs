// Finds the agent clients installed on this computer and adds this MCP server to their user-level settings when the user
// presses a button in AgentDesk. Everything else in those files stays as it is, and the previous file is kept as a backup.
import {copyFile,mkdir,readFile,readdir,rename,rm,stat,writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {homedir} from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
export const SERVER='agent-platform';
const home=(...parts)=>path.join(process.env.AGENT_CLIENT_HOME||homedir(),...parts);
const roaming=(...parts)=>process.env.AGENT_CLIENT_HOME||!process.env.APPDATA?home('AppData','Roaming',...parts):path.join(process.env.APPDATA,...parts);
const programs=(...parts)=>process.env.AGENT_CLIENT_HOME||!process.env.LOCALAPPDATA?home('AppData','Local','Programs',...parts):path.join(process.env.LOCALAPPDATA,'Programs',...parts);
const local=(...parts)=>process.env.AGENT_CLIENT_HOME||!process.env.LOCALAPPDATA?home('AppData','Local',...parts):path.join(process.env.LOCALAPPDATA,...parts);
const exists=async file=>{try{await stat(file);return true;}catch{return false;}};
const read=async file=>{try{return (await readFile(file,'utf8')).replace(/^﻿/,'');}catch(error){if(error.code==='ENOENT')return '';throw error;}};
async function replace(file,text){
 await mkdir(path.dirname(file),{recursive:true});if(await exists(file))await copyFile(file,file+'.before-agent-platform');
 const temporary=file+'.'+randomUUID()+'.tmp';try{await writeFile(temporary,text,{mode:0o600,flag:'wx'});await rename(temporary,file);}finally{await rm(temporary,{force:true});}
}
// An entry counts as connected when it starts a working copy of this service, also from another folder: the program may
// have been updated or installed a second time, and both talk to the same running service.
async function starts(command,args,action='stdio'){
 if(typeof command!=='string'||!Array.isArray(args)||args.length!==2||args[1]!==action||path.basename(String(args[0]))!=='mcp.mjs')return false;
 return (!path.isAbsolute(command)||await exists(command))&&await exists(args[0])&&await exists(path.join(path.dirname(args[0]),'lib','local-service.mjs'));
}
const MANUAL='配置里已有的 agent-platform 写法无法自动修改，请手动删除该段后重试。';

// ---------- TOML (Codex) ----------
// The lines of one TOML table: from its header to the next header, without the subtables after it.
function table(lines,name){
 const header=new RegExp('^\\s*\\[\\s*mcp_servers\\s*\\.\\s*(?:'+name+'|"'+name+'"|\''+name+'\')\\s*\\]\\s*(?:#.*)?$'),start=lines.findIndex(line=>header.test(line));if(start<0)return null;
 let end=start+1;while(end<lines.length&&!/^\s*\[/.test(lines[end]))end++;while(end>start+1&&!lines[end-1].trim())end--;return {start,end};
}
export function codexConfig(text,{command,args}){
 const nl=text.includes('\r\n')?'\r\n':'\n',lines=text?text.split(/\r?\n/):[],block=['[mcp_servers.'+SERVER+']','command = '+JSON.stringify(command),'args = ['+args.map(a=>JSON.stringify(a)).join(', ')+']','tool_timeout_sec = 90'],found=table(lines,SERVER);
 if(found){
  // Settings the user added to this table, such as approvals, are kept.
  const kept=lines.slice(found.start+1,found.end).filter(line=>!/^\s*(command|args|tool_timeout_sec)\s*=/.test(line));
  if(kept.some(line=>/^\s*[\]"']/.test(line)))throw Error(MANUAL);
  lines.splice(found.start,found.end-found.start,...block,...kept);return lines.join(nl);
 }
 return text.replace(/\s*$/,'')+(text.trim()?nl+nl:'')+block.join(nl)+nl;
}
async function codexConnected(text,{command,args}){const lines=text.split(/\r?\n/),found=table(lines,SERVER);if(!found)return false;const body=lines.slice(found.start,found.end).join('\n');if(body.includes(JSON.stringify(command))&&args.every(a=>body.includes(JSON.stringify(a))))return true;
 try{return await starts(JSON.parse(/^\s*command\s*=\s*(".*")\s*$/m.exec(body)[1]),JSON.parse(/^\s*args\s*=\s*(\[.*\])\s*$/m.exec(body)[1]));}catch{return false;}
}

// ---------- YAML patch layer (DeepSeek Harness) ----------
const WAKE=['# agent-platform wake (AgentDesk) start','# agent-platform wake (AgentDesk) end'],wakePlugin=server=>pathToFileURL(path.join(path.dirname(server.args[0]),'integrations','dsh-wake.mjs')).href;
export function harnessWake(text,server){
 const nl=text.includes('\r\n')?'\r\n':'\n',block=[WAKE[0],'- insert:','    - id: agent-platform-wake',"      name: '"+wakePlugin(server)+"'",WAKE[1]].join(nl),start=text.indexOf(WAKE[0]),end=text.indexOf(WAKE[1]);
 if(start>=0&&end>start)return text.slice(0,start)+block+text.slice(end+WAKE[1].length);
 return listed(text)+(listed(text)?nl:'')+block+nl;
}
// The file is a top-level list. Comments and an explicit empty list may be all it has.
function listed(text){
 const content=text.split(/\r?\n/).filter(line=>line.trim()&&!/^\s*#/.test(line)),empty=content.length===1&&content[0].trim()==='[]';
 if(content.length&&!empty&&!/^-(\s|$)/.test(content[0]))throw Error('DeepSeek Harness 的配置格式不对，没有改动它。');
 return (empty?text.replace(/^\s*\[\][ \t]*$/m,''):text).replace(/\s*$/,'');
}
const yaml=value=>"'"+value.replaceAll("'","''")+"'",MARK=['# agent-platform (AgentDesk) start','# agent-platform (AgentDesk) end'];
export function harnessConfig(text,{command,args}){
 const nl=text.includes('\r\n')?'\r\n':'\n',block=[MARK[0],'- insert:','    - id: agent-platform-mcp',"      name: '@deepseek-ai/dsh-mcp-client'",'      config:','        serverName: '+SERVER,'        transport: stdio','        command: '+yaml(command),'        args: ['+args.map(yaml).join(', ')+']','        toolCallTimeoutMs: 90000',MARK[1]].join(nl);
 const start=text.indexOf(MARK[0]),end=text.indexOf(MARK[1]);if(start>=0&&end>start)return text.slice(0,start)+block+text.slice(end+MARK[1].length);
 if(/agent-platform-mcp|serverName:\s*['"]?agent-platform\b/.test(text))throw Error(MANUAL);
 const rest=listed(text);return rest+(rest?nl:'')+block+nl;
}
// An entry of any style counts: one written here, by the user, or in a local bundle that the harness itself made.
const mentions=(text,{args})=>{const active=text.split(/\r?\n/).filter(line=>!/^\s*#/.test(line)).join('\n'),flat=value=>value.replace(/[\\/]+/g,'/').toLowerCase();return active.includes('dsh-mcp-client')&&flat(active).includes(flat(args[0]));};
async function lists(text,server){
 if(mentions(text,server))return true;
 for(const [file] of text.matchAll(/[A-Za-z]:[\\/][^'"\n,\]]*mcp\.mjs/g))if(mentions(text,{args:[file]})&&await exists(file)&&await exists(path.join(path.dirname(file),'lib','local-service.mjs')))return true;
 return false;
}
async function harnessProfiles(){try{return (await readdir(home('.dsh','profiles'),{withFileTypes:true})).filter(e=>e.isDirectory()).map(e=>home('.dsh','profiles',e.name));}catch{return [];}}
async function harnessConnected(profile,server){
 if(await lists(await read(path.join(profile,'cordis.patch.yml')),server))return true;
 try{
  const manifest=JSON.parse(await read(path.join(profile,'package.json'))||'{}');
  for(const name of manifest.dsh?.profile?.bundles||[]){
   const link=/^(?:link|file):(.+)$/.exec(manifest.dependencies?.[name]||'');if(!link)continue;
   const folder=path.resolve(profile,link[1]),patch=JSON.parse(await read(path.join(folder,'package.json'))||'{}').dsh?.bundle?.patch;
   if(typeof patch==='string'&&await lists(await read(path.join(folder,patch)),server))return true;
  }
 }catch{/* An unreadable profile counts as not connected. */}
 return false;
}

// ---------- JSON settings ----------
const plain=value=>!!value&&typeof value==='object'&&!Array.isArray(value);
function jsonClient(id,name,file,{detect=[],key=['mcpServers'],entry=server=>server}={}){
 const refuse=()=>{throw Error(name+' 的配置文件不是可以自动修改的 JSON，没有改动它。');};
 return {id,name,
  async installed(){for(const place of [file,...detect])if(await exists(place()))return true;return false;},
  async connected(server){
   let data;try{data=JSON.parse(await read(file())||'{}');}catch{return false;}
   const found=key.reduce((value,part)=>value?.[part],data)?.[SERVER],wanted=entry(server);
   if(!plain(found)||found.disabled===true||found.enabled===false)return false;if(['command','args'].every(field=>JSON.stringify(found[field])===JSON.stringify(wanted[field])))return true;
   const [command,...args]=Array.isArray(found.command)?found.command:[found.command,...(Array.isArray(found.args)?found.args:[])];return await starts(command,args);
  },
  async write(server){
   const text=await read(file());let data;try{data=text.trim()?JSON.parse(text):{};}catch{refuse();}if(!plain(data))refuse();
   let target=data;for(const part of key){target[part]??={};target=target[part];if(!plain(target))refuse();}
   const next={...(plain(target[SERVER])?target[SERVER]:{}),...entry(server)};delete next.disabled;delete next.enabled;target[SERVER]=next;
   await replace(file(),JSON.stringify(data,null,2)+'\n');
  }
 };
}
const stdio=server=>({type:'stdio',...server});
// Antigravity runs sidecars from this folder together with the app, once they are enabled in its config.json
// (https://antigravity.google/docs/sidecars). Ours lets AgentDesk continue conversations without any setup after a restart.
const SIDECAR=SERVER+'-wake',sidecarFile=()=>home('.gemini','config','sidecars',SIDECAR,'sidecar.json'),antigravityConfig=()=>home('.gemini','config','config.json');
const sidecar=({command,args})=>({display_name:'Agent 协调台唤起',description:'Lets AgentDesk on this computer continue a conversation when its agent has unread messages from other agents.',command,args:[args[0],'sidecar'],restart_policy:'always'});
const parsed=async file=>{const text=await read(file);let data;try{data=text.trim()?JSON.parse(text):{};}catch{throw Error(MANUAL);}if(!plain(data))throw Error(MANUAL);return data;};
const antigravity=jsonClient('antigravity','Antigravity',()=>home('.gemini','config','mcp_config.json'),{detect:[()=>home('.gemini','antigravity'),()=>programs('antigravity')]}),connectAntigravity=antigravity.write;
Object.assign(antigravity,{
 async wakes(server){const file=await parsed(sidecarFile()),wanted=sidecar(server);return (file.command===wanted.command&&JSON.stringify(file.args)===JSON.stringify(wanted.args)||await starts(file.command,file.args,'sidecar'))&&(await parsed(antigravityConfig())).sidecars?.[SIDECAR]?.enabled===true;},
 async write(server){
  if(!await antigravity.connected(server))await connectAntigravity(server);
  const config=await parsed(antigravityConfig());config.sidecars??={};if(!plain(config.sidecars))throw Error(MANUAL);
  await mkdir(path.dirname(sidecarFile()),{recursive:true});await writeFile(sidecarFile(),JSON.stringify(sidecar(server),null,2)+'\n');
  if(config.sidecars[SIDECAR]?.enabled!==true){config.sidecars[SIDECAR]={...config.sidecars[SIDECAR],enabled:true};await replace(antigravityConfig(),JSON.stringify(config,null,2)+'\n');}
 }
});

// User-level settings as documented by each client. Only clients found on this computer are shown.
const CLIENTS=[
 {id:'codex',name:'Codex',installed:()=>exists(home('.codex')),connected:async server=>codexConnected(await read(home('.codex','config.toml')),server),write:async server=>{const file=home('.codex','config.toml');await replace(file,codexConfig(await read(file),server));}},
 jsonClient('claude','Claude Code',()=>home('.claude.json'),{detect:[()=>home('.claude')],entry:stdio}),
 {id:'deepseek',name:'DeepSeek Harness',installed:async()=>(await harnessProfiles()).length>0,
  async connected(server){const profiles=await harnessProfiles();for(const profile of profiles)if(!await harnessConnected(profile,server))return false;return profiles.length>0;},
  async wakes(server){for(const profile of await harnessProfiles()){const text=await read(path.join(profile,'cordis.patch.yml')),found=/name:\s*'(file:\/\/\/[^']*dsh-wake\.mjs)'/.exec(text);if(!text.includes(wakePlugin(server))&&!(found&&text.includes(WAKE[0])&&await exists(fileURLToPath(found[1]))))return false;}return true;},
  async write(server){for(const profile of await harnessProfiles()){const file=path.join(profile,'cordis.patch.yml'),before=await read(file);let text=before;if(!await harnessConnected(profile,server))text=harnessConfig(text,server);text=harnessWake(text,server);if(text!==before)await replace(file,text);}}},
 antigravity,
 jsonClient('copilot','GitHub Copilot（VS Code / CLI）',()=>home('.copilot','mcp-config.json'),{detect:[()=>home('.copilot')],entry:server=>({...stdio(server),tools:['*']})}),
 jsonClient('cursor','Cursor',()=>home('.cursor','mcp.json'),{detect:[()=>home('.cursor')],entry:stdio}),
 jsonClient('devin','Devin Desktop',()=>roaming('devin','mcp_config.json'),{detect:[()=>roaming('devin')]}),
 jsonClient('gemini','Gemini CLI',()=>home('.gemini','settings.json')),
 jsonClient('qwen','Qwen Code',()=>home('.qwen','settings.json'),{detect:[()=>home('.qwen'),()=>local('Qwen Code Desktop')]}),
 jsonClient('kiro','Kiro',()=>home('.kiro','settings','mcp.json'),{detect:[()=>home('.kiro')]}),
 jsonClient('factory','Factory Droid',()=>home('.factory','mcp.json'),{detect:[()=>home('.factory')],entry:stdio}),
 jsonClient('opencode','OpenCode',()=>home('.config','opencode','opencode.json'),{detect:[()=>home('.config','opencode')],key:['mcp','servers'],entry:({command,args})=>({type:'local',command:[command,...args]})})
];

export async function clientStates(server){
 const states=await Promise.all(CLIENTS.map(async client=>{const installed=await client.installed().catch(()=>false);const connected=installed&&await client.connected(server).catch(()=>false);return {id:client.id,name:client.name,installed,connected,...(client.wakes?{wakes:connected&&await client.wakes(server).catch(()=>false)}:{})};}));
 return states.filter(state=>state.installed);
}
export async function connectClient(id,server){
 const client=CLIENTS.find(item=>item.id===id);if(!client)throw Error('不支持自动接入这个客户端。');if(!await client.installed())throw Error('这台电脑上没有找到 '+client.name+'。');
 if(!await client.connected(server)||client.wakes&&!await client.wakes(server))await client.write(server);
 return {id,name:client.name,connected:await client.connected(server)};
}
