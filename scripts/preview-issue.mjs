import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { createReadStream, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, extname, join, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { exportPrototype, verifyOfficialPreview } from './authoring-workflow.mjs';
import { assertNotProtected } from './engine.mjs';
import { nativeWidgetIdentities, readNativeWidgetMap } from './native-widget-identity.mjs';
import { readRp } from './rp-read.mjs';
import { decodeAxureData } from './official-interactions.mjs';

const client = readFileSync(new URL('./preview-issue-client.mjs', import.meta.url));
const mime = {'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.json':'application/json',
  '.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg',
  '.gif':'image/gif','.webp':'image/webp','.woff':'font/woff','.woff2':'font/woff2','.ico':'image/x-icon'};
const version = 1;
const digest = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const asJson = x => JSON.stringify(x).replaceAll('<','\\u003c');
const captureRoute = '/__zee_preview_issue_client.mjs';
const guidPattern = /^[0-9a-f]{32}$/i;

function pagesIn(html) {
  const nodes = decodeAxureData(readFileSync(join(html,'data','document.js'),'utf8')).sitemap?.rootNodes ?? [];
  const pages=[];
  function visit(list) {
    for (const n of list) {
      const file = typeof n.url==='string' ? decodeURIComponent(n.url) : '';
      if (/^[^/\\?#]+\.html$/i.test(file) && typeof n.pageName==='string') pages.push({file,name:n.pageName,id:n.id});
      if (Array.isArray(n.children)) visit(n.children);
    }
  }
  visit(nodes);
  return pages;
}

export async function startIssuePreview({ rp, page }={}) {
  if (!rp) throw new Error('需要提供 .rp 文件路径。');
  const source = realpathSync(resolve(rp));
  assertNotProtected(source);
  const sourceHash = digest(source);
  const work = mkdtempSync(join(tmpdir(),'zee-issue-preview-'));
  const serverCleanup = () => rmSync(work,{ recursive:true,force:true });
  try {
    const exp=await exportPrototype({rp:source,output:join(work,'html'),cwd:dirname(source)});
    if (exp.status!=='completed') throw new Error(exp.diagnostics?.[0]?.message ?? 'Axure HTML 导出失败。');
    if (digest(source)!==sourceHash) throw new Error('导出期间源文件发生变化，请重试。');
    const html=realpathSync(exp.output), pages=pagesIn(html); if (!pages.length) throw new Error('导出文件没有可录制的页面。');
    const choices=page===undefined ? [pages[0]] : pages.filter(p=>p.id===page||p.name===page);
    if (choices.length!==1) throw new Error(`页面必须唯一。可用：${pages.map(p=>p.name).join('、')}`);
    const {widgets}=readNativeWidgetMap(source);
    const publicWidgets=widgets.filter(w=>w.officialId&&guidPattern.test(w.guid)).map(w=>({
      officialId:w.officialId,guid:w.guid,label:w.name||undefined,record:w.record,widgetId:w.id,
      ...(w.container?.length?{container:w.container}:{}),
    }));
    const byFile=new Map(pages.map(p=>[p.file,p]));
    const server=createServer((req,res)=>{
      try {
        const localHost=`127.0.0.1:${server.address()?.port}`;
        if (req.headers.host!==localHost || !['GET','HEAD'].includes(req.method)) return res.writeHead(403).end();
        res.setHeader('Cache-Control','no-store');
        res.setHeader('Referrer-Policy','no-referrer');
        res.setHeader('X-Content-Type-Options','nosniff');
        const path=decodeURIComponent(new URL(req.url,'http://127.0.0.1').pathname);
        if(path===captureRoute) {
          res.setHeader('Content-Type','text/javascript; charset=utf-8');
          return res.end(req.method==='HEAD'?undefined:client);
        }
        const relative=path==='/' ? choices[0].file : path.replace(/^\/+/,''), full=realpathSync(resolve(html,relative));
        if (!full.startsWith(html+sep)||!statSync(full).isFile()) return res.writeHead(404).end();
        res.setHeader('Content-Type',mime[extname(full).toLowerCase()]??'application/octet-stream');
        if(req.method==='HEAD') return res.end();
        const here=byFile.get(relative);
        if(!here) return createReadStream(full).on('error',()=>res.destroy()).pipe(res);
        const config={version,project:basename(source),sourceHash,page:here.name,pageId:here.id,widgets:publicWidgets};
        const overlay=`<script id="zee-issue-config" type="application/json">${asJson(config)}</script><script type="module" src="${captureRoute}"></script>`;
        const body=readFileSync(full,'utf8');
        return res.end(body.replace(/<\/body\s*>/i,tag=>overlay+tag));
      }catch{ return res.writeHead(404).end(); }
    });
    await new Promise((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',ok);});
    const close=()=>new Promise(ok=>{server.close(()=>{serverCleanup();ok();});server.closeAllConnections?.();});
    return {url:`http://127.0.0.1:${server.address().port}/`,page:choices[0].name,close};
  } catch(error){ serverCleanup();throw error; }
}

export function replayInput(capture,rp,{against}={}) {
  if (capture?.format!=='zee-rp-preview-issue'||capture.version!==version) throw new Error('不是支持的预览记录格式。');
  if (!rp) throw new Error('需要提供原始 .rp 文件。');
  const source=realpathSync(resolve(rp));assertNotProtected(source);
  if (digest(source)!==capture.sourceHash) throw new Error('这不是录制时的 .rp 版本。为避免复现错文件，已停止。');
  if (capture.warnings?.length) throw new Error('记录有未捕获操作，不能当作完整回放：'+capture.warnings.join('；'));
  const steps=capture.replay?.steps;
  if (typeof capture.replay?.page!=='string'||!Array.isArray(steps)||!steps.some(s=>s?.action==='click')||steps.length>200) throw new Error('没有可复现的点击路径。');
  const replaySteps=steps.map(step=>{
    if (step?.action==='click' && guidPattern.test(step.target?.guid??'') &&
        (step.rowIndex===undefined||(Number.isInteger(step.rowIndex)&&step.rowIndex>=0&&step.rowIndex<10000)))
      return {action:'click',target:{guid:step.target.guid},...(step.rowIndex===undefined?{}:{rowIndex:step.rowIndex})};
    if (step?.action==='expect' && typeof step.expect?.page==='string' && step.expect.page.length<=256)
      return {action:'expect',expect:{page:step.expect.page}};
    if (step?.action==='wait'&&Number.isInteger(step.ms)&&step.ms>=0&&step.ms<=1500) return {action:'wait',ms:step.ms};
    throw new Error('记录包含首版回放不支持的步骤。');
  });
  let inputRp=source;
  if(against){
    inputRp=realpathSync(resolve(against));assertNotProtected(inputRp);
    const original=readRp(readFileSync(source)), candidate=readRp(readFileSync(inputRp));
    if(candidate.version!==original.version) throw new Error('改稿副本的 Axure 格式版本不同，不能直接对照回放。');
    const guids=new Set(nativeWidgetIdentities(candidate).map(w=>w.guid));
    if(replaySteps.some(s=>s.action==='click'&&!guids.has(s.target.guid))) throw new Error('改稿副本缺少录制时的目标控件，已停止。');
    const pages=[capture.replay.page,...replaySteps.filter(s=>s.action==='expect').map(s=>s.expect.page)];
    if(pages.some(name=>candidate.pages.filter(p=>p.name===name).length!==1)) throw new Error('改稿副本缺少唯一对应的页面，已停止。');
  }
  const input={rp:inputRp,engine:'official',page:capture.replay.page,steps:replaySteps};
  const {width,height}=capture.replay.viewport??{};
  if(Number.isInteger(width)&&Number.isInteger(height)&&width>=320&&width<=2560&&height>=320&&height<=1440) input.viewport={width,height};
  return input;
}

export async function runIssueCli(argv) {
  if(argv[0]==='record'&&argv[1]&&(argv.length===2||(argv.length===4&&argv[2]==='--page'&&argv[3]))) {
    const session=await startIssuePreview({rp:argv[1],page:argv[3]});
    console.log(`在浏览器打开 ${session.url} （${session.page}）；按 Ctrl+C 结束。`);
    await new Promise((ok,fail)=>{
      const stop=()=>{process.off('SIGINT',stop);process.off('SIGTERM',stop);session.close().then(ok,fail);};
      process.once('SIGINT',stop);
      process.once('SIGTERM',stop);
    });
    return;
  }
  if(argv[0]==='replay'&&argv[1]&&argv[2]&&(argv.length===3||(argv.length===5&&argv[3]==='--against'&&argv[4]))) {
    const record=realpathSync(resolve(argv[2]));assertNotProtected(record);
    if(statSync(record).size>1024*1024) throw new Error('录制文件超出大小限制。');
    const input=replayInput(JSON.parse(readFileSync(record,'utf8')),argv[1],{against:argv[4]});
    const cwd=mkdtempSync(join(tmpdir(),'zee-issue-replay-')), proofDirectory=join(cwd,'proof');
    const result=await verifyOfficialPreview({...input,cwd,proofDirectory});
    console.log(JSON.stringify({status:result.status,engine:result.engine,passed:result.passed,total:result.total,
      diagnostics:result.diagnostics,proofDirectory,scope:'重放操作与页面路径；不自动判定文字描述的问题已修复。'},null,2));
    if(result.status!=='completed'||result.passed!==result.total) process.exitCode=1;
    return;
  }
  console.log('zee-rp preview-issue record <file.rp> [--page <页面名>]\nzee-rp preview-issue replay <file.rp> <zee-rp-issue.json> [--against <改稿副本.rp>]');
  if(argv.length&&argv[0]!=='--help'&&argv[0]!=='-h') process.exitCode=2;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)) runIssueCli(process.argv.slice(2)).catch(e=>{console.error(e.message);process.exitCode=1;});
