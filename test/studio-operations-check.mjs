import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync,readFileSync,writeFileSync,existsSync,mkdirSync,copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { StudioOperations, parseWindowsProcessRows, queryWindowsProcesses } from '../studio/operations.mjs';
import { startStudioServer } from '../studio/server.mjs';
import { StudioPersistence } from '../studio/persistence.mjs';
import { studioTools } from '../studio/mcp-adapter.mjs';
import { validateInput } from '../studio/schema-validation.mjs';
import { getReferencePack } from '../studio/reference-packs.mjs';
import { sha256 } from '../studio/document.mjs';
import {nativeTemplateSkipReason} from './host-capabilities.mjs';
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function until(check,timeout=30000){const deadline=Date.now()+timeout;while(Date.now()<deadline){const value=await check();if(value)return value;await delay(30);}throw new Error('operation condition timeout');}
function remainingOperationProcesses(state){
  if(process.platform==='win32')return parseWindowsProcessRows(queryWindowsProcesses(),state).members;
  return spawnSync('ps',['-axo','pid=,pgid=,stat=,command='],{encoding:'utf8'}).stdout.split('\n').filter(line=>new RegExp('^\\s*\\d+\\s+'+state.pid+'\\s+(?!Z)').test(line));
}
function readProcessCommand(pid){
  if(process.platform==='win32'){
    for(const line of queryWindowsProcesses().split(/\r?\n/)){
      const t1=line.indexOf('\t'),t2=t1>0?line.indexOf('\t',t1+1):-1;
      if(t2>t1&&Number(line.slice(0,t1).trim())===pid)return line.slice(t2+1);
    }
    return '';
  }
  return spawnSync('ps',['-p',String(pid),'-o','command='],{encoding:'utf8'}).stdout;
}
function forceKillOperationTree(pid){
  if(process.platform==='win32')spawnSync('taskkill.exe',['/PID',String(pid),'/T','/F'],{encoding:'utf8',timeout:5000,windowsHide:true});
  else process.kill(-pid,'SIGKILL');
}
function project(t){const dir=mkdtempSync(join(tmpdir(),'studio-operation-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));const persistence=new StudioPersistence(dir);const {store}=persistence.initOrLoad();const applied=store.applyTransaction({baseRevision:store.appliedRevision,idempotencyKey:'seed',commands:[{type:'addNode',node:{type:'label',id:'word',text:'serendipity',w:260,h:60,fontSize:30}},{type:'addNode',node:{type:'label',id:'answer',text:'意外的发现',w:260,h:40,visible:false}},{type:'addNode',node:{type:'button',id:'reveal',text:'揭示',w:260,h:48,on:{click:[{type:'show',target:'answer'}]}}}]});assert(applied.ok,JSON.stringify(applied));persistence.persistTransaction(store,store.history.at(-1));return {dir,persistence,store,operations:new StudioOperations(dir)};}

test('async export is durable across service close, identity replay, stale source and process reopen',{timeout:60000,skip:nativeTemplateSkipReason()},async t=>{
 const {dir,store,operations}=project(t);let {studio}=await startStudioServer({projectDir:dir,port:0});const hash=store.doc.contentHash;
 const input={async:true,requestKey:'export-once',baseRevision:store.appliedRevision};
 const first=await(await fetch(studio.url+'/api/export-rp',{method:'POST',body:JSON.stringify(input)})).json();assert(first.ok,JSON.stringify(first));assert(first.id);assert.equal(first.documentChanged,false);await studio.stop();
 const duplicate=await operations.start('export-rp',input,store.doc);assert.equal(duplicate.id,first.id);assert(duplicate.replayed);
 await assert.rejects(()=>operations.start('export-rp',{...input,baseRevision:input.baseRevision+1},store.doc),{code:'E_OPERATION_KEY_REUSED'});
 const completed=await until(async()=>{const x=await new StudioOperations(dir).get({requestKey:'export-once',includeResult:true});if(['failed','interrupted'].includes(x.status))throw new Error(JSON.stringify(x));return x.status==='succeeded'&&x;});
 assert.equal(completed.result.report.summary.threeZerosPassed,true);assert(existsSync(completed.result.outRpPath));assert.equal(new StudioPersistence(dir).initOrLoad().store.doc.contentHash,hash);
 const changed=store.applyTransaction({baseRevision:store.appliedRevision,idempotencyKey:'human-next',commands:[{type:'setText',nodeId:'word',text:'Human copy'}]});assert(changed.ok);new StudioPersistence(dir).persistTransaction(store,store.history.at(-1));
 const old=await new StudioOperations(dir).get({id:first.id,includeResult:true});assert.equal(old.sourceApplicability,'stale-or-unavailable');assert.equal(old.binding.contentHash,hash);
 const listed=await operations.list();assert.equal(listed.operations.length,1);assert.equal(listed.operations[0].resultSummary.output,completed.result.outRpPath);assert.equal((await operations.cancel({id:first.id})).cancellation.accepted,false);
});

test('actual browser operation cancels quickly, confirms process exit and never changes the design',{timeout:60000},async t=>{
 const {dir,store,operations}=project(t),hash=store.doc.contentHash;
 const input={async:true,requestKey:'cancel-browser',baseRevision:store.appliedRevision,pageId:'home',candidates:[{id:'one',commands:[{type:'setProperties',nodeId:'word',properties:{fontSize:32}}]}],states:[{id:'many-clicks',steps:Array.from({length:30},()=>({action:'click',target:'reveal',expect:{visible:{answer:true}}}))}]};
 const job=await operations.start('explore',input,store.doc);
 await until(async()=>{const s=await operations.get({id:job.id,includeResult:true});if(['failed','interrupted','succeeded'].includes(s.status))throw new Error(JSON.stringify(s));return s.phase==='checking-state';});
 const before=Date.now(),cancelled=await operations.cancel({id:job.id});assert(Date.now()-before<1000);assert(cancelled.cancellation.accepted);assert(cancelled.cancelRequested);
 const stopped=await until(async()=>{const s=await new StudioOperations(dir).get({id:job.id});return s.status==='cancelled'&&s;});assert(stopped.stopConfirmed);assert(!existsSync(join(stopped.directory,'result.json')));assert.equal(new StudioPersistence(dir).initOrLoad().store.doc.contentHash,hash);
 const state=JSON.parse(readFileSync(join(stopped.directory,'state.json')));assert.deepEqual(remainingOperationProcesses(state),[]);
 assert.equal((await operations.cancel({requestKey:input.requestKey})).cancellation.accepted,false);
});

test('request contracts reject stale versions and changed resources before starting or overwriting',{timeout:10000},async t=>{
 const {dir,store,operations}=project(t);await assert.rejects(()=>operations.start('export-rp',{async:true,requestKey:'old',baseRevision:1},store.doc),{code:'E_OPERATION_STALE'});
 await assert.rejects(()=>operations.start('export-rp',{async:true,requestKey:'custom',baseRevision:store.doc.revision,outRpPath:join(dir,'existing.rp')},store.doc),{code:'E_OPERATION_OUTPUT'});
 assert.equal((await operations.list()).total,0);
 const tool=studioTools.find(x=>x.name==='studio_export');validateInput(tool.inputSchema,{format:'rp',async:true,requestKey:'a',baseRevision:2});assert.throws(()=>validateInput(tool.inputSchema,{format:'rp',async:true,requestKey:7}));
 await assert.rejects(()=>operations.get({requestKey:'not-started'}),{code:'E_OPERATION_NOT_FOUND'});
 const png=readFileSync(getReferencePack('daily-margin-mobile').previewPath);mkdirSync(join(dir,'assets'),{recursive:true});const image=join(dir,'assets','source.png');copyFileSync(getReferencePack('daily-margin-mobile').previewPath,image);
 const registered=store.applyTransaction({baseRevision:store.appliedRevision,idempotencyKey:'asset',commands:[{type:'registerAsset',asset:{relativePath:'assets/source.png',sha256:sha256(png),width:png.readUInt32BE(16),height:png.readUInt32BE(20)}}]});assert(registered.ok);new StudioPersistence(dir).persistTransaction(store,store.history.at(-1));
 const altered=Buffer.from(png);altered[altered.length-1]^=1;writeFileSync(image,altered);
 await assert.rejects(()=>operations.start('export-rp',{async:true,requestKey:'bad-bytes',baseRevision:store.appliedRevision},store.doc),{code:'E_OPERATION_RESOURCE_DRIFT'});assert.equal((await operations.list()).total,0);
});

test('completed media stays uncommitted until registered in one source transaction',{timeout:30000},async t=>{
 const {dir,store,operations}=project(t),hash=store.doc.contentHash;
 const {studio}=await startStudioServer({projectDir:dir,port:0});t.after(()=>studio.stop());
 const source=getReferencePack('daily-margin-mobile').previewPath;
 const job=await(await fetch(studio.url+'/api/media/prepare',{method:'POST',body:JSON.stringify({async:true,requestKey:'media-once',baseRevision:store.appliedRevision,sourcePath:source,crops:[{w:160,h:120,scale:1}]})})).json();assert(job.ok,JSON.stringify(job));
 const completed=await until(async()=>{const s=await operations.get({id:job.id,includeResult:true});if(['failed','interrupted'].includes(s.status))throw new Error(JSON.stringify(s));return s.status==='succeeded'&&s;});
 assert.equal(studio.store.doc.contentHash,hash);const media=completed.result.results[0];assert(existsSync(join(dir,media.src)));assert(existsSync(join(dir,completed.result.originalPath)));
 const applied=await(await fetch(studio.url+'/api/commands',{method:'POST',body:JSON.stringify({baseRevision:store.appliedRevision,idempotencyKey:'mount-media',commands:[media.registerCommand,{type:'addNode',node:{type:'image',id:'photo',src:media.src,w:160,h:120}}]})})).json();assert(applied.ok,JSON.stringify(applied));
 const stale=await operations.get({id:job.id,includeResult:true});assert.equal(stale.sourceApplicability,'stale-or-unavailable');assert.equal(stale.result.results[0].registerCommand,undefined);
});

test('abrupt worker interruption is durable and replay never launches a second worker',{timeout:30000},async t=>{
 const {dir,store,operations}=project(t),hash=store.doc.contentHash;
 const args={async:true,requestKey:'interrupted',baseRevision:store.appliedRevision,pageId:'home',candidates:[{id:'one',commands:[{type:'setProperties',nodeId:'word',properties:{fontSize:31}}]}]};
 const job=await operations.start('explore',args,store.doc);
 await until(async()=>{const s=await operations.get({id:job.id});return s.status==='running'&&s;});
 const internal=JSON.parse(readFileSync(join(job.directory,'state.json')));const command=readProcessCommand(internal.pid);assert(command.toLowerCase().includes(job.directory.toLowerCase())&&command.toLowerCase().includes(job.id.toLowerCase()));forceKillOperationTree(internal.pid);
 const interrupted=await until(async()=>{const s=await new StudioOperations(dir).get({requestKey:args.requestKey});return s.status==='interrupted'&&s;});assert.equal(interrupted.diagnostic.code,'E_OPERATION_INTERRUPTED');
 const retry=await operations.start('explore',args,store.doc);assert.equal(retry.id,job.id);assert.equal(retry.status,'interrupted');assert(retry.replayed);assert.equal((await operations.list()).total,1);assert.equal(new StudioPersistence(dir).initOrLoad().store.doc.contentHash,hash);
});

test('Windows process-tree parser collects descendants, isolates orphaned helpers, and rejects reused PIDs',()=>{
 const state={pid:4200,id:'op_1234',directory:'C:\\Users\\Demo\\AppData\\Local\\Temp\\studio\\.studio-operations\\op_1234'};
 const worker='C:\\repo\\studio\\operation-worker.mjs';
 const activeRows=[
  '100\t4\tSystem',
  `4200\t900\t"C:\\Program Files\\nodejs\\node.exe" "${worker}" "${state.directory}" ${state.id}`,
  '4201\t4200\t"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" --headless',
  '4202\t4201\t"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" --type=renderer',
  `4203\t1\t"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" --user-data-dir="${state.directory}\\tmp\\cdp"`,
  '9999\t900\t"C:\\Windows\\notepad.exe"',
 ].join('\r\n');
 const active=parseWindowsProcessRows(activeRows,state,worker);
 assert.equal(active.verified,true);
 assert.deepEqual(active.members.map(m=>m.pid),[4200,4201,4202,4203]);

 const orphanedRows=[
  `4203\t4200\t"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" --user-data-dir="${state.directory}\\tmp\\cdp"`,
  '9999\t900\t"C:\\Windows\\notepad.exe"',
 ].join('\n');
 const orphan=parseWindowsProcessRows(orphanedRows,state,worker);
 assert.equal(orphan.verified,true);
 assert.deepEqual(orphan.members.map(m=>m.pid),[4203]);

 const reusedRows=[
  '4200\t900\t"C:\\Windows\\System32\\notepad.exe"',
  `4203\t4200\t"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" --user-data-dir="${state.directory}\\tmp\\cdp"`,
 ].join('\n');
 const reused=parseWindowsProcessRows(reusedRows,state,worker);
 assert.equal(reused.verified,false);
 assert.ok(reused.members.some(m=>m.pid===4200));
});
