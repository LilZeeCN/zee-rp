import { designProvenanceFiles } from '../scripts/html-native-design.mjs';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, existsSync, readFileSync, writeFileSync, renameSync, rmSync, readdirSync, lstatSync, copyFileSync, openSync, closeSync, constants } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalJson, sha256, assertNotProtected } from './document.mjs';

const worker = fileURLToPath(new URL('./operation-worker.mjs', import.meta.url));
const terminal = new Set(['succeeded','failed','cancelled','interrupted']);
const fail = (code,message) => {throw Object.assign(new Error(message),{code});};
const read = path => {try{return JSON.parse(readFileSync(path,'utf8'));}catch(error){throw Object.assign(new Error(`操作记录无法读取：${path}（${error.message}）`),{code:'E_OPERATION_RECORD',detailsPath:path});}};
const sleep = ms => new Promise(r=>setTimeout(r,ms));
const stamp = () => new Date().toISOString();
const safeId = id => typeof id==='string' && /^op_[0-9a-f-]{36}$/.test(id);

export { OPERATION_PROPERTIES } from './operation-contract.mjs';

const retryWait=new Int32Array(new SharedArrayBuffer(4));

export function writeOperationFile(path,value){
  mkdirSync(dirname(path),{recursive:true});const tmp=`${path}.tmp-${randomUUID()}`;
  try{
    writeFileSync(tmp,JSON.stringify(value,null,2));
    for(let attempt=0;;attempt++){
      try{renameSync(tmp,path);break;}
      catch(error){
        if(process.platform!=='win32'||!['EPERM','EBUSY','EACCES'].includes(error.code)||attempt>=5)throw error;
        Atomics.wait(retryWait,0,0,15*(attempt+1));
      }
    }
  }finally{rmSync(tmp,{force:true});}
}

export async function withOperationLock(directory,run){
  const lock=join(directory,'.lock'),deadline=Date.now()+600;
  while(true){
    try{mkdirSync(lock);writeFileSync(join(lock,'owner.json'),JSON.stringify({pid:process.pid}));break;}
    catch(error){
      if(error.code!=='EEXIST')throw error;
      let owner;try{owner=read(join(lock,'owner.json'));}catch{}
      let alive=false;if(owner?.pid){try{process.kill(owner.pid,0);alive=true;}catch(err){if(err.code==='EPERM')alive=true;}}
      let age;try{age=Date.now()-lstatSync(lock).mtimeMs;}catch(error){if(error.code==='ENOENT')continue;throw error;}
      if(!alive&&(owner||age>2000)){rmSync(lock,{recursive:true,force:true});continue;}
      if(Date.now()>=deadline)fail('E_OPERATION_BUSY','操作状态正在提交，请按原身份重新核对；未重做任务');
      await sleep(15);
    }
  }
  try{return await run();}finally{rmSync(lock,{recursive:true,force:true});}
}

export function parseWindowsProcessRows(stdout,state,workerPath=worker){
  if(!state.pid)return {members:[],verified:false};
  const rows=[];
  for(const line of String(stdout||'').split(/\r?\n/)){
    if(!line)continue;
    const t1=line.indexOf('\t');
    if(t1<=0)continue;
    const t2=line.indexOf('\t',t1+1);
    if(t2<=t1)continue;
    const pid=Number(line.slice(0,t1).trim());
    const ppid=Number(line.slice(t1+1,t2).trim());
    const command=line.slice(t2+1);
    if(!Number.isInteger(pid)||pid<=0)continue;
    rows.push({pid,ppid:Number.isInteger(ppid)?ppid:0,command});
  }
  const byPid=new Map(),children=new Map();
  for(const row of rows){
    byPid.set(row.pid,row);
    if(!children.has(row.ppid))children.set(row.ppid,[]);
    children.get(row.ppid).push(row);
  }
  const dirLower=String(state.directory||'').toLowerCase();
  const workerLower=String(workerPath||'').toLowerCase();
  const idLower=String(state.id||'').toLowerCase();
  const selected=new Map();
  const queue=[];
  if(byPid.has(state.pid)){const root=byPid.get(state.pid);selected.set(root.pid,root);queue.push(root.pid);}
  for(const directChild of children.get(state.pid)||[]){if(!selected.has(directChild.pid)){selected.set(directChild.pid,directChild);queue.push(directChild.pid);}}
  while(queue.length){
    const current=queue.shift();
    for(const child of children.get(current)||[]){
      if(!selected.has(child.pid)){selected.set(child.pid,child);queue.push(child.pid);}
    }
  }
  if(dirLower){
    for(const row of rows){
      if(!selected.has(row.pid)&&row.command.toLowerCase().includes(dirLower))selected.set(row.pid,row);
    }
  }
  const members=[...selected.values()];
  const leader=members.find(p=>p.pid===state.pid);
  const leaderCmd=leader?leader.command.toLowerCase():'';
  const verified=leader
    ? Boolean(workerLower&&dirLower&&idLower&&leaderCmd.includes(workerLower)&&leaderCmd.includes(dirLower)&&leaderCmd.includes(idLower))
    : members.length>0&&Boolean(dirLower)&&members.every(p=>p.command.toLowerCase().includes(dirLower));
  return {members,verified};
}

const WIN_PROC_SOURCE=`using System;
using System.Management;
using System.Text;

internal static class ProcList
{
    public static int Main()
    {
        Console.OutputEncoding = new UTF8Encoding(false);
        using (ManagementObjectSearcher searcher = new ManagementObjectSearcher("SELECT ProcessId, ParentProcessId, CommandLine FROM Win32_Process"))
        using (ManagementObjectCollection results = searcher.Get())
        {
            foreach (ManagementBaseObject obj in results)
            {
                using (obj)
                {
                    object pid = obj["ProcessId"];
                    object ppid = obj["ParentProcessId"];
                    object cmd = obj["CommandLine"];
                    string line = cmd == null ? string.Empty : cmd.ToString().Replace("\\r", " ").Replace("\\n", " ");
                    Console.WriteLine(string.Format("{0}\\t{1}\\t{2}", pid, ppid, line));
                }
            }
        }
        return 0;
    }
}
`;
let windowsProcHelper;

export function ensureWindowsProcHelper(){
  if(process.platform!=='win32')return null;
  if(windowsProcHelper!==undefined)return windowsProcHelper||null;
  const winDir=process.env.windir||process.env.SystemRoot||'C:\\Windows';
  const fxDir=join(winDir,'Microsoft.NET','Framework','v4.0.30319');
  const csc=join(fxDir,'csc.exe'),mgmt=join(fxDir,'System.Management.dll');
  if(!existsSync(csc)||!existsSync(mgmt)){windowsProcHelper=false;return null;}
  const dir=join(tmpdir(),'zee-rp-win-proc');
  const key=createHash('sha256').update(WIN_PROC_SOURCE+'|'+csc).digest('hex').slice(0,16);
  const exe=join(dir,`ProcList-${key}.exe`);
  if(existsSync(exe)){windowsProcHelper=exe;return exe;}
  mkdirSync(dir,{recursive:true});
  const stage=mkdtempSync(join(dir,'.stage-'));
  try{
    const cs=join(stage,'ProcList.cs'),stagedExe=join(stage,'ProcList.exe');
    writeFileSync(cs,WIN_PROC_SOURCE,'utf8');
    const compiled=spawnSync(csc,['/nologo','/codepage:65001',`/out:${stagedExe}`,'/r:System.dll',`/r:${mgmt}`,cs],{encoding:'utf8',timeout:30000,windowsHide:true});
    if(compiled.error||compiled.status!==0){windowsProcHelper=false;return null;}
    try{renameSync(stagedExe,exe);}catch{if(!existsSync(exe)){windowsProcHelper=false;return null;}}
    windowsProcHelper=exe;
    return exe;
  }finally{rmSync(stage,{recursive:true,force:true});}
}

export function queryWindowsProcesses(){
  const helper=ensureWindowsProcHelper();
  if(helper){
    const fast=spawnSync(helper,[],{encoding:'utf8',timeout:5000,maxBuffer:8*1024*1024,windowsHide:true});
    if(!fast.error&&fast.status===0)return fast.stdout;
  }
  const script='[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CommandLine | ForEach-Object { "$($_.ProcessId)`t$($_.ParentProcessId)`t$(($_.CommandLine -replace \'[\\r\\n]+\', \' \'))" }';
  const result=spawnSync('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-Command',script],{encoding:'utf8',timeout:5000,maxBuffer:8*1024*1024,windowsHide:true});
  if(result.error||result.status!==0)fail('E_OPERATION_PROCESS_QUERY','不能核实进程是否已停止；保留当前状态');
  return result.stdout;
}

function processGroup(state){
  if(!state.pid)return {members:[],verified:false};
  if(process.platform==='win32')return parseWindowsProcessRows(queryWindowsProcesses(),state);
  const result=spawnSync('ps',['-ww','-axo','pid=,pgid=,stat=,command='],{encoding:'utf8',timeout:1000,maxBuffer:4*1024*1024});
  if(result.status!==0)fail('E_OPERATION_PROCESS_QUERY','不能核实进程是否已停止；保留当前状态');
  const members=result.stdout.split('\n').map(line=>/^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line)).filter(Boolean).map(m=>({pid:Number(m[1]),group:Number(m[2]),stat:m[3],command:m[4]})).filter(p=>p.group===state.pid&&!p.stat.startsWith('Z'));
  const leader=members.find(p=>p.pid===state.pid);
  // A live group leader must still be the exact worker we started. An orphaned
  // group is retained only while its members carry this operation's paths.
  const verified=leader ? leader.command.includes(worker)&&leader.command.includes(state.directory)&&leader.command.includes(state.id) : members.length>0&&members.every(p=>p.command.includes(state.directory));
  return {members,verified};
}

function signalOwned(state,signal){
  const group=processGroup(state);
  if(group.members.length&&!group.verified)fail('E_OPERATION_OWNER','进程身份与本操作不符，未发送终止信号');
  if(group.members.length){
    if(process.platform==='win32'){
      const pids=new Set(group.members.map(p=>p.pid));
      const roots=group.members.filter(p=>!pids.has(p.ppid)).map(p=>p.pid);
      const targets=roots.length?roots:[state.pid];
      const res=spawnSync('taskkill.exe',['/T','/F',...targets.flatMap(pid=>['/PID',String(pid)])],{encoding:'utf8',timeout:5000,windowsHide:true});
      if(res.error)throw res.error;
    }else{
      try{process.kill(-state.pid,signal);}catch(error){if(error.code!=='ESRCH')throw error;}
    }
  }
  return group;
}

function collectResources(doc,projectDir,input,kind){
  const resources=new Map();
  const add=(relativePath,expected=null)=>{
    if(typeof relativePath!=='string'||!relativePath||relativePath.includes('\\')||relativePath.split('/').some(x=>!x||x==='.'||x==='..')||relativePath.startsWith('/'))fail('E_OPERATION_RESOURCE','异步操作需要工程内相对资源路径；先登记并本地化素材');
    const source=resolve(projectDir,relativePath);assertNotProtected(source);
    if(!existsSync(source)||!lstatSync(source).isFile()||lstatSync(source).isSymbolicLink())fail('E_OPERATION_RESOURCE',`资源缺失或不可冻结：${relativePath}`);
    const hash=sha256(readFileSync(source));if(expected&&hash!==expected)fail('E_OPERATION_RESOURCE_DRIFT',`资源字节与登记版本不同：${relativePath}`);
    resources.set(relativePath,{source,path:relativePath,sha256:hash});
  };
  for (const [path,bytes] of designProvenanceFiles(projectDir,doc.sourceMeta?.designLineage?.draftSha256))
    add(path,sha256(bytes));
  for(const asset of Object.values(doc.assetsManifest||{})){add(asset.relativePath,asset.sha256);if(asset.media?.originalPath)add(asset.media.originalPath);}
  const inspect=value=>{if(!value||typeof value!=='object')return;if(value.type==='image'&&value.src)add(value.src);if(value.type==='registerAsset'&&value.asset?.relativePath)add(value.asset.relativePath,value.asset.sha256);for(const item of Object.values(value))if(item&&typeof item==='object'){if(Array.isArray(item))item.forEach(inspect);else inspect(item);}};
  inspect(doc);if(kind==='explore')inspect(input.candidates);
  const fonts=join(projectDir,'fonts');
  const walk=dir=>{for(const entry of readdirSync(dir,{withFileTypes:true})){const file=join(dir,entry.name);if(entry.isDirectory())walk(file);else if(entry.isFile())add(relative(projectDir,file).split(sep).join('/'));else fail('E_OPERATION_RESOURCE','字体目录中的链接不能作为固定版本资源');}};
  if(existsSync(fonts))walk(fonts);
  if(kind==='media'){
    const source=resolve(input.sourcePath);assertNotProtected(source);const suffix=source.match(/\.[a-z0-9]{1,8}$/i)?.[0]||'.img';
    resources.set('$media-source',{source,path:`input/source${suffix}`,sha256:sha256(readFileSync(source))});
  }
  return [...resources.values()];
}

function stripApply(value){
  if(Array.isArray(value))return value.map(stripApply);
  if(!value||typeof value!=='object')return value;
  return Object.fromEntries(Object.entries(value).filter(([key])=>!['applyWith','registerCommand'].includes(key)).map(([key,item])=>[key,stripApply(item)]));
}

export class StudioOperations{
  constructor(projectDir){this.projectDir=resolve(projectDir);this.root=join(this.projectDir,'.studio-operations');}
  directory(id){if(!safeId(id))fail('E_OPERATION_ID','需要有效的操作ID');return join(this.root,id);}
  locate({id,requestKey}={}){
    if(id&&requestKey)fail('E_OPERATION_ID','id和requestKey二选一');
    if(requestKey){if(typeof requestKey!=='string'||!requestKey.trim()||requestKey.length>200)fail('E_OPERATION_KEY','requestKey需要1–200字符');const key=join(this.root,'keys',sha256(requestKey)+'.json');if(!existsSync(key))fail('E_OPERATION_NOT_FOUND','没有该requestKey的持久记录；未自动执行');id=read(key).id;}
    const directory=this.directory(id);if(!existsSync(join(directory,'state.json')))fail('E_OPERATION_NOT_FOUND','操作记录不存在；未自动执行');return {id,directory};
  }
  async start(kind,args,doc){
    if(!['export-rp','explore','media','sync-native','export-code'].includes(kind))fail('E_OPERATION_KIND','不支持的操作类型');
    const requestKey=args.requestKey,input=structuredClone(args);
    for(const key of ['async','requestKey','url','port','projectDir'])delete input[key];
    const allowed=kind==='export-rp'?['baseRevision','outRpPath','outReportPath']:kind==='media'?['baseRevision','sourcePath','crops','credit']:kind==='sync-native'?['baseRevision','rpPath','baseRpPath','baselinePath','mode','prefer','resolutions','previewHash','allowFormulaOverwrite']:kind==='export-code'?['baseRevision','outDir','resetRegistration']:['baseRevision','pageId','candidates','states','preserve','axes','limit','exploreMode'];
    if(Object.keys(input).some(key=>!allowed.includes(key)))fail('E_OPERATION_FIELD','长操作包含未支持字段；未创建任务');
    if(typeof requestKey!=='string'||!requestKey.trim()||requestKey.length>200)fail('E_OPERATION_KEY','async:true需要唯一requestKey，断连后用同一身份核对');
    if(!Number.isInteger(input.baseRevision))fail('E_OPERATION_REVISION','async:true需要当前baseRevision');
    if(kind==='export-rp'&&(input.outRpPath||input.outReportPath))fail('E_OPERATION_OUTPUT','异步导出保存在独立操作目录；自定义覆盖路径请使用同步导出');
    if(kind==='export-code'&&input.outDir)fail('E_OPERATION_OUTPUT','异步代码导出保存在独立操作目录；自定义覆盖路径请使用同步导出');
    if(kind==='sync-native'&&input.mode==='apply')fail('E_OPERATION_MODE','异步原生同步仅执行 preview 计算，确认结果后同步提交 apply');
    const requestHash=sha256(canonicalJson({kind,input}));
    mkdirSync(this.root,{recursive:true});mkdirSync(join(this.root,'keys'),{recursive:true});
    const key=join(this.root,'keys',sha256(requestKey)+'.json');
    return withOperationLock(this.root,async()=>{
      if(existsSync(key)){const prior=read(key);if(prior.requestHash!==requestHash)fail('E_OPERATION_KEY_REUSED','同一requestKey已经对应不同参数；未重做');return {...await this.get({id:prior.id}),replayed:true};}
      if(input.baseRevision!==doc.revision)fail('E_OPERATION_STALE','画布版本已变化，请确认后启动；未创建任务');
      ensureWindowsProcHelper();
      const resources=collectResources(doc,this.projectDir,input,kind);
      const id='op_'+randomUUID(),directory=this.directory(id);mkdirSync(directory);mkdirSync(join(directory,'tmp'));
      const binding={documentId:doc.documentId,revision:doc.revision,contentHash:doc.contentHash};
      const state={id,directory,kind,requestKey,requestHash,binding,status:'queued',phase:'queued',createdAt:stamp(),updatedAt:stamp(),pid:null,cancelRequested:false};
      writeOperationFile(join(directory,'request.json'),{id,kind,input,doc,resources,binding,projectDir:this.projectDir});
      writeOperationFile(join(directory,'state.json'),state);writeOperationFile(key,{id,requestHash});
      const log=openSync(join(directory,'worker.log'),'a');let child;
      const tmpDir=join(directory,'tmp');
      try{
        child=spawn(process.execPath,[worker,directory,id],{detached:true,stdio:['ignore',log,log],windowsHide:true,env:{...process.env,TMPDIR:tmpDir,TEMP:tmpDir,TMP:tmpDir,ZEE_STUDIO_OPERATION_DIR:directory}});
        await withOperationLock(directory,()=>{const current=read(join(directory,'state.json'));writeOperationFile(join(directory,'state.json'),{...current,pid:child.pid||current.pid});});
        child.on('error',error=>{void this.update(id,current=>terminal.has(current.status)?current:{...current,status:'failed',phase:'spawn',diagnostic:{code:error.code||'E_OPERATION_SPAWN',message:error.message}}).catch(()=>{});});
        child.unref();
      }finally{closeSync(log);}
      return {...await this.get({id}),replayed:false};
    });
  }
  async update(id,mutate){const directory=this.directory(id);return withOperationLock(directory,()=>{const state=read(join(directory,'state.json')),next=mutate(state);writeOperationFile(join(directory,'state.json'),{...next,updatedAt:stamp()});return next;});}
  async reconcile(id){
    let state=read(join(this.directory(id),'state.json'));
    if(terminal.has(state.status))return state;
    const group=processGroup(state);
    if(group.members.length&&!group.verified){
      // After SIGTERM the group leader can exit before its browser helpers.
      // Keep waiting for exit; neither signal unverified PIDs nor declare a stop.
      if(state.cancelRequested)return state;
      return this.update(id,current=>terminal.has(current.status)?current:{...current,status:'interrupted',phase:'owner-unverified',stopConfirmed:false,diagnostic:{code:'E_OPERATION_OWNER',message:'进程身份无法核对，未发送终止信号；请保留现场核查'}});
    }
    if(state.cancelRequested&&group.members.length&&group.verified&&Date.now()-Date.parse(state.cancelRequestedAt)>=1000)signalOwned(state,'SIGKILL');
    if(!group.members.length&&(state.pid||Date.now()-Date.parse(state.createdAt)>2000))state=await this.update(id,current=>terminal.has(current.status)?current:{...current,status:current.cancelRequested?'cancelled':'interrupted',phase:current.pid?'stopped':'interrupted-before-start',stoppedAt:stamp(),stopConfirmed:Boolean(current.pid),diagnostic:current.cancelRequested?null:{code:'E_OPERATION_INTERRUPTED',message:'工作进程已停止但没有确认完成；保留现场，未自动重做'}});
    return state;
  }
  async get(args={}, {skipReconcile=false}={}){
    if(Object.keys(args).some(key=>!['id','requestKey','includeResult'].includes(key)))fail('E_OPERATION_FIELD','get只接受id/requestKey与includeResult');
    const {id,directory}=this.locate(args);const state=skipReconcile?read(join(directory,'state.json')):await this.reconcile(id);
    const {pid,requestHash,...publicState}=state;
    let current;try{current=read(join(this.projectDir,'document.json'));}catch{}
    let applicable=!!current&&current.documentId===state.binding.documentId&&current.revision===state.binding.revision&&current.contentHash===state.binding.contentHash;
    if(applicable&&state.status==='succeeded')for(const resource of read(join(directory,'request.json')).resources){try{if(sha256(readFileSync(resource.source))!==resource.sha256)applicable=false;}catch{applicable=false;}}
    const resultPath=join(directory,'result.json');let result;
    if(args.includeResult&&state.status==='succeeded'&&existsSync(resultPath)){result=read(resultPath);if(!applicable)result=stripApply(result);}
    return {ok:true,...publicState,sourceApplicability:applicable?'current':'stale-or-unavailable',documentChanged:false,
      ...(existsSync(resultPath)?{resultPath}:{}),...(result?{result}:{}),
      next:terminal.has(state.status)?'结果与原始binding关联；过期结果可查看，但不能作为当前稿的提交建议。':'按id或原requestKey查询；断连不会重做任务。取消确认与实际停止分别报告。'};
  }
  async list(args={}){
    if(Object.keys(args).some(key=>key!=='limit'))fail('E_OPERATION_FIELD','list只接受limit');
    const {limit=20}=args;
    if(!Number.isInteger(limit)||limit<1||limit>100)fail('E_OPERATION_LIMIT','limit需要1–100');
    if(!existsSync(this.root))return {ok:true,operations:[],total:0};
    const entries=readdirSync(this.root).filter(safeId).map(id=>({id,time:lstatSync(join(this.root,id)).mtimeMs})).sort((a,b)=>b.time-a.time);
    const operations=[];for(const {id} of entries.slice(0,limit))operations.push(await this.get({id}));return {ok:true,operations,total:entries.length,returned:operations.length};
  }
  async cancel(args){
    if(Object.keys(args).some(key=>!['id','requestKey'].includes(key)))fail('E_OPERATION_FIELD','cancel只接受id或requestKey');
    const {id,directory}=this.locate(args);let accepted=false;
    const state=await this.update(id,current=>{
      if(terminal.has(current.status)||current.phase==='publishing'||current.cancelRequested)return current;
      accepted=true;return {...current,status:'cancelling',phase:'stopping',cancelRequested:true,cancelRequestedAt:current.cancelRequestedAt||stamp()};
    });
    if(accepted){
      signalOwned(state,'SIGTERM');
      const child=spawn(process.execPath,[worker,directory,id,'cancel-watch'],{detached:true,stdio:'ignore',windowsHide:true});child.on('error',()=>{});child.unref();
    }
    return {...await this.get({id},{skipReconcile:accepted}),cancellation:{accepted,reason:accepted?'requested':state.phase==='publishing'?'completion_in_progress':`already_${state.status}`}};
  }
}

export async function runStudioOperation(directory,id){
  const request=read(join(directory,'request.json')),operations=new StudioOperations(request.projectDir);
  if(request.id!==id||operations.directory(id)!==resolve(directory))fail('E_OPERATION_ID','操作记录与执行目录不一致');
  let studio;
  const progress=async(phase,detail=null)=>{
    const state=await operations.update(id,current=>current.cancelRequested||terminal.has(current.status)?current:{...current,pid:process.pid,status:'running',phase,detail});
    if(state.cancelRequested||terminal.has(state.status))fail('E_OPERATION_CANCELLED','操作已收到取消或停止');
  };
  try{
    await progress('snapshotting');
    const workspace=join(directory,'workspace');mkdirSync(workspace,{recursive:true});
    for(const resource of request.resources){
      const bytes=readFileSync(resource.source);if(sha256(bytes)!==resource.sha256)fail('E_OPERATION_RESOURCE_DRIFT',`启动后输入资源已变化：${resource.path}`);
      const target=join(workspace,resource.path);mkdirSync(dirname(target),{recursive:true});writeFileSync(target,bytes);
    }
    writeOperationFile(join(workspace,'document.json'),request.doc);
    let result;
    if(request.kind==='export-rp'){
      await progress('compiling-rp');const {exportStudioDocumentToRp}=await import('./export-rp.mjs');
      result=await exportStudioDocumentToRp(request.doc,{projectDir:workspace,outRpPath:join(directory,'artifacts','prototype.rp')});
    }else if(request.kind==='media'){
      await progress('preparing-media');const {prepareMedia}=await import('./media.mjs');
      const source=request.resources.find(item=>item.path.startsWith('input/')).path;
      result=await prepareMedia({...request.input,sourcePath:join(workspace,source),projectDir:workspace,tokens:request.doc.tokens,onProgress:progress});
    }else if(request.kind==='sync-native'){
      await progress('analyzing-native');const {syncNativeRpToStudio}=await import('./sync-native.mjs');
      result=await syncNativeRpToStudio({...request.input,mode:'preview',doc:request.doc,projectDir:request.projectDir});
    }else if(request.kind==='export-code'){
      await progress('compiling-code');const {exportStudioDocumentToCode}=await import('./export-code.mjs');
      result=await exportStudioDocumentToCode(request.doc,{projectDir:workspace,outDir:join(directory,'artifacts','code-bundle'),resetRegistration:Boolean(request.input.resetRegistration)});
    }else{
      await progress('opening-preview');const {startStudioServer}=await import('./server.mjs');({studio}=await startStudioServer({projectDir:workspace,port:0}));
      studio.operationProgress=progress;
      const {exploreStudio}=await import('./candidate-explorations.mjs');
      result=await exploreStudio(studio,request.input);
    }
    await studio?.stop();studio=null;
    delete result.mcpImages;
    // Publication wins or cancellation wins at this small gate. A publication
    // already started is reported as completion_in_progress, never as stopped.
    const gate=await operations.update(id,current=>current.cancelRequested?current:{...current,phase:'publishing'});
    if(gate.cancelRequested)fail('E_OPERATION_CANCELLED','发布前收到取消');
    if(request.kind==='media'){
      const from=join(workspace,'assets'),to=join(request.projectDir,'assets');mkdirSync(to,{recursive:true});
      for(const name of readdirSync(from)){
        const source=join(from,name),target=join(to,name);if(!lstatSync(source).isFile())continue;
        if(existsSync(target)){if(sha256(readFileSync(target))!==sha256(readFileSync(source)))fail('E_OPERATION_RESOURCE_DRIFT',`同名资源字节不同，未覆盖：${name}`);}
        else copyFileSync(source,target,constants.COPYFILE_EXCL);
      }
    }
    writeOperationFile(join(directory,'result.json'),result);
    const geometry = result.report?.geometryAlignment;
    const resultSummary = {
      kind:request.kind,
      ...(geometry ? {
        importComplete:result.report.summary.importComplete,
        importLossCount:result.report.summary.importLossCount,
        geometryCompared:geometry.totalCompared,
        geometryCoverage:geometry.coverage,
      } : {}),
      validationPassed:result.report?.summary?.validationPassed ??
        (result.manifest ? result.manifest.interactionCompatibility?.fakeButtonsEmitted===0 : undefined),
      output:result.rpPath || result.output || result.outRpPath || result.outDir || null,
      reportPath:result.reportPath || result.manifestPath || null,
      contactSheet:result.contactSheet || null,
      candidates:result.candidates?.map(c=>({
        id:c.id,label:c.label,status:c.status,
        ...(c.error ? {error:{code:c.error.code,message:c.error.message?.slice(0,2000)}} : {}),
        designIntent:c.designIntent,
        frames:c.frames?.map(f=>({id:f.id,status:f.status,path:f.path})),
      })),
      mediaCount:result.results?.length,
    };
    await operations.update(id,current=>({...current,status:'succeeded',phase:'completed',completedAt:stamp(),resultSummary}));
  }catch(error){
    let detail={code:error.code||'E_OPERATION_FAILED',message:error.message,binding:request.binding};
    try{const {errorDiagnostic}=await import('./diagnostics.mjs');const {resolveDocumentScene}=await import('./scene-resolver.mjs');detail=errorDiagnostic(error,{store:{doc:request.doc},scene:resolveDocumentScene(request.doc)});}catch{}
    try{await operations.update(id,current=>terminal.has(current.status)?current:{...current,status:current.cancelRequested?'cancelling':'failed',phase:current.cancelRequested?'stopping':'failed',failedAt:stamp(),diagnostic:{...detail,stage:current.phase}});}catch{}
  }finally{try{await studio?.stop();}catch{}}
}

export async function watchOperationCancellation(directory,id){
  const request=read(join(directory,'request.json')),operations=new StudioOperations(request.projectDir);
  if(request.id!==id||operations.directory(id)!==resolve(directory))return;
  for(let i=0;i<50;i++){const state=await operations.reconcile(id);if(terminal.has(state.status))return;await sleep(100);}
}
