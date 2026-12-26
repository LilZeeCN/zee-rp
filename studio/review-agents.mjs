import {spawn} from 'node:child_process';
import {accessSync,constants,existsSync,mkdtempSync,realpathSync,rmSync,statSync} from 'node:fs';
import {homedir,tmpdir} from 'node:os';
import {delimiter,isAbsolute,join} from 'node:path';
import {CodexSession,instructions,outputSchema} from './codex-session.mjs';

// Only providers with enforceable isolated, no-tool execution can run automatically.
const isolatedProviders = new Set(['codex','claude']);

// Neither project data nor the browser may supply a program, shell, config path or argument list.
const agents = [
  {id:'codex',name:'Codex',image:true,models:'list',efforts:['low','medium','high','xhigh'],fork:true},
  {id:'dsh',name:'DSH',image:false},
  {id:'agy',name:'AGY',image:false,models:'list',efforts:['none','low','medium','high','xhigh','max']},
  {id:'claude',name:'Claude Code',image:true,models:'custom',efforts:['low','medium','high','xhigh','max']},
  {id:'cursor',name:'Cursor',image:false,models:'custom'},
  {id:'zcode',name:'ZCode',image:true},
  {id:'handoff',name:'其他 AI',image:false,manual:true},
];
const ids=/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,179}$/;
const fail=(message,code='E_REVIEW_PROVIDER')=>Object.assign(new Error(message),{code});
const schema=JSON.stringify(outputSchema);
function searchPaths(){
  const home=homedir();
  return [...new Set([...(process.env.PATH||'').split(delimiter),join(home,'.local','bin'),join(home,'.npm-global','bin'),
    join(home,'.cursor','bin'),'/usr/local/bin','/opt/homebrew/bin'].filter(p=>isAbsolute(p)))];
}
export function locateAgent(id,dirs=searchPaths()){
 if(id==='handoff')return null;
 if(!agents.some(a=>a.id===id)) throw fail('不支持的 AI 工具');
 for(const name of id==='cursor'?['cursor-agent','agent']:[id]){
  for(const dir of dirs){
   const path=join(dir, name+(process.platform==='win32'?'.exe':''));
   try{
     accessSync(path,constants.X_OK);
     if(!statSync(path).isFile()) continue;
     const target=realpathSync(path);
     if(id==='cursor' && (/grok/i.test(target) || (name==='agent' && !/(?:^|[\\/])\.?cursor(?:-agent)?(?:[.\\/]|$)/i.test(target)))) continue;
     return {program:path, prefix:[]};
   }catch{}
  }
 }
 if(id==='zcode' && process.platform==='darwin'){
  for(const base of ['/Applications',join(homedir(),'Applications')]){
   const root=join(base,'ZCode.app','Contents','Resources');
   const entry=join(root,'glm','zcode.cjs'),config=join(root,'config','provider','zcode-builtin.json');
   if(existsSync(entry)&&existsSync(config)) return {program:process.execPath,prefix:[entry],
     env:{ZCODE_BUILTIN_PROVIDER_CONFIG_FILE:config,ZCODE_PERSONAL_PROVIDER_CONFIG_FILE:join(homedir(),'.zcode','v2','provider_config.json')}};
  }
 }
 return null;
}

export function parseStreamEvent(id, line) {
  if (!line || line[0] !== '{') return null;
  let ev;
  try { ev = JSON.parse(line); } catch { return null; }
  if (id === 'claude') {
    if (ev.type === 'stream_event' && ev.event) {
      const inner = ev.event;
      if (inner.type === 'content_block_delta') {
        if (inner.delta?.type === 'thinking_delta' && inner.delta.thinking) {
          return null;
        }
        if (inner.delta?.type === 'text_delta' && inner.delta.text) {
          return { kind: 'text', text: String(inner.delta.text) };
        }
      } else if (inner.type === 'content_block_start' && inner.content_block?.type === 'tool_use') {
        const toolName = String(inner.content_block.name || 'tool');
        return { kind: 'tool', toolName, text: `调用 ${toolName}` };
      }
    } else if (ev.type === 'assistant' && Array.isArray(ev.message?.content)) {
      const toolBlock = ev.message.content.find((b) => b?.type === 'tool_use');
      if (toolBlock) {
        const toolName = String(toolBlock.name || 'tool');
        return { kind: 'tool', toolName, text: `调用 ${toolName}` };
      }
    }
    return null;
  }
  if (id === 'agy') {
    if (ev.event === 'step_update' && ev.step_update) {
      const u = ev.step_update;
      if (u.thinking_delta || u.thought) {
        return null;
      }
      if (u.step_type === 'tool_call' || u.tool_name) {
        const toolName = String(u.tool_name || 'tool');
        return { kind: 'tool', toolName, text: `调用 ${toolName}` };
      }
      if (u.step_type === 'agent_response' && u.text_delta) {
        return { kind: 'text', text: String(u.text_delta) };
      }
    }
    return null;
  }
  if (id === 'dsh') {
    if ((ev.type === 'thinking' || ev.type === 'reasoning') && ev.text) {
      return null;
    }
    if (ev.type === 'tool_call') {
      const toolName = String(ev.name || ev.toolName || 'tool');
      return { kind: 'tool', toolName, text: `调用 ${toolName}` };
    }
    if ((ev.type === 'text' || ev.type === 'delta') && ev.text) {
      return { kind: 'text', text: String(ev.text) };
    }
    return null;
  }
  if (id === 'zcode') {
    if ((ev.type === 'thinking' || ev.type === 'reasoning') && ev.text) {
      return null;
    }
    if (ev.type === 'tool_call' || ev.type === 'tool_use') {
      const toolName = String(ev.name || ev.toolName || 'tool');
      return { kind: 'tool', toolName, text: `调用 ${toolName}` };
    }
    if (ev.type === 'text' && ev.text) {
      return { kind: 'text', text: String(ev.text) };
    }
  }
  return null;
}

function runChild(client,args,stdin,cwd,signal,timeout=240000,onLine=null) {
 signal.throwIfAborted();
 return new Promise((resolve,reject)=>{
   const group=process.platform!=='win32';
   const proc=spawn(client.program,[...client.prefix,...args],{
     cwd, detached:group, windowsHide:true, shell:false, stdio:['pipe','pipe','pipe'],
     env:{...process.env,PATH:searchPaths().join(delimiter),...client.env}
   });
   let output='',lineBuf='',errors='',reason,killTimer;
   const kill=(method)=>{
     if(!proc.pid || proc.exitCode!=null || proc.signalCode!=null) return;
     try{if(group) process.kill(-proc.pid,method); else proc.kill(method);}catch{}
   };
   const stop=error=>{
     if(reason) return;
     reason=error;
     kill('SIGTERM');
     killTimer=setTimeout(()=>kill('SIGKILL'),1200);
   };
   const abort=()=>stop(fail('处理已停止'));
   signal.addEventListener('abort',abort,{once:true});
   const timer=setTimeout(()=>stop(fail('本机工具超时，可重试或复制到已有对话')),timeout);
   proc.stdin.on('error',()=>{});
   proc.stdout.setEncoding('utf8').on('data',s=>{
     if(reason) return;
     output+=s;
     if(output.length>12*1024*1024) {
       stop(fail('工具响应过大，请缩小选区'));
       return;
     }
     if(onLine){
       lineBuf+=s;
       let idx;
       while((idx=lineBuf.indexOf('\n'))>=0){
         const line=lineBuf.slice(0,idx).trim();
         lineBuf=lineBuf.slice(idx+1);
         if(line) onLine(line);
       }
     }
   });
   proc.stderr.setEncoding('utf8').on('data',s=>{errors=(errors+s).slice(-2048)});
   proc.on('error',()=>{reason=fail('无法启动本机工具，请检查命令行安装')});
   proc.on('close',code=>{
     clearTimeout(timer);clearTimeout(killTimer);
     signal.removeEventListener('abort',abort);
     if(onLine && lineBuf.trim()) onLine(lineBuf.trim());
     if(reason) return reject(reason);
     // Do not send raw provider output, file paths or authentication diagnostics to the browser.
     if(code!==0) return reject(fail(/login|authenticat|sign.?in|unauthorized|401|登录/i.test(errors+output.slice(-600))
       ?'请先在所选工具中登录后重试':'调用失败，请检查该工具的本机登录、额度、模型及会话，或新建工程对话'));
     resolve(output.trim());
   });
   proc.stdin.end(stdin);
 });
}

export function parseAssistant(id,output){
 let envelope;
 try{
  if(id==='dsh'||id==='claude'||id==='agy'){
    const event=output.split('\n').reverse().find(line=>{
      try{const value=JSON.parse(line);return id==='agy'?value.event==='result':value.type===(id==='dsh'?'final':'result')}catch{return false}
    });
    envelope=JSON.parse(event);
    if(id==='agy')envelope=envelope.result;
  }else envelope=JSON.parse(output);
  if(!envelope || envelope.is_error || envelope.error || (id==='agy'&&envelope.status!=='SUCCESS'))throw Error();
  const reply=envelope.structured_output??envelope.result??envelope.text??envelope.response;
  const obj=typeof reply==='string'?JSON.parse(reply.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'')):reply;
  const commands=typeof obj.commandsJson==='string'?JSON.parse(obj.commandsJson):obj.commands;
  if(typeof obj.reply!=='string'||!obj.reply.trim()||!Array.isArray(commands))throw Error();
  const threadId=envelope.sessionId||envelope.session_id||envelope.conversation_id;
  return {reply:obj.reply,commands,...(ids.test(threadId||'')?{threadId}:{})};
 }catch{throw fail('工具未返回有效候选，请重试或复制到已有对话。原稿未动','E_REVIEW_RESPONSE')}
}

export function requestFor(id,binding,packet,images,cwd){
 if(!isolatedProviders.has(id))throw fail("该工具尚无可验证的无工具隔离，请保存并手动交接","E_REVIEW_ISOLATION");
 const {threadId,model,effort}=binding;
 if(threadId&&!ids.test(threadId))throw fail('对话标识无效，请新建工程对话');
 if(model&&!/^[a-zA-Z0-9][a-zA-Z0-9_./:@+-]{0,149}$/.test(model))throw fail('模型标识无效');
 const def=agents.find(a=>a.id===id);
 if((model&&!def.models)||(effort&&!def.efforts?.includes(effort)))throw fail('所选工具不支持此模型或推理参数');
 const imgList = Array.isArray(images) ? images.filter(Boolean) : images ? [images] : [];
 const prompt=[
   instructions,
   'Only output ONE JSON object like {"reply":"建议缩短标题","commandsJson":"[]"} without code fences.',
   'The following packet contains globalContext (design tokens, siteMap, currentPageOutline, commandGuide), scopeMode, and the annotation request.',
   JSON.stringify({...packet,instructions:undefined}),
 ].join('\n');
 const options=[...(model?['--model',model]:[]),...(effort?['--effort',effort]:[])];
 const resume=flag=>threadId?[flag,threadId]:[];
 const flags=['--input-format','stream-json','--output-format','stream-json','--json-schema',schema];
 if(id==='claude'){
   const content=[{type:'text',text:prompt}];
   imgList.forEach((b64, idx) => {
     content.push({type:'text',text:imgList.length>1?(idx===0?'图 1：整页全貌（红框标出选区）':'图 2：选区高清特写'):'图 1：当前画板全貌'});
     content.push({type:'image',source:{type:'base64',media_type:'image/png',data:b64}});
   });
   // --allowedTools is not a denylist. Disable built-in tools and all configured MCP servers.
   return {
     args:['-p','--include-partial-messages','--tools','','--permission-mode','plan','--strict-mcp-config','--mcp-config','{"mcpServers":{}}','--disable-slash-commands','--settings','{"disableAllHooks":true}','--verbose',...flags,...options,...resume('--resume')],
     stdin:JSON.stringify({type:'user',message:{role:'user',content}})+'\n',
   };
 }
 throw fail('工具尚未接入');
}

export class ReviewAgents{
 constructor(projectDir=process.cwd(), getStudioUrl=()=>null){
   this.getStudioUrl=getStudioUrl;
   this.clients=new Map(agents.map(a=>[a.id,locateAgent(a.id)]));
   this.codex=new CodexSession(this.clients.get('codex')?.program);
   this.controller=new AbortController();
 }
 list(){return agents.map(a=>({...a,manual:a.manual||!isolatedProviders.has(a.id),installed:isolatedProviders.has(a.id)&&!!this.clients.get(a.id)}))}
 describe(id){
   const a=agents.find(a=>a.id===id);
   if(!a)throw fail('请选择列表中的 AI 工具');
   return a;
 }
 ready(id){
   const a=this.describe(id);
   if(!isolatedProviders.has(id))throw fail('该工具尚无可验证的无工具隔离，请保存并手动交接','E_REVIEW_ISOLATION');
   if(!this.clients.get(id))throw fail('未检测到 '+a.name+' 命令行，可仅保存后复制到已有对话','E_REVIEW_UNAVAILABLE');
   return a;
 }
 async inspect(id,threads,search){
   const a=this.describe(id);
   this.clients.set(id,locateAgent(id));
   this.ready(id);
   if(id==='codex'){
     this.codex.command=this.clients.get(id).program;
     return this.codex.inspect(threads,search);
   }
   if(threads)throw fail(a.name+' 请通过复制批注关联其他对话');
   const cwd=mkdtempSync(join(tmpdir(),'studio-check-'));
   try{
     const models=[];
     const probe=async args=>runChild(this.clients.get(id),args,'',cwd,this.controller.signal,18000);
     const version=(await probe(['--version'])).split('\n')[0].match(/\d[0-9A-Za-z_.-]*/)?.[0]||'';
     if(id==='agy'){
       const raw=await probe(['models']);
       for (const line of raw.split('\n')){
         const [model,name]=line.split('\t');
         if(name && ids.test(model))models.push({model,name:name.slice(0,80),efforts:a.efforts});
       }
     }
     return {models,auth:'CLI '+version};
   }finally{rmSync(cwd,{recursive:true,force:true})}
 }
 async run(id,params){
   const a=this.ready(id);
   const images=Array.isArray(params.images)?params.images.filter(Boolean):(params.image?[params.image]:[]);
   if(id==='codex')return this.codex.run({...params,images});
   const {binding,packet,progress,onBound,onEvent,signal}=params;
   const cwd=mkdtempSync(join(tmpdir(),'studio-agent-'));
   const handleLine=(line)=>{
     const ev=parseStreamEvent(id,line);
     if(!ev||ev.kind!=='tool')return;
     onEvent?.({kind:'tool',toolName:'provider-progress',text:'本机工具正在处理候选'});
     if(ev.kind==='tool' && ev.toolName) progress(a.name+' 正在处理候选');
   };
   try{
     const {args,stdin}=requestFor(id,binding,packet,images,cwd);
     progress(a.name+' 正在分析设计（隔离候选模式）');
     const raw=await runChild(this.clients.get(id),args,stdin,cwd,AbortSignal.any([signal,this.controller.signal]),240000,handleLine);
     signal.throwIfAborted();
     const {threadId,...result}=parseAssistant(id,raw);
     if(threadId && threadId!==binding.threadId)onBound(threadId);
     return result;
   }finally{
     rmSync(cwd,{recursive:true,force:true});
   }
 }
 close(){this.controller.abort();this.codex.close()}
}
