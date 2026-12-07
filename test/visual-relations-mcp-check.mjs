import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { findChromeExecutable, launchChrome } from '../studio/cdp.mjs';
import { readRp } from '../scripts/rp-read.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const selector = id => `[data-node-id="${id}"]`;
const digest = png => createHash('sha256').update(png).digest('hex');

const spec = mode => ({
  language: 'rp/1', target: 9, domain: 'web', name: '读数定位',
  pages: [
    { id:'home', name:'读数', canvas:{w:850,h:720}, composition: {
      title:'读数与位置', look:'clear',
      blocks:[
        {id:'measurement',role:'input',label:'当前读数',value:'25'},
        {id:'next',role:'action',label:'查看记录',goto:'nextPage'},
      ],
      visual:{
        scene:{height:140,nodes:[
          {type:'box',id:'track',x:24,y:68,w:260,h:4,fill:'#B7C7D6'},
          {type:'box',id:'marker',x:24,y:54,w:12,h:32,fill:'#A12675'},
        ]},
        from:'measurement', domain:[0,100], values:['0','25','50','75','100'],
        bindings:[{target:'marker',channel:'x',range:[24,284]}],steps:10,mode,
      },
    } },
    { id:'nextPage', name:'记录', canvas:{w:850,h:720}, composition:{
      title:'记录',look:'clear',blocks:[{id:'back',role:'action',label:'返回读数',goto:'home'}],
    } },
  ],
});

async function click(tab,id) {
  const s = JSON.stringify(selector(id));
  const point = await tab.evaluate(`(()=>{const e=document.querySelector(${s});if(!e)return null;
    e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
  assert(point, `missing interactive widget ${id}`);
  await tab.send('Input.dispatchMouseEvent',{...point,type:'mousePressed',button:'left',clickCount:1});
  await tab.send('Input.dispatchMouseEvent',{...point,type:'mouseReleased',button:'left',clickCount:1});
}
const markerBox = tab => tab.evaluate(`(()=>{
  const nodes=[...document.querySelectorAll('#studio-export-board [data-node-id]')].filter(n=>{
    const r=n.getBoundingClientRect();
    return r.width>0&&r.height>0&&getComputedStyle(n).backgroundColor==='rgb(161, 38, 117)';
  });
  const track=document.querySelector('[data-node-id="track"]');
  if(nodes.length!==1||!track) return {count:nodes.length,track:!!track};
  const r=nodes[0].getBoundingClientRect(), anchor=track.getBoundingClientRect();
  return {count:1,x:r.x-anchor.x,y:r.y-anchor.y,w:r.width,h:r.height};
})()`);

test('normal MCP: native inputs and a protected link survive a live vs. frozen visual relation', {timeout:120000}, async t => {
  try { findChromeExecutable(); } catch { t.skip('Chrome is required for the live/frozen runtime proof'); return; }
  const wd = await mkdtemp(join(tmpdir(),'zee-live-visual-'));
  const client = new Client({ name:'visual-relations-e2e',version:'1.0.0' },{capabilities:{}});
  let browser;
  const call = async (method,args) => {
    const x = await client.callTool({name:method,arguments:args},undefined,{timeout:60000});
    assert(!x.isError, JSON.stringify(x.content));
    return x.structuredContent ?? JSON.parse(x.content[0].text);
  };
  try{
    await client.connect(new StdioClientTransport({command:process.execPath,args:[join(root,'bin','mcp.mjs')],cwd:root,
      env:{...process.env,AXURE_WRITE_ROOT:wd,ZEE_DISABLE_RESIDENT_COMPILER:'1',PYTHONDONTWRITEBYTECODE:'1'},stderr:'ignore'}));
    const tools = (await client.listTools()).tools;
    const generator = tools.find(tool=>tool.name==='generate_prototype');
    const shape=generator.inputSchema.properties.spec.oneOf.find(x=>x.type==='object');
    assert.deepEqual(shape.properties.pages.items.properties.composition.properties.visual.required,
      ['scene','from','domain','bindings']);
    browser = await launchChrome({width:1040,height:900,dpr:1});
    const observed = {};
    for(const mode of ['live','frozen']){
      const loc=join(wd,mode);await mkdir(loc);
      const source=join(loc,'source.json'), output=join(loc,'visual.rp'), projectDir=join(loc,'workspace');
      const authored=spec(mode);
      await writeFile(source,JSON.stringify(authored));
      const b=await call('generate_prototype',{spec:authored,cwd:loc,output,verifyMode:'fast',nativeHandoff:'strict',noCache:true});
      assert.equal(b.status,'completed',JSON.stringify(b.diagnostics??b));
      assert.equal(b.editorHandoff?.status,'passed');
      const native=readRp(await readFile(output),{includeUsage:true});
      assert.equal(native.counts.problems,0);
      assert.equal(native.counts.danglingRefs,0);
      assert(native.counts.dynamicPanels>=1);
      assert(native.pages[0].widgets.some(w=>w.type==='TextBox'&&w.name==='当前读数'));
      assert(native.pages[0].widgets.some(w=>w.name==='查看记录'&&w.interactions?.some(e=>e.event==='OnClick')));
      const opening=await call('studio_open_project',{projectDir,sourcePath:source,domain:'web',port:0});
      assert.equal(opening.ok,true,JSON.stringify(opening));
      try{
        const outDir=join(loc,'offline');
        const e=await call('studio_export',{url:opening.url,format:'code',outDir,baseRevision:opening.appliedRevision});
        assert.equal(e.ok,true,JSON.stringify(e));
        const tab=await browser.openPage(pathToFileURL(join(outDir,'index.html')).href);
        try{
          const m=JSON.stringify(selector('measurement'));
          await tab.waitForFunction(`document.querySelector(${m})?.value === "25"`);
          await tab.evaluate('document.fonts.ready.then(()=>true)');
          const before=await markerBox(tab);
          assert.equal(before.count,1,JSON.stringify(before));
          // Compare the complete designed artboard, not Studio's own page-tab bar.
          // The latter can differ by a few anti-aliased shadow pixels between tabs.
          const clip=await tab.evaluate(`(()=>{
            const r=document.querySelector('#studio-export-board').getBoundingClientRect();
            return {x:r.left+scrollX,y:r.top+scrollY,w:r.width,h:r.height};
          })()`);
          assert.equal(clip.w,850);
          assert.equal(clip.h,720);
          const first=digest(await tab.screenshot({clip,captureBeyondViewport:true}));
          await click(tab,'measurement');
          await tab.evaluate(`document.querySelector(${m}).select()`);
          await tab.send('Input.insertText',{text:'75'});
          await tab.waitForFunction(`document.querySelector(${m})?.value === "75"`);
          // The portable export commits its text-change handler on blur.
          await tab.send('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
          await tab.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
          await tab.evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
          const after=await markerBox(tab);
          assert.equal(after.count,1,JSON.stringify(after));
          await click(tab,'measurement');
          await tab.evaluate(`document.querySelector(${m}).select()`);
          await tab.send('Input.insertText',{text:'off'});
          await tab.waitForFunction(`document.querySelector(${m})?.value === "off"`);
          await tab.send('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
          await tab.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
          await tab.evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
          const afterUnknown=await markerBox(tab);
          assert.deepEqual(afterUnknown,before,'unknown input must not invent a position');
          assert.equal(await tab.evaluate(`document.querySelector(${m}).value`),'off','the visualization does not edit the input');
          observed[mode]={before,after,afterUnknown,first};
          await click(tab,'next');
          await tab.waitForFunction('document.querySelector("#studio-export-board")?.dataset.pageId==="nextPage"');
        }finally{ await tab.close(); }
      }finally{ await call('studio_open_project',{action:'stop',projectDir}).catch(()=>{}); }
    }
    assert.equal(observed.live.first,observed.frozen.first,'initial frames must be pixel-identical');
    assert.deepEqual(observed.live.before,observed.frozen.before);
    assert.equal(observed.live.after.x-observed.live.before.x,130,'25 to 75 moves visual marker by five of the ten 26px bins');
    assert.deepEqual(observed.frozen.after,observed.frozen.before,'frozen control must not move when input changes');
    t.diagnostic(JSON.stringify(observed));
  }finally{
    if(browser)await browser.close();
    await client.close().catch(()=>{});
    await rm(wd,{recursive:true,force:true});
  }
});
