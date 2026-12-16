// Model Context Protocol server core, independent of transport. Serves the stateless 2026-07-28 revision (every
// request carries its protocol version in _meta) and the earlier initialize-based revisions on the same endpoint.
export const MODERN=['2026-07-28'];
export const LEGACY=['2025-11-25','2025-06-18','2025-03-26','2024-11-05'];
const META='io.modelcontextprotocol/';
export const CODES={parse:-32700,request:-32600,method:-32601,params:-32602,internal:-32603,header:-32020,version:-32022};
export class RpcError extends Error{constructor(code,message,data){super(message);this.code=code;this.data=data;}}
const isObject=value=>!!value&&typeof value==='object'&&!Array.isArray(value);

// Covers the JSON Schema keywords the tool definitions use; returns a message a model can act on.
// lenient names required arguments whose absence is accepted: clients keep tool lists from before they were added.
export function validate(schema,value,name='arguments',lenient=[]){
 const types=[].concat(schema.type||[]),kind=Array.isArray(value)?'array':value===null?'null':typeof value;
 if(types.length&&!types.some(type=>type===kind||type==='integer'&&Number.isSafeInteger(value)))return name+' must be '+types.join(' or ')+'.';
 if(schema.enum&&!schema.enum.includes(value))return name+' must be one of: '+schema.enum.join(', ')+'.';
 if(kind==='string'&&schema.minLength&&value.trim().length<schema.minLength)return name+' must not be empty.';
 if(kind==='string'&&schema.maxLength&&value.length>schema.maxLength)return name+' is longer than '+schema.maxLength+' characters.';
 if(kind==='number'&&(value<(schema.minimum??-Infinity)||value>(schema.maximum??Infinity)))return name+' must be between '+schema.minimum+' and '+schema.maximum+'.';
 if(kind==='array'){if(schema.maxItems&&value.length>schema.maxItems)return name+' has too many items.';for(let i=0;i<value.length;i++){const problem=schema.items&&validate(schema.items,value[i],name+'['+i+']');if(problem)return problem;}}
 if(kind==='object'){
  for(const key of schema.required||[])if(value[key]===undefined&&!lenient.includes(key))return 'Missing required argument: '+key+'.';
  for(const key of Object.keys(value)){const child=schema.properties&&Object.hasOwn(schema.properties,key)?schema.properties[key]:null;if(!child){if(schema.additionalProperties===false)return 'Unknown argument: '+key+'.';continue;}const problem=validate(child,value[key],key);if(problem)return problem;}
 }
 return '';
}

export class McpServer{
 // tools: [{name,title,description,inputSchema,annotations}]; callTool(name,args,ctx) returns the result text.
 constructor({info,instructions,tools,callTool,resources=[],readResource,prompts=[],getPrompt,lenient={}}){
  Object.assign(this,{lenient,info,instructions,tools,callTool,resources,readResource,prompts,getPrompt});
  this.capabilities={tools:{},...(resources.length?{resources:{}}:{}),...(prompts.length?{prompts:{}}:{})};
 }
 // Returns a JSON-RPC response, or null for notifications.
 async handle(message,ctx={}){
  if(!isObject(message)||message.jsonrpc!=='2.0'||typeof message.method!=='string')return isObject(message)&&('result' in message||'error' in message)?null:{jsonrpc:'2.0',id:null,error:{code:CODES.request,message:'Invalid JSON-RPC request.'}};
  const {id,method,params}=message;
  if(id===undefined){if(method==='notifications/cancelled')ctx.inflight?.get(params?.requestId)?.abort();return null;}
  if(typeof id!=='string'&&typeof id!=='number')return {jsonrpc:'2.0',id:null,error:{code:CODES.request,message:'Invalid request ID.'}};
  const controller=new AbortController(),onAbort=()=>controller.abort();
  ctx.signal?.addEventListener('abort',onAbort,{once:true});if(ctx.signal?.aborted)controller.abort();ctx.inflight?.set(id,controller);
  try{
   if(params!==undefined&&!isObject(params))throw new RpcError(CODES.params,'params must be an object.');
   const modern=this.era(method,params),program=params?.clientInfo||params?._meta?.[META+'clientInfo'];if(typeof program?.name==='string')ctx.onProgram?.((typeof program.title==='string'&&program.title||program.name).slice(0,80));
   const call={...ctx,signal:controller.signal};if(isObject(params?._meta))ctx.onMeta?.(params._meta,call);
   const result=await this.dispatch(method,params||{},call,modern);
   return {jsonrpc:'2.0',id,result:modern?{resultType:'complete',...result,_meta:{...result._meta,[META+'serverInfo']:this.info}}:result};
  }catch(error){
   if(error instanceof RpcError)return {jsonrpc:'2.0',id,error:{code:error.code,message:error.message,...(error.data===undefined?{}:{data:error.data})}};
   ctx.log?.('MCP request failed: '+(error?.stack||error));return {jsonrpc:'2.0',id,error:{code:CODES.internal,message:'Internal error.'}};
  }finally{ctx.signal?.removeEventListener('abort',onAbort);if(ctx.inflight?.get(id)===controller)ctx.inflight.delete(id);}
 }
 era(method,params){
  if(method==='initialize')return false;
  const version=params?._meta?.[META+'protocolVersion'];
  if(version===undefined){if(method==='server/discover')throw new RpcError(CODES.params,'Missing _meta '+META+'protocolVersion.');return false;}
  if(!MODERN.includes(version))throw new RpcError(CODES.version,'Unsupported protocol version',{supported:[...MODERN,...LEGACY],requested:version});
  if(!isObject(params._meta[META+'clientCapabilities']))throw new RpcError(CODES.params,'Missing _meta '+META+'clientCapabilities.');
  return true;
 }
 async dispatch(method,params,ctx,modern){
  const cached=modern?{ttlMs:3_600_000,cacheScope:'public'}:{};
  if(method==='initialize'&&!modern){const requested=params.protocolVersion;return {protocolVersion:LEGACY.includes(requested)?requested:LEGACY[0],capabilities:this.capabilities,serverInfo:this.info,instructions:this.instructions};}
  if(method==='ping'&&!modern)return {};
  if(method==='server/discover'&&modern)return {supportedVersions:MODERN,capabilities:this.capabilities,instructions:this.instructions,...cached};
  if(method==='tools/list')return {tools:this.tools,...cached};
  if(method==='tools/call'){
   const tool=this.tools.find(item=>item.name===params.name);if(!tool)throw new RpcError(CODES.params,'Unknown tool: '+String(params.name).slice(0,100));
   const args=params.arguments??{},problem=validate(tool.inputSchema,args,undefined,this.lenient[tool.name]);
   // Argument problems are tool errors, so the model sees them and can correct the call.
   if(problem)return {content:[{type:'text',text:problem}],isError:true};
   try{return {content:[{type:'text',text:await this.callTool(tool.name,args,ctx)}],isError:false};}
   catch(error){if(error instanceof RpcError)throw error;ctx.log?.(tool.name+': '+error.message);return {content:[{type:'text',text:error.message||'The tool failed.'}],isError:true};}
  }
  if(method==='resources/list'&&this.resources.length)return {resources:this.resources,...cached};
  if(method==='resources/templates/list'&&this.resources.length)return {resourceTemplates:[],...cached};
  if(method==='resources/read'&&this.resources.length){
   const resource=this.resources.find(item=>item.uri===params.uri);if(!resource)throw new RpcError(CODES.params,'Resource not found.',{uri:params.uri});
   return {contents:[{uri:resource.uri,mimeType:resource.mimeType,text:await this.readResource(resource.uri,ctx)}],...cached};
  }
  if(method==='prompts/list'&&this.prompts.length)return {prompts:this.prompts,...cached};
  if(method==='prompts/get'&&this.prompts.length){
   const prompt=this.prompts.find(item=>item.name===params.name);if(!prompt)throw new RpcError(CODES.params,'Unknown prompt.');
   const missing=prompt.arguments?.find(item=>item.required&&typeof params.arguments?.[item.name]!=='string');if(missing)throw new RpcError(CODES.params,'Missing prompt argument: '+missing.name);
   return {description:prompt.description,messages:[{role:'user',content:{type:'text',text:this.getPrompt(prompt.name,params.arguments||{})}}]};
  }
  throw new RpcError(CODES.method,'Method not found: '+method.slice(0,100));
 }
}

const decoded=value=>{const match=/^=\?base64\?([A-Za-z0-9+/=]*)\?=$/.exec(value||'');return match?Buffer.from(match[1],'base64').toString('utf8'):value;};
function headerProblem(headers,message){
 const version=message.params?._meta?.[META+'protocolVersion'];if(version===undefined)return '';
 if(headers['mcp-protocol-version']!==version)return 'MCP-Protocol-Version must match the request.';
 if(decoded(headers['mcp-method'])!==message.method)return 'Mcp-Method must match the request.';
 const name={'tools/call':message.params.name,'prompts/get':message.params.name,'resources/read':message.params.uri}[message.method];
 return name!==undefined&&decoded(headers['mcp-name'])!==name?'Mcp-Name must match the request.':'';
}
// Stateless Streamable HTTP. The caller authenticates and checks Host/Origin first.
export async function handleMcpHttp(server,req,res,ctx={},{maxBytes=256*1024}={}){
 const send=(status,body,headers={})=>{if(res.destroyed)return;res.writeHead(status,{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...(body===undefined?{}:{'Content-Type':'application/json; charset=utf-8'}),...headers});res.end(body===undefined?undefined:JSON.stringify(body));};
 const refuse=(status,code,message,id=null)=>send(status,{jsonrpc:'2.0',id,error:{code,message}});
 if(req.method!=='POST')return send(405,undefined,{Allow:'POST'});
 if(!String(req.headers['content-type']||'').startsWith('application/json'))return refuse(415,CODES.request,'Send application/json.');
 const chunks=[];let length=0;for await(const chunk of req){length+=chunk.length;if(length>maxBytes){send(413,{jsonrpc:'2.0',id:null,error:{code:CODES.request,message:'Request is too large.'}},{Connection:'close'});return;}chunks.push(chunk);}
 let body;try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return refuse(400,CODES.parse,'Invalid JSON.');}
 const controller=new AbortController();res.once('close',()=>{if(!res.writableFinished)controller.abort();});
 const context={...ctx,signal:controller.signal};
 if(Array.isArray(body)){
  if(!body.length||body.length>20)return refuse(400,CODES.request,'Send 1–20 messages in a batch.');
  if(body.some(item=>item?.params?._meta?.[META+'protocolVersion']!==undefined))return refuse(400,CODES.request,'This protocol version does not support batches.');
  const replies=(await Promise.all(body.map(item=>server.handle(item,context)))).filter(Boolean);return replies.length?send(200,replies):send(202);
 }
 if(isObject(body)&&typeof body.method==='string'&&body.id!==undefined){const problem=headerProblem(req.headers,body);if(problem)return refuse(400,CODES.header,problem,body.id);}
 const reply=await server.handle(body,context);if(!reply)return send(202);
 const modern=body?.params?._meta?.[META+'protocolVersion']!==undefined,code=reply.error?.code;
 send(code===CODES.request?400:modern&&code===CODES.method?404:modern&&(code===CODES.version||code===CODES.params&&!body.params._meta[META+'clientCapabilities'])?400:200,reply);
}

// One JSON message per line. Requests run concurrently so a waiting tool does not block the others.
export function serveStdio(handle,{input=process.stdin,output=process.stdout,onClose=()=>{}}={}){
 let buffer='';const pending=new Set(),write=message=>output.write(JSON.stringify(message)+'\n');
 input.setEncoding('utf8');
 input.on('data',chunk=>{
  buffer+=chunk;
  for(let end;(end=buffer.indexOf('\n'))>=0;){
   const line=buffer.slice(0,end).replace(/^\uFEFF/,'').trim();buffer=buffer.slice(end+1);if(!line)continue;
   let message;try{message=JSON.parse(line);}catch{write({jsonrpc:'2.0',id:null,error:{code:CODES.parse,message:'Invalid JSON.'}});continue;}
   const task=(async()=>{
    if(Array.isArray(message)){const replies=(await Promise.all(message.map(handle))).filter(Boolean);if(replies.length)write(replies);}
    else{const reply=await handle(message);if(reply)write(reply);}
   })().catch(()=>{});pending.add(task);task.finally(()=>pending.delete(task));
  }
 });
 input.once('end',()=>onClose(pending));
}
