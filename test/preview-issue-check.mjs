import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { replayInput, startIssuePreview } from '../scripts/preview-issue.mjs';
import { verifyOfficialPreview } from '../scripts/authoring-workflow.mjs';
import { launchChrome } from '../studio/cdp.mjs';

test('replay pins source content, rejects incomplete paths, and only forwards safe step fields', () => {
  const dir=mkdtempSync(join(tmpdir(),'zee-issue-unit-'));
  try{
    const rp=join(dir,'a.rp'), changed=join(dir,'b.rp');writeFileSync(rp,'same');writeFileSync(changed,'different');
    const sourceHash=createHash('sha256').update('same').digest('hex');
    const guid='a'.repeat(32);
    const capture={format:'zee-rp-preview-issue',version:1,sourceHash,note:'not replay input',warnings:[],replay:{page:'Test',steps:[
      {action:'click',target:{guid},page:'ignored'},{action:'expect',expect:{page:'Target',visualBaseline:'/tmp/extra',saveBaselineIfMissing:true}}]}};
    const result=replayInput(capture,rp);assert.deepEqual(result.steps,[{action:'click',target:{guid}},{action:'expect',expect:{page:'Target'}}]);
    assert.equal(result.note,undefined);
    assert.throws(()=>replayInput(capture,changed),/不是录制时的/);
    assert.throws(()=>replayInput({...capture,warnings:['私密输入未记录']},rp),/未捕获操作/);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

const source=process.env.ZEE_PREVIEW_ISSUE_FIXTURE;
const starter=process.env.ZEE_PREVIEW_ISSUE_STARTER;
const revised=process.env.ZEE_PREVIEW_ISSUE_REVISED;
const digest=p=>createHash('sha256').update(readFileSync(p)).digest('hex');
const shadowExpr=id=>'document.querySelector("#zee-rp-preview-issue").shadowRoot.getElementById('+JSON.stringify(id)+')';
async function clickAt(page,expression) {
  const point=await page.evaluate(`(()=>{const n=(${expression});if(!n)return null;const r=n.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
  assert.ok(point,'missing click target');
  for(const type of ['mousePressed','mouseReleased'])await page.send('Input.dispatchMouseEvent',{type,...point,button:'left',clickCount:1});
}
async function captureIssue(rp, pageName, work){
  const session=await startIssuePreview({rp,page:pageName});
  const browser=await launchChrome({width:1280,height:900,dpr:1});
  const page=await browser.openPage(session.url);
  try{
    await page.send('Page.setDownloadBehavior',{behavior:'allow',downloadPath:work});
    await page.waitForFunction('!!document.querySelector("#zee-rp-preview-issue") && !!window.$axure?.internal',12000);
    await clickAt(page,shadowExpr('launcher'));await clickAt(page,shadowExpr('start'));
    return {session,browser,page,close:async()=>{await browser.close();await session.close();}};
  }catch(e){await browser.close();await session.close();throw e;}
}
async function finishIssue(page, work, problem){
  await clickAt(page,shadowExpr('launcher'));await clickAt(page,shadowExpr('stop'));
  await clickAt(page,shadowExpr('note'));await page.send('Input.insertText',{text:problem});
  await page.evaluate(`Object.defineProperty(navigator, 'clipboard', {configurable:true,value:{writeText:async (s)=>{window.__issueCopied=s;}}})`);
  await clickAt(page,shadowExpr('copy'));
  assert.match(await page.evaluate('window.__issueCopied'),/zee-rp-preview-issue/);
  await clickAt(page,shadowExpr('download'));
  const out=join(work,'zee-rp-issue.json');
  const until=Date.now()+7000;
  while(!existsSync(out)&&Date.now()<until)await new Promise(r=>setTimeout(r,50));
  assert.ok(existsSync(out),'recorder should download a JSON');
  const context=JSON.parse(readFileSync(out,'utf8'));assert.equal(context.note,problem);
  return context;
}
test('RP11 preview records actual clicks, hands them to AI and replays on the same project', {skip:!source,timeout:150000},async()=>{
  const work=mkdtempSync(join(tmpdir(),'zee-issue-e2e-')), original=digest(source);
  let s;
  try{
    s=await captureIssue(source,'Steps 5-6',work);
    const {page}=s;
    const label=(l)=>'document.querySelector('+JSON.stringify('[data-label="'+l+'"]')+')';
    for(const name of ['NextArrow','PrevArrow','FilterButton']) await clickAt(page,label(name));
    const c=await finishIssue(page,work,'点筛选后列表没有缩小');
    assert.deepEqual(c.events.filter(e=>e.kind==='click').map(e=>e.target.label),['NextArrow','PrevArrow','FilterButton']);
    assert.equal(c.lastClicked.guid,'5ad4709960bc8040bb644e45a0a9762b');
    assert.equal(c.current.page,'Steps 5-6');assert.equal(c.sourceHash,original);assert.deepEqual(c.warnings,[]);
    const r=await verifyOfficialPreview({...replayInput(c,source),cwd:work,proofDirectory:join(work,'replay-proof')});
    assert.equal(r.status,'completed',JSON.stringify(r.diagnostics));assert.equal(r.passed,r.total);assert.ok(r.passed>=3);
    if(revised){
      const q=await verifyOfficialPreview({...replayInput(c,source,{against:revised}),cwd:work,proofDirectory:join(work,'revised-proof')});
      assert.equal(q.status,'completed',JSON.stringify(q.diagnostics));assert.equal(q.passed,q.total);
    }
    assert.equal(digest(source),original);
  }finally{await s?.close();rmSync(work,{recursive:true,force:true});}
});
test('cross-page capture retains both page IDs and the native widget GUID', {skip:!starter,timeout:150000}, async()=>{
  const work=mkdtempSync(join(tmpdir(),'zee-issue-cross-'));let s;
  try{
    s=await captureIssue(starter,'Starters overview',work);const {page}=s;
    await clickAt(page,'[...document.querySelectorAll("#base [id$=_text]")].find(n=>n.innerText.trim().startsWith("Concepts"))');
    await page.waitForFunction('!!document.querySelector("#zee-issue-config") && JSON.parse(document.querySelector("#zee-issue-config").textContent).page==="Concepts"',15000);
    const c=await finishIssue(page,work,'检查跳转后页面');
    assert.deepEqual(c.events.filter(e=>e.kind==='page').map(e=>e.page),['Starters overview','Concepts']);
    assert.equal(c.events.find(e=>e.kind==='click').target.guid,'974bdec63521e24fb827b45713ccc85a');
    assert.equal(c.current.page,'Concepts');
    const r=await verifyOfficialPreview({...replayInput(c,starter),cwd:work,proofDirectory:join(work,'replay-proof')});
    assert.equal(r.status,'completed',JSON.stringify(r.diagnostics));assert.equal(r.passed,r.total);assert.equal(r.passed,2);
  }finally{await s?.close();rmSync(work,{recursive:true,force:true});}
});

test('typed values are excluded from capture and an incomplete capture is not replayable', {skip:!source,timeout:120000},async()=>{
  const work=mkdtempSync(join(tmpdir(),'zee-issue-private-'));let s;
  try{
    s=await captureIssue(source,'Steps 5-6',work);const {page}=s;
    await clickAt(page,`document.querySelector('[data-label="NextArrow"]')`);
    await page.evaluate(`(()=>{const i=document.createElement('input');i.id='proof-private-input';i.type='password';i.style='position:fixed;left:12px;top:12px;width:120px;z-index:99999';document.body.append(i)})()`);
    await clickAt(page,'document.querySelector("#proof-private-input")');
    await page.send('Input.insertText',{text:'private-proof-value-not-for-export'});
    const c=await finishIssue(page,work,'这里只是测试录制边界');
    assert.ok(c.warnings.some(w=>w.includes('保护隐私')));
    assert.ok(!JSON.stringify(c).includes('private-proof-value-not-for-export'));
    assert.ok(!(await page.evaluate('window.__issueCopied')).includes('private-proof-value-not-for-export'));
    assert.throws(()=>replayInput(c,source),/未捕获操作/);
  }finally{await s?.close();rmSync(work,{recursive:true,force:true});}
});
