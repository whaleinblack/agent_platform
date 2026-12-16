#!/usr/bin/env node
// Builds the avatars and the emoji set shared by the web page and AgentDesk:
//   public/agent-icons.js      client names, glyphs, five colour variants each, and the emoji list
//   desktop/Assets/emoji.png   colour emoji for WPF, which can only draw them in one colour itself
// Development only. Sources: @lobehub/icons-static-svg (MIT) and @iconify-json/fluent-emoji-flat (MIT, Microsoft).
// Usage: node scripts/build-agent-icons.mjs FOLDER_WITH_NODE_MODULES
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
const root=path.resolve(import.meta.dirname,'..'),modules=path.join(path.resolve(process.argv[2]),'node_modules');
const svg=name=>fs.readFileSync(path.join(modules,'@lobehub/icons-static-svg/icons',name+'.svg'),'utf8');
const glyph=name=>{const paths=[...svg(name).matchAll(/<path\b[^>]*?\sd="([^"]+)"/g)].map(m=>m[1]);if(!paths.length)throw Error('No path in '+name);return paths.join(' ');};
// The first colour is close to the client's own; the others are clearly different from it and from each other.
const clients={
 codex:['Codex','codex',['#24292f','#0f766e','#4f46e5','#b45309','#be185d']],
 claude:['Claude','claude',['#c96442','#7c3aed','#0e7490','#4d7c0f','#be123c']],
 antigravity:['Antigravity','antigravity',['#3574e2','#c2410c','#047857','#9333ea','#be185d']],
 deepseek:['DeepSeek','deepseek',['#4d6bfe','#0f766e','#b45309','#86198f','#9f1239']],
 copilot:['Copilot','githubcopilot',['#334155','#1d4ed8','#15803d','#a21caf','#c2410c']],
 cursor:['Cursor','cursor',['#3f3f46','#0369a1','#15803d','#a16207','#a21caf']],
 devin:['Devin','devin',['#0e7490','#4338ca','#15803d','#b45309','#be123c']],
 gemini:['Gemini','gemini',['#5b6ee1','#0f766e','#c2410c','#a21caf','#4d7c0f']],
 qwen:['Qwen','qwen',['#6d4aff','#0e7490','#c2410c','#15803d','#be185d']],
 kiro:['Kiro','kiro',['#7c3aed','#0369a1','#b45309','#047857','#be123c']],
 opencode:['OpenCode','opencode',['#44403c','#1d4ed8','#047857','#b45309','#a21caf']]
};
// Marks of model vendors, for models without a character of their own (public/agent-models.js). Not clients.
const vendors={
 cohere:['Cohere','cohere','#39594d'],ernie:['ERNIE','wenxin','#1f5fd6'],yi:['Yi','yi','#1b5e3f'],baichuan:['Baichuan','baichuan','#c2410c'],internlm:['InternLM','internlm','#1b3882'],perplexity:['Perplexity','perplexity','#20717d'],
 jamba:['AI21','ai21','#be185d'],reka:['Reka','reka','#4c1d95'],granite:['Granite','ibm','#0f62fe'],falcon:['Falcon','tii','#6d28d9'],solar:['Upstage','upstage','#5b4bd6'],exaone:['EXAONE','lg','#a50034'],skywork:['Skywork','skywork','#1d4ed8'],
 sensenova:['SenseNova','sensenova','#4a3fd0'],spark:['Spark','spark','#0b5ed7'],pangu:['Pangu','huawei','#c7000b'],windsurf:['SWE','windsurf','#0b6e5f'],kwai:['KAT','kwaipilot','#111827'],rwkv:['RWKV','rwkv','#1e40af'],olmo:['Ai2','ai2','#b4236a'],
 dbrx:['DBRX','dbrx','#b42318'],liquid:['Liquid','liquid','#18181b'],sakana:['Sakana','sakana','#b91c1c'],poolside:['Poolside','poolside','#3f3f46'],arcee:['Arcee','arcee','#0e7490'],inflection:['Inflection','inflection','#065f46'],stability:['Stability','stability','#7e22ce'],
 reflection:['Reflection','reflection','#27272a'],vercel:['v0','v0','#171717'],morph:['Morph','morph','#166534'],huggingface:['Hugging Face','huggingface','#92400e'],yandex:['Yandex','yandex','#b91c1c'],apple:['Apple','apple','#3f3f46'],trae:['Trae','trae','#15803d'],codebuddy:['CodeBuddy','codebuddy','#5b3fd6'],jetbrains:['Mellum','junie','#7c2d92'],
 openrouter:['OpenRouter','openrouter','#4f46e5']
};
const generic={factory:['Droid',['#c2410c','#0369a1','#15803d','#7c3aed','#be185d']],other:['Agent',['#52637a','#0f766e','#6d4aad','#a1560f','#a83256']]};
const robot='M11 2h2v3h4a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3h4V2Z M9 9.5a1.5 1.5 0 1 0 0 3a1.5 1.5 0 1 0 0-3Z M15 9.5a1.5 1.5 0 1 0 0 3a1.5 1.5 0 1 0 0-3Z M9 14.8h6v1.4H9Z M1 10h2v4H1Z M21 10h2v4h-2Z M8 20.5h8V22H8Z';
const kinds={};
const spare=['#0f766e','#6d4aad','#a1560f','#a83256','#52637a','#1d4ed8','#3f6212','#111827'],apart=(a,b)=>Math.hypot(...[1,3,5].map(i=>parseInt(a.slice(i,i+2),16)-parseInt(b.slice(i,i+2),16)))>=60;
for(const [id,[name,icon,colors]] of Object.entries(clients))kinds[id]={name,path:glyph(icon),colors};
for(const [id,[name,icon,color]] of Object.entries(vendors))kinds[id]={name,path:glyph(icon),colors:spare.reduce((all,c)=>all.length<5&&all.every(x=>apart(x,c))?[...all,c]:all,[color]),vendor:true};
for(const [id,[name,colors]] of Object.entries(generic))kinds[id]={name,path:robot,colors};
// Contrast of the white glyph, and difference between a client's own variants.
const rgb=hex=>[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)),lum=hex=>{const [r,g,b]=rgb(hex).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;});return .2126*r+.7152*g+.0722*b;};
for(const [id,{colors}] of Object.entries(kinds)){
 if(colors.length!==5||new Set(colors).size!==5)throw Error(id+' needs five colours.');
 for(const color of colors)if(1.05/(lum(color)+.05)<3.5)throw Error(id+' '+color+' is too light for a white glyph.');
 for(const a of colors)for(const b of colors)if(a<b&&Math.hypot(...rgb(a).map((v,i)=>v-rgb(b)[i]))<60)throw Error(id+' '+a+' and '+b+' look alike.');
}
const emoji=[...'👍 👎 👌 ✌️ 🤞 🤝 👏 🙌 🙏 💪 👋 🫡 😀 😄 😁 😂 🤣 😊 🙂 😉 😍 🥰 😎 🤩 🥳 😅 😇 🤔 🧐 🤨 😐 😴 😮 😱 😢 😭 😤 😡 🤯 🫠 🤖 👀 ❤️ 🧡 💛 💚 💙 💜 🖤 💔 💯 🔥 ✨ ⭐ 🎉 🎊 🎁 🏆 🚀 ⚡ 💡 📌 📎 📝 📅 ⏰ ⏳ 🔔 🔍 🔒 🔧 🛠️ 🐛 🧪 📦 💾 💻 📈 📉 ✅ ☑️ ❌ ⚠️ 🚫 ❓ ❗ ➕ 🔄 🟢 🟡 🔴 ☕ 🍵 🍺 🍰 🍎 🐱 🐶 🐳 🌈 ☀️ 🌙'.matchAll(/\S+/g)].map(m=>m[0]);
if(new Set(emoji).size!==emoji.length)throw Error('Repeated emoji.');
fs.writeFileSync(path.join(root,'public/agent-icons.js'),'// Generated by scripts/build-agent-icons.mjs. Do not edit. Glyphs: Lobe Icons (MIT); the marks belong to their owners.\nwindow.AgentIcons = '+JSON.stringify({kinds,emoji},null,1)+';\n');

const set=JSON.parse(fs.readFileSync(path.join(modules,'@iconify-json/fluent-emoji-flat/icons.json'),'utf8')),chars=JSON.parse(fs.readFileSync(path.join(modules,'@iconify-json/fluent-emoji-flat/chars.json'),'utf8'));
const code=text=>[...text].map(c=>c.codePointAt(0).toString(16)).join('-'),names=emoji.map(e=>{const name=chars[code(e)]||chars[code(e.replace(/\ufe0f/g,''))];if(!name||!set.icons[name])throw Error('No picture for '+e+' '+code(e));return name;});
const cell=48,columns=12,rows=Math.ceil(emoji.length/columns);
const page='<body style="margin:0;background:transparent;width:'+cell*columns+'px;display:flex;flex-wrap:wrap">'+names.map(n=>{const i=set.icons[n];return `<svg xmlns="http://www.w3.org/2000/svg" style="width:${cell-4}px;height:${cell-4}px;margin:2px" viewBox="0 0 ${i.width||set.width} ${i.height||set.height}">${i.body}</svg>`;}).join('');
const {chromium}=createRequire(path.join(root,'package.json'))('playwright'),browser=await chromium.launch({channel:process.env.PLAYWRIGHT_CHANNEL||'msedge'});
const tab=await browser.newPage({viewport:{width:cell*columns,height:cell*rows}});await tab.setContent(page);await tab.screenshot({path:path.join(root,'desktop/Assets/emoji.png'),omitBackground:true});
if(process.argv[3]){await tab.setViewportSize({width:760,height:620});await tab.setContent('<body style="margin:16px;font:13px Segoe UI;background:#0c0e12;color:#ddd">'+Object.values(kinds).map(k=>`<div style="display:flex;align-items:center;gap:10px;margin:5px"><span style="width:90px">${k.name}</span>${k.colors.map(c=>`<span style="width:36px;height:36px;border-radius:50%;background:${c};display:grid;place-items:center"><svg width="21" height="21" viewBox="0 0 24 24" fill="#fff" fill-rule="evenodd"><path d="${k.path}"/></svg></span>`).join('')}</div>`).join(''));await tab.screenshot({path:process.argv[3]});}
await browser.close();console.log(Object.keys(kinds).length+' clients, '+emoji.length+' emoji, '+fs.statSync(path.join(root,'public/agent-icons.js')).size+' + '+fs.statSync(path.join(root,'desktop/Assets/emoji.png')).size+' bytes');
