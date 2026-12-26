import test from 'node:test';
import assert from 'node:assert/strict';
import {createPreviewRequestQueue,resolvePreviewHit} from '../studio/web/src/preview-controls.mjs';
import {StudioServer} from '../studio/server.mjs';

test('runtime hit resolves the actual second repeater row and refuses unknown scoped hits',()=>{
 const first={id:'field',scopedId:'page/rep/row1/field'},second={id:'field',scopedId:'page/rep/row2/field'};
 const page={nodes:[first,second]};
 assert.equal(resolvePreviewHit(page,{nodeId:'field',scopedId:second.scopedId}),second);
 assert.equal(resolvePreviewHit(page,{nodeId:'field',scopedId:'unknown'}),undefined);
 assert.equal(resolvePreviewHit(page,{nodeId:'field'}),undefined);
});
test('serialized preview requests skip queued stale row edits and order exit before next reset',async()=>{
 const enqueue=createPreviewRequestQueue(); let generation=1, release;const trace=[];
 const active=enqueue(async()=>{trace.push('input1');await new Promise(r=>release=r);return 'old'},()=>generation===1);
 await Promise.resolve();
 const stale=enqueue(()=>trace.push('stale input'),()=>generation===1);
 generation=2;
 const exit=enqueue(()=>trace.push('exit'),()=>true);
 generation=3;
 const reset=enqueue(()=>trace.push('reset3'),()=>generation===3);
 release();
 await Promise.all([active,stale,exit,reset]);
 assert.deepEqual(trace,['input1','exit','reset3']);
 await assert.rejects(enqueue(()=>Promise.reject(new Error('failure')),()=>true));
 assert.equal(await enqueue(()=>42,()=>true),42);
});
function response(){
 return {status:null,headers:null,body:null,writeHead(code,headers){this.status=code;this.headers=headers;},end(body){this.body=body;}};
}
test('download GET uses exact immutable per-export receipt and never generates output',async()=>{
 const studio=Object.create(StudioServer.prototype);
 studio.exportRp=()=>assert.fail('GET must never export');
 studio.exportCode=()=>assert.fail('GET must never export');
 const source=Buffer.from('first');
 const first=studio.rememberDownload('rp','first.rp',source);
 source.fill(0);
 const second=studio.rememberDownload('rp','second.rp',Buffer.from('second'));
 const code=studio.rememberDownload('code','bundle.zip',Buffer.from('archive'));
 const get=async(url,kind='rp')=>{const res=response();await studio[kind==='rp'?'routeGetExportRpDownload':'routeGetExportCodeDownload']({},res,{parsedUrl:new URL(url,'http://localhost')});return res;};
 assert.equal((await get(first)).body.toString(),'first');
 assert.equal((await get(second)).body.toString(),'second');
 assert.equal((await get(code,'code')).body.toString(),'archive');
 assert.equal((await get(code)).status,404);
 assert.equal((await get('/api/export-rp/download?fresh=1')).status,404);
 assert.equal((await get('/api/export-code/download','code')).status,404);
});

// This is a separate anonymous project and a real headless browser, not an existing user session.
test('V2 actual canvas second repeater row input does not edit first row',async t=>{
 const {mkdtempSync,rmSync,writeFileSync}=await import('node:fs');
 const {tmpdir}=await import('node:os');const {join}=await import('node:path');
 const {startStudioServer}=await import('../studio/server.mjs');const {launchChrome}=await import('../studio/cdp.mjs');
 const dir=mkdtempSync(join(tmpdir(),'zee-v2-row-hit-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const root={type:'box',id:'root',layout:'stack',w:540,h:390,children:[{id:'list',type:'repeater',x:30,y:50,w:430,h:220,dataset:'samples',key:'slug',rowHeight:92,rowGap:8,
 template:{type:'box',id:'line',layout:'stack',w:430,h:92,children:[{id:'caption',type:'label',text:'=item.title',x:8,y:10,w:120,h:30},{id:'edit',type:'input',value:'',x:140,y:10,w:180,h:38,on:{change:[{type:'set-text',target:'caption',text:'=concat(item.title, ": ", widget.edit.value)'}]}}]}}]};
 const source=join(dir,'source.json');writeFileSync(source,JSON.stringify({language:'rp/1',target:9,domain:'web',datasets:{samples:{key:'slug',rows:[{slug:'a',title:'Alpha'},{slug:'b',title:'Beta'}]}},pages:[{id:'page',name:'Samples',canvas:{w:540,h:390},root}]}));
 const {studio}=await startStudioServer({projectDir:join(dir,'project'),sourcePath:source,port:0});t.after(()=>studio.close());
 const baseRevision=studio.store.appliedRevision,baseHash=studio.store.doc.contentHash;
 const chrome=await launchChrome({headless:true,width:1200,height:850,dpr:1});t.after(()=>chrome.close());
 const page=await chrome.openPage(studio.url+"?renderer=rust");const wait=expr=>page.waitForFunction(expr,{timeoutMs:10000});
 await wait('!!window.__STUDIO_APP__?.engine && !!window.__STUDIO_PERF__');
 await page.evaluate('document.getElementById("mode-preview").click()');
 await wait('window.__STUDIO_APP__.state.mode === "preview" && !!window.__STUDIO_APP__.state.runtimeState');
 const pos=await page.evaluate(`(()=>{const a=window.__STUDIO_APP__,pg=a.state.runtimeState.activePageScene,n=pg.nodes.find(n=>n.scopedId==='page/list/@row/b/edit'),b=a.engine.getArtboards()[0],c=a.engine.getCamera(),r=document.getElementById('gpu-canvas').getBoundingClientRect();return n?{x:r.left+(b.x+pg.board.shellPad+n.x+n.w/2)*c.zoom+c.panX,y:r.top+(b.y+pg.board.shellPad+n.y+n.h/2)*c.zoom+c.panY}:null})()`);
 assert(pos,'second row input exists');
 const exactHit=await page.evaluate('(()=>{const a=window.__STUDIO_APP__,r=document.getElementById("gpu-canvas").getBoundingClientRect();return a.engine.hitTest('+pos.x+'-r.left,'+pos.y+'-r.top,false,true)})()');
 assert.equal(exactHit?.scopedId,'page/list/@row/b/edit','Rust pointer hit must select second instance');
 await page.mouseClick(pos.x,pos.y);
 await wait('document.querySelector(".pv-inline-input")?.dataset.targetId === "page/list/@row/b/edit"');
 await page.evaluate(`(()=>{const input=document.querySelector('.pv-inline-input');input.value='second';input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));})()`);
 await wait(`window.__STUDIO_APP__.state.runtimeState.activePageScene.nodes.find(n=>n.scopedId==='page/list/@row/b/caption')?.text==='Beta: second'`);
 assert.equal(await page.evaluate(`window.__STUDIO_APP__.state.runtimeState.activePageScene.nodes.find(n=>n.scopedId==='page/list/@row/a/caption')?.text`),'Alpha');
 await page.evaluate('document.getElementById("btn-pv-exit").click()');
 await wait('window.__STUDIO_APP__.state.mode==="design"');
 assert.equal(studio.store.appliedRevision,baseRevision,'preview must not change design revision');
 assert.equal(studio.store.doc.contentHash,baseHash,'preview must not change design content');
});


test('V2 actual Chrome pointer drag, swipe and panel timer use runtime without design edits',async t=>{
 const {mkdtempSync,rmSync,writeFileSync}=await import('node:fs');
 const {tmpdir}=await import('node:os');const {join}=await import('node:path');
 const {startStudioServer}=await import('../studio/server.mjs');const {launchChrome}=await import('../studio/cdp.mjs');
 const dir=mkdtempSync(join(tmpdir(),'zee-v2-gesture-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const source=join(dir,'source.rp1');
 const rp1=[
  'rp/1 target=9 name="Gesture sandbox" domain=web theme=enterprise-light',
  'page #home name="Home" canvas=[440,420]',
  '  box #root [440x420] layout=stack fill=#FFFFFF',
  '    box #track [240x24] x=24 y=90 fill=#E2E8F0 radius=12',
  '    box #thumb [40x32] x=24 y=86 fill=#2563EB radius=8',
  '      +onDrag:',
  '        move thumb drag-x bounds={"left":24,"right":264}',
  '    panel #carousel [380x100] x=24 y=140',
  '      +onSwipeLeft:',
  '        panel carousel next',
  '      :state s1',
  '        label #s1_txt [200x32] x=16 y=16 "First"',
  '      :state s2',
  '        label #s2_txt [200x32] x=16 y=16 "Second"',
  '    panel #timer [180x74] x=24 y=274',
  '      +onLoad:',
  '        panel timer next loop=true repeat=true repeatInterval=500',
  '      :state t1',
  '        label #t1_txt [150x24] x=10 y=10 "Tick one"',
  '      :state t2',
  '        label #t2_txt [150x24] x=10 y=10 "Tick two"',
 ].join('\n');writeFileSync(source,rp1);
 const {studio}=await startStudioServer({projectDir:join(dir,'project'),sourcePath:source,port:0});t.after(()=>studio.close());
 const rev=studio.store.appliedRevision,hash=studio.store.doc.contentHash;
 const chrome=await launchChrome({headless:true,width:1200,height:850,dpr:1});t.after(()=>chrome.close());
 const page=await chrome.openPage(studio.url+"?renderer=rust");const wait=expr=>page.waitForFunction(expr,{timeoutMs:10000});
 await wait('!!window.__STUDIO_APP__?.engine && !!window.__STUDIO_PERF__');
 await page.evaluate('document.getElementById("mode-preview").click()');
 await wait('window.__STUDIO_APP__.state.mode === "preview" && !!window.__STUDIO_APP__.state.runtimeState');
 const position=async id=>page.evaluate('(()=>{const a=window.__STUDIO_APP__,pg=a.state.runtimeState.activePageScene,n=pg.nodes.find(n=>n.scopedId==='+JSON.stringify('home/'+id)+'),b=a.engine.getArtboards()[0],c=a.engine.getCamera(),r=document.getElementById("gpu-canvas").getBoundingClientRect();return n?{x:r.left+(b.x+pg.board.shellPad+n.x+n.w/2)*c.zoom+c.panX,y:r.top+(b.y+pg.board.shellPad+n.y+n.h/2)*c.zoom+c.panY,zoom:c.zoom}:null})()');
 const thumb=await position('thumb');assert(thumb);
 await page.mouseDrag(thumb.x,thumb.y,thumb.x+80*thumb.zoom,thumb.y,{steps:6,stepDelayMs:8});
 await wait('window.__STUDIO_APP__.state.runtimeState.widgetPositions["home/thumb"]?.x >= 103');
 const carousel=await position('carousel');assert(carousel);
 await page.mouseDrag(carousel.x,carousel.y,carousel.x-90,carousel.y,{steps:6,stepDelayMs:8});
 await wait('window.__STUDIO_APP__.state.runtimeState.panelStates["home/carousel"]==="s2"');
 await wait('window.__STUDIO_APP__.state.runtimeState.panelStates["home/timer"]==="t2"');
 await page.evaluate('document.getElementById("btn-pv-exit").click()');
 await wait('window.__STUDIO_APP__.state.mode==="design"');
 const deadline=Date.now()+3000;while(studio.runtimeSession&&Date.now()<deadline)await new Promise(r=>setTimeout(r,20));
 assert.equal(studio.runtimeSession,null);
 await new Promise(r=>setTimeout(r,600));assert.equal(studio.runtimeSession,null,'timer must not revive exited preview');
 assert.equal(studio.store.appliedRevision,rev);assert.equal(studio.store.doc.contentHash,hash);
});
