import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { launchChrome } from '../../studio/cdp.mjs';
import { readRp } from '../../scripts/rp-read.mjs';
import { projectHtml, saveSpec } from './projection.mjs';

const at=dirname(fileURLToPath(import.meta.url)), repo=resolve(at,'../..');
const output=process.argv[2]?resolve(process.argv[2]):mkdtempSync(join(tmpdir(),'creative-projection-'));
mkdirSync(output,{recursive:true});
const holdouts=[
  {id:'gate',viewport:{width:1240,height:846},button:'trial',returnButton:'reset',text:'level',
    first:'2.7',second:'1.8',show:'low-water',hide:'high-water',anchor:'guard-line',more:['gate-up','through-flow'],other:['gate-down']},
  {id:'record',viewport:{width:390,height:800},button:'ultraviolet',returnButton:'daylight',text:'illumination-mode',
    first:'自然光 / 表面磨痕',second:'紫外光 / 八点钟补胶',show:'uv-seam',hide:'day-scrape',anchor:'disc',more:['uv-guide'],other:[]},
];

async function pageWitness(page, c) {
  return page.evaluate(`(() => {
    const c=${JSON.stringify(c)};
    const read=key=>{
      const e=document.getElementById(key);const b=e.getBoundingClientRect();
      return {x:b.x,y:b.y,w:b.width,h:b.height,visible:getComputedStyle(e).visibility==='visible'};
    };
    return {status:document.getElementById(c.text).textContent,
      art:Object.fromEntries([c.show,c.hide,c.anchor,...c.more,...c.other].map(k=>[k,read(k)]))};
  })()`);
}
async function clickHtml(page, id) {
  const xy=await page.evaluate(`(() => {const r=document.getElementById(${JSON.stringify(id)}).getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  await page.send('Input.dispatchMouseEvent',{type:'mousePressed',...xy,button:'left',clickCount:1});
  await page.send('Input.dispatchMouseEvent',{type:'mouseReleased',...xy,button:'left',clickCount:1});
}
async function runOriginal(file, out, c){
  const chrome=await launchChrome({headless:true,...c.viewport,dpr:1});
  try{
    const page=await chrome.openPage(pathToFileURL(file).href);
    await page.evaluate('(async()=>{await document.fonts.ready;return true;})()');
    const snap=async stage=>{
      writeFileSync(join(out,'html-'+stage+'.png'),await page.screenshot({format:'png'}));
      return pageWitness(page,c);
    };
    const initial=await snap('initial');
    await clickHtml(page,c.button);
    const changed=await snap('changed');
    await clickHtml(page,c.returnButton);
    const returned=await snap('returned');
    assert.equal(initial.status,c.first);
    assert.equal(changed.status,c.second);
    assert.equal(returned.status,c.first);
    assert.deepEqual(changed.art[c.anchor],initial.art[c.anchor]);
    for(const [key,v] of [[c.show,true],[c.hide,false],...c.more.map(k=>[k,true]),...c.other.map(k=>[k,false])]){
      assert.equal(initial.art[key].visible,!v);
      assert.equal(changed.art[key].visible,v);
    }
    return {initial,changed,returned};
  }finally{await chrome.close();}
}

function nativeRead(rp){
  const bytes=readFileSync(rp);
  const read=readRp(bytes,{includeLayout:true,includeMasterWidgets:true,includeVectors:true,full:true});
  const widgets=[...read.pages.flatMap(p=>p.widgets),...read.containedWidgets];
  return {images:widgets.filter(w=>['Image','ImageBox'].includes(w.type)).length,
    nativeShapes:widgets.filter(w=>w.shape===300&&w.controlPoints?.length).map(w=>({
      name:w.name,guid:w.guid,x:w.x,y:w.y,w:w.w,h:w.h,curves:w.controlPoints.map(r=>r.length),firstNativeAnchor:w.controlPoints[0][0].Path,
    })),
    buttons:widgets.filter(w=>w.interactions?.some(e=>e.event==='OnClick')).map(w=>({name:w.name,
      actions:w.interactions.flatMap(e=>e.cases.flatMap(c=>c.actions.map(a=>a.rp1||{type:a.type})))})),
    readableText:widgets.filter(w=>w.text).length,
    titles:widgets.filter(w=>/gate-title|record-title/.test(w.name)).map(w=>({name:w.name,text:w.text,font:w.nativeLayout?.fontFamily})),
    measuredCopy:widgets.filter(w=>/_line_[1-9]/.test(w.name)).map(w=>({name:w.name,text:w.text,x:w.x,y:w.y})),
  };
}

async function pilot(c){
  const file=join(at,'holdout-'+c.id+'.html');
  const dir=join(output,c.id);
  mkdirSync(dir,{recursive:true});
  const original=await runOriginal(file,dir,c);
  const bounds=c.viewport;
  const client=new Client({name:'native-creative-projection-lab',version:'0.1'});
  await client.connect(new StdioClientTransport({command:process.execPath,args:[join(repo,'bin/mcp.mjs')],cwd:dir,env:{...process.env},stderr:'pipe'}));
  const call=async (name,args,allowedFailure=false)=>{
    const raw=await client.callTool({name,arguments:args},undefined,{timeout:180000});
    const r=raw.structuredContent??JSON.parse(raw.content.find(x=>x.type==='text').text);
    if(!allowedFailure&&(raw.isError||r.ok===false)) throw Error(JSON.stringify({name,error:r}).slice(0,3600));
    return r;
  };
  const verify=(name,rp,steps,negative=false)=>call('verify_prototype',{rp,engine:'studio-html',frame:'artboard',
    viewport:{...bounds,height:bounds.height+100},screenshot:join(dir,name+'.png'),timeoutMs:negative?2100:8000,steps},negative);
  const text=(value)=>({action:'expect',target:c.text,expect:{text:value}});
  const visibility=(target,visible)=>({action:'expect',target,expect:{visible}});
  const click=target=>({action:'click',target});
  const brief=readFileSync(join(at,'briefs',c.id+'.txt'),'utf8');
  const result={brief,original,control:null,projection:null,errors:[]};

  try{
    try{
      const legacy=await call('generate_prototype',{source:file,output:join(dir,'stock-html.rp'),
        fitCanvas:'viewport',verifyViewport:bounds,includeImage:false},true);
      const structure=legacy.status==='completed'?await call('rp_inspect',{view:'verify',path:legacy.output}):null;
      result.control={generation:legacy.status,diagnostic:legacy.status==='completed'?null:{code:legacy.code,message:legacy.message,diagnostics:legacy.diagnostics},
        htmlImport:legacy.htmlImport,structure:structure?.structure};
      if(legacy.status==='completed'){
        const controlReported=nativeRead(legacy.output);
        const init=await verify('stock-initial',legacy.output,[text(c.first)]);
        const after=await verify('stock-clicked',legacy.output,[click(c.button),text(c.second)]);
        Object.assign(result.control,{native:controlReported,
          verifiedInitial:{status:init.status,passed:init.passed,previewInput:init.previewInput},
          verifiedClick:{status:after.status,passed:after.passed,failed:after.failed,previewInput:after.previewInput,errors:after.errors}});
      }
    }catch(e){
      result.errors.push({arm:'stock html',message:e.message});
    }
    const projected=await projectHtml(file,bounds,dir);
    const stockSource=saveSpec(dir,'stock-measured-source',projected.legacySpec);
    try{
      const stockDir=join(dir,'stock-studio');
      const stock=await call('studio_open_project',{sourcePath:stockSource,projectDir:stockDir,port:0});
      try{
        const ctx=await call('studio_inspect',{url:stock.url,view:'context'});
        const rp=join(dir,'stock-measured.rp');
        await call('studio_export',{url:stock.url,baseRevision:ctx.appliedRevision,format:'rp',outRpPath:rp});
        const i=await verify('stock-measured-initial',rp,[text(c.first)]);
        const f=await verify('stock-measured-clicked',rp,[click(c.button),text(c.second)],true);
        result.stockMeasured={native:nativeRead(rp),initialPassed:i.passed,after:{status:f.status,passed:f.passed,failed:f.failed,errors:f.errors},
          structure:(await call('rp_inspect',{view:'verify',path:rp})).structure};
        assert.equal(result.stockMeasured.native.images,1);
        assert.equal(result.stockMeasured.native.nativeShapes.length,0);
        assert.equal(result.stockMeasured.native.buttons.length,0);
        assert.equal(i.verification.browserLoaded,true);
        assert.equal(f.verification.behaviorVerified,false);
      }finally{await call('studio_open_project',{action:'close',url:stock.url,projectDir:stockDir});}
    }catch(e){result.errors.push({arm:'stock HTML measured control',message:e.message});}
    const source=saveSpec(dir,'projected-source',projected.spec);
    const open=await call('studio_open_project',{sourcePath:source,projectDir:join(dir,'studio'),port:0});
    try{
      const ctx=await call('studio_inspect',{url:open.url,view:'context'});
      const planning=await call('studio_stage',{url:open.url,stage:'planning',brief,target:{pageId:'page_1'}});
      assert.equal(planning.referencePack,null);
      const target=join(dir,'projected.rp');
      const exp=await call('studio_export',{url:open.url,baseRevision:ctx.appliedRevision,format:'rp',outRpPath:target});
      const expected=projected.report.projected.length;
      const binary=nativeRead(target);
      const structure=(await call('rp_inspect',{view:'verify',path:target})).structure;
      result.projection={plannedFromBrief:planning.brief.task,sourceReport:projected.report,
        structure,exportRpThreeZeros:exp.threeZerosPassed,native:binary};
      assert.equal(binary.nativeShapes.length,expected,JSON.stringify(binary));
      assert.equal(binary.measuredCopy.length,projected.report.restoredCopy.length);
      assert.equal(binary.images,0,'Both test briefs are intended to be raster-free');
      assert.equal(binary.buttons.flatMap(b=>b.actions).length,projected.report.actions.length);
      assert.deepEqual(structure,{unparseable:0,danglingRefs:0,problems:0});
      // Initial/changed/returned variants are all derived from the same CSS/SVG
      // composition. The finishing tool did not rewrite the styling.
      const matrix=[
        ['native-initial',[text(c.first),visibility(c.hide,true),visibility(c.show,false),visibility(c.anchor,true)]],
        ['native-changed',[click(c.button),text(c.second),visibility(c.hide,false),visibility(c.show,true),
          ...c.more.map(k=>visibility(k,true)),...c.other.map(k=>visibility(k,false)),visibility(c.anchor,true)]],
        ['native-returned',[click(c.button),click(c.returnButton),text(c.first),visibility(c.show,false),visibility(c.hide,true)]],
      ];
      result.projection.browser=[];
      for (const [kind,steps] of matrix){
        const r=await verify(kind,target,steps);
        result.projection.browser.push({stage:kind,status:r.status,passed:r.passed,total:r.total,verification:r.verification,
          previewInput:r.previewInput,errors:r.errors});
      }
      assert(result.projection.browser.every(x=>x.passed===x.total&&x.verification.browserLoaded&&x.verification.behaviorVerified),
        JSON.stringify(result.projection.browser));
      const updated=await call('studio_command',{url:open.url,baseRevision:ctx.appliedRevision,idempotencyKey:'native-anchor-check',
        pageId:'page_1',commands:[{type:'editPath',nodeId:c.anchor,operation:'move-point',subpathIndex:0,pointIndex:0,dx:3,dy:1}]});
      const inReview=join(dir,'edited-native-proof.rp');
      await call('studio_export',{url:open.url,baseRevision:updated.appliedRevision,format:'rp',outRpPath:inReview});
      const before=binary.nativeShapes.find(w=>w.name.endsWith(c.anchor));
      const after=nativeRead(inReview).nativeShapes.find(w=>w.name.endsWith(c.anchor));
      assert(before&&after);
      assert.notDeepEqual(before.firstNativeAnchor,after.firstNativeAnchor);
      result.projection.editedAnchor={id:c.anchor,before:before.firstNativeAnchor,after:after.firstNativeAnchor,
        nativeShapeBefore:300,nativeShapeAfter:300};

    } finally {
      await call('studio_open_project',{action:'close',url:open.url,projectDir:join(dir,'studio')});
    }
  } catch(e) {
    result.errors.push({arm:'projection',message:e.message});
    process.exitCode=1;
  } finally {
    await client.close();
    writeFileSync(join(dir,'outcome.json'),JSON.stringify(result,null,2)+'\n');
    console.log(JSON.stringify({case:c.id,
      control:result.control&&{generation:result.control.generation,images:result.control.native?.images,
        points:result.control.native?.nativeShapes.length,click:result.control.verifiedClick?.status},
      stockMeasured:result.stockMeasured&&{images:result.stockMeasured.native.images,click:result.stockMeasured.after.status},
      projected:result.projection&&{vectors:result.projection.native.nativeShapes.length,
        actions:result.projection.native.buttons.flatMap(b=>b.actions).length,
        steps:result.projection.browser?.reduce((sum,r)=>sum+r.passed,0)},errors:result.errors}));
  }
}
for(const c of holdouts) await pilot(c);
