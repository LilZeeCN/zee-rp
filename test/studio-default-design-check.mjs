import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {findChromeExecutable} from '../studio/cdp.mjs';
import {readRp} from '../scripts/rp-read.mjs';
import {sha256} from '../studio/document.mjs';

const entry=fileURLToPath(new URL('../bin/mcp.mjs',import.meta.url));
const baseEvidence=process.env.ZEE_TEST_DESIGN_EVIDENCE;
function folder(name,t) {
  if(baseEvidence) {
    const dir=join(resolve(baseEvidence),name);mkdirSync(dir,{recursive:true});return dir;
  }
  const dir=mkdtempSync(join(tmpdir(),'zee-default-design-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));return dir;
}
async function mcp(dir,t){
  const client=new Client({name:'default-design-holdout',version:'1.0.0'});
  await client.connect(new StdioClientTransport({command:process.execPath,args:[entry],cwd:dir,env:{...process.env},stderr:'pipe'}));
  t.after(async()=>client.close());
  return async (name,args,receipt=name)=>{
    const raw=await client.callTool({name,arguments:args},undefined,{timeout:180000});
    const result=raw.structuredContent??JSON.parse(raw.content[0].text);
    if(baseEvidence){
      raw.content.filter(c=>c.type==='image').forEach((c,i)=>writeFileSync(join(dir,receipt+'-'+i+'.png'),Buffer.from(c.data,'base64')));
      writeFileSync(join(dir,receipt+'.json'),JSON.stringify({args,result},null,2));
    }
    assert(!raw.isError&&result.ok!==false,JSON.stringify(result).slice(0,2800));
    return result;
  };
}
function chrome(){
  try{return spawnSync(findChromeExecutable(),['--version']).status===0;}
  catch{return false;}
}
const rel=(measure,a,b,n,label)=>({measure,a,b,min:n,max:n,label});
const state=(id,steps,relations=[])=>({id,steps,relations});
const click=(target,text)=>({action:'click',target,expect:{text}});
const expectText=text=>({action:'expect',expect:{text}});
const gate=(changes,extras=[])=>'+onClick '+JSON.stringify([...Object.entries(changes).map(([target,text])=>({type:'set-text',target,text})),...extras]);
const acts=(old,next)=>([{type:'hide',target:old},{type:'show',target:next}]);

// Each input is frozen before the comparison. These are minimum editable
// first drafts, not hand-selected production designs or independent model runs.
const cases=[
  {
    id:'stage',domain:'mobile',
    brief:'做一个剧场舞监排期手机原型。今晚 20:00 开演，铺景占台 19:00–19:40，走台占台 19:30–19:50。让人一眼看出冲突多久，点“顺延走台”后看新时间和是否误场。导出可编辑 .rp。',
    source:`column #run x=32 y=32 w=336 h=hug gap=24
  label #name [fillx24] "舞台调度    /    今晚 20:00 开演" fontSize=16 color=$ink
  label #status [fillx64] "冲突 10 分钟" fontSize=40 fontWeight=600 color=$ink
  label #detail [fillx28] "铺景、走台同时占用舞台。" fontSize=16 color=$ink
  label #rig [fillx28] "铺景    19:00 – 19:40" fontSize=18 color=$ink
  label #walk [fillx28] "走台    19:30 – 19:50" fontSize=18 color=$ink
  stack #plot [336x72]
    box #rigBar x=0 y=0 w=224 h=24 fill=$brand
    box #walkBar x=168 y=36 w=112 h=24 fill=$ink
    box #walkMoved x=224 y=36 w=112 h=24 fill=$ink visible=false
  button #delay [fillx56] "顺延走台" fontSize=18
    ${gate({status:'无冲突',walk:'走台    19:40 – 20:00',detail:'准时开演，机动时间为零。'},acts('walkBar','walkMoved'))}`,
    states:[state('initial',[expectText({status:'冲突 10 分钟'})],[rel('overlap-x','rigBar','walkBar',56,'舞台占用重叠 10 分钟')]),
      state('shifted',[click('delay',{status:'无冲突',walk:'走台    19:40 – 20:00',detail:'准时开演，机动时间为零。'})],
        [rel('overlap-x','rigBar','walkMoved',0,'顺延后无重叠'),rel('gap-x','rigBar','walkMoved',0,'占用首尾相接')])],
  },
  {
    id:'sound',domain:'mobile',
    brief:'做一个城市声音档案手机页。读者查看河埠早市和高架车流各自持续多长，切换至 2024 看到车流延长，保留史料说明。',
    source:`column #archive x=24 y=20 w=352 h=hug gap=20
  label #period [fillx26] "听见河埠 / 城市声音档案" role=context fontSize=18 color=$ink
  label #status [fillx50] "早市比车流长 14 秒" role=primary-fact fontSize=28 color=$ink
  paragraph #copy [fillx46] "1998 的河埠录音保留了讨价还价声；2024 仍在同一地点取样。" role=supporting fontSize=16 color=$ink
  stack #tape [352x112] role=visual-evidence
    label #market [136x28] x=0 y=0 "早市 32 秒" fontSize=16 color=$ink
    box #marketLen x=0 y=32 w=192 h=14 fill=$brand
    label #traffic [140x28] x=0 y=55 "车流 18 秒" fontSize=16 color=$ink
    box #trafficLen x=0 y=90 w=108 h=14 fill=#3459A3
    box #traffic2024 x=0 y=90 w=252 h=14 fill=#3459A3 visible=false
  button #year [fillx50] "切换至 2024" role=primary-action fontSize=16 fill=$ink
    ${gate({status:'车流比早市长 10 秒',traffic:'车流 42 秒'},acts('trafficLen','traffic2024'))}`,
    states:[state('initial',[expectText({status:'早市比车流长 14 秒'})],[rel('overlap-x','marketLen','trafficLen',108,'两条时长比例')]),
      state('recent',[click('year',{status:'车流比早市长 10 秒',traffic:'车流 42 秒'})],
        [rel('overlap-x','marketLen','traffic2024',192,'同标尺的新车流单位'),rel('start-delta-x','marketLen','traffic2024',0,'共用零点')])],
  },
  {
    id:'loom',domain:'web',
    brief:'做一个织物修复工作台网页。对照两次检查，辨认哪条经线有新破损，点选确认并记录处置状态。导出可编辑 .rp。',
    source:`column #bench [fillxhug] gap=20 padding=32
  label #mast [fillx28] "织物修复台 / 标本 031" role=context fontSize=18 color=$ink
  label #status [fillx60] "新增破损：第三条经线" role=primary-fact fontSize=38 color=$ink
  paragraph #copy [fillx34] "两次检查保持同一经线坐标。确认后标记待补线。" role=supporting fontSize=16 color=$ink
  stack #earlier [fillx100] role=visual-evidence
    label #earlierTitle [250x28] "第一次检查：无断线" fontSize=18 color=$ink
    box #previousLeft x=0 y=50 w=260 h=10 fill=#556A74
    box #previousRight x=0 y=75 w=260 h=10 fill=#556A74
  stack #current [fillx100] role=visual-evidence
    label #currentTitle [250x28] "第二次检查：第三条断线" fontSize=18 color=$ink
    box #threadLeft x=0 y=50 w=100 h=10 fill=#556A74
    box #threadRight x=132 y=50 w=128 h=10 fill=#556A74
    box #repair x=100 y=50 w=32 h=10 fill=#AD5417 visible=false
  button #confirm [240x50] "确认第三条经线" role=primary-action fontSize=18
    ${gate({status:'已确认，待补线',currentTitle:'第二次检查：已标记第三条'},[{type:'show',target:'repair'}])}`,
    states:[state('initial',[expectText({status:'新增破损：第三条经线'})],[rel('gap-x','threadLeft','threadRight',32,'新破损留下的真实间隙')]),
      state('confirmed',[click('confirm',{status:'已确认，待补线',currentTitle:'第二次检查：已标记第三条'})],
        [rel('gap-x','threadLeft','repair',0,'标记与左段相接'),rel('gap-x','repair','threadRight',0,'标记完整覆盖缺口')])],
  },
];

test('fresh default planning is neutral and reads the actual project platform',async t=>{
  const dir=folder('planning',t),call=await mcp(dir,t);
  for(const c of cases){
    const projectDir=join(dir,c.id);
    const open=await call('studio_open_project',{projectDir,domain:c.domain,port:0},c.id+'-open');
    const ctx=await call('studio_stage',{url:open.url,stage:'planning',brief:c.brief,target:{pageId:'home'}},c.id+'-neutral');
    assert.equal(ctx.ready,true);
    assert.equal(ctx.intent,'unspecified');
    assert.equal(ctx.platform,c.domain);
    assert.equal(ctx.referencePack,null);
    assert.equal(ctx.guidance.id,'task-first');
    assert.equal(ctx.brief.task,c.brief);
    if(c.domain==='web') assert.equal(ctx.target.page.canvas.w,1280);
    await call('studio_open_project',{action:'close',projectDir,url:open.url},c.id+'-close');
  }
});

test('ordinary MCP uses different editable reading structures from the same unpolished inputs', {skip:chrome()?false:'Requires executable Chromium for real state and pixel evidence'},async t=>{
  for(const c of cases){
    await t.test(c.id,async t=>{
      const dir=folder(c.id,t),call=await mcp(dir,t),projectDir=join(dir,'draft');
      const open=await call('studio_open_project',{projectDir,domain:c.domain,port:0});
      const url=open.url,pageId='home';
      const plan=await call('studio_stage',{url,stage:'planning',brief:c.brief,target:{pageId}});
      const write=await call('studio_command',{url,...(plan.authoring.nativeInsert??plan.authoring.nextCall).arguments,idempotencyKey:'initial-first-pass',rp1:c.source});
      const baseRevision=write.appliedRevision;
      const explore=await call('studio_design',{url,pageId,baseRevision,action:'explore',states:c.states});
      assert.equal(explore.explorationKind,'reading-structure');
      assert(explore.ready && explore.candidates.length>=3,JSON.stringify(explore).slice(0,1800));
      const rendered=explore.candidates.filter(x=>x.status==='rendered' && !x.samePixelsAs);
      assert(rendered.length>=3,JSON.stringify(explore.candidates).slice(0,4500));
      assert(new Set(rendered.map(x=>x.frames[0].sha256)).size>=3);
      const topDirs=rendered.map(x=>x.id);
      assert(topDirs.includes('baseline') && topDirs.includes(c.id==='loom'?'evidence-side-by-side':'evidence-first'),topDirs.join(','));
      for(const candidate of rendered){
        assert(candidate.frames.every(f=>f.relations?.length>=1 && f.relations.every(r=>r.passed)));
        assert.equal(candidate.selectionEvidence.userAccepted,false);
      }
      const selected=rendered.find(x=>x.id===(c.id==='loom'?'evidence-side-by-side':'evidence-first'));
      assert(selected.applyWith,JSON.stringify(selected).slice(0,5000));
      const current=await call('studio_inspect',{url,view:'context'},'before-apply');
      assert.equal(current.contentHash,write.contentHash);
      const applied=await call('studio_command',{url,...selected.applyWith},'apply-reviewed-structure');
      const exp=await call('studio_export',{url,format:'rp',baseRevision:applied.appliedRevision,
        outRpPath:join(dir,'prototype.rp')},'native-export');
      assert.equal(exp.threeZerosPassed,true);
      const native=readRp(readFileSync(exp.outRpPath),{includeLayout:true});
      const ws=native.pages[0].widgets;
      const has=id=>ws.find(w=>w.name.endsWith('-'+id)||w.name==id);
      const ids=c.id==='stage'?['rigBar','walkBar','delay']:c.id==='sound'?['marketLen','trafficLen','year']:['threadLeft','threadRight','confirm'];
      assert(ids.every(has),JSON.stringify(ws.map(w=>w.name)));
      assert(has(ids[2]).interactions?.[0].cases[0].actions.length>=2);
      if(c.id==='stage'){
        const [a,b]=ids.map(has);
        assert.equal(a.x+a.w-b.x,56);
        const bad=await call('studio_design',{url,pageId,baseRevision:applied.appliedRevision,action:'explore',states:c.states,
          candidates:[{id:'bad-timing',commands:[{type:'setProperties',nodeId:'walkBar',properties:{x:224}}]}]},'negative-control');
        const rejected=bad.candidates[0];
        assert.equal(rejected.status,'failed');
        assert.equal(rejected.frames[0].code,'E_SCENARIO_RENDER_RELATION');
        assert.equal(rejected.frames[0].relations[0].observedPx,0);
        assert.equal(rejected.frames[1].status,'passed');
        assert(!rejected.applyWith);
        assert(rejected.frames[0].path&&existsSync(rejected.frames[0].path));
      }
      await call('studio_open_project',{action:'close',url,projectDir},'close');
    });
  }
});

test('composition consumes project themes and reports an intentionally pinned duplicate',async t=>{
  const dir=folder('theme',t),call=await mcp(dir,t);
  const spec={name:'台前核对',language:'rp/1',domain:'mobile',target:9,pages:[
    {id:'home',name:'舞台',composition:{title:'今晚开演',blocks:[{role:'lead',id:'summary',text:'铺景 19:00 – 19:40。'}]}},
  ]};
  const themes=['modern-dark','editorial-warm','cyber-neon','mobile-hifi'];
  const gen=await call('generate_prototype',{spec,output:join(dir,'auto.rp'),variants:themes},'auto');
  assert.equal(gen.status,'completed');
  assert.equal(gen.variants.length,4);
  assert.equal(gen.previewImage,'attached');
  assert.equal(gen.visualReview.status,'not-reviewed');
  assert(gen.variants.every(v=>v.previewDifference==='different-pixels'),JSON.stringify(gen.variants));
  assert.equal(new Set(gen.variants.map(v=>sha256(readFileSync(v.previews.home)))).size,4);
  spec.pages[0].composition.look='paper';
  const pinned=await call('generate_prototype',{spec,output:join(dir,'pinned.rp'),variants:themes},'pinned');
  assert.equal(pinned.status,'completed');
  assert(pinned.variants.every(v=>v.previewDifference==='same-pixels'&&v.samePreviewAs==='baseline'));
});

const comparisonFixture = () => JSON.parse(readFileSync(new URL('fixtures/paired-comparison.json', import.meta.url)));
const comparisonNames = read => [...read.pages[0].widgets, ...read.containedWidgets];

test('one table yields independently editable native measurements and a signed change view',async t=>{
  const dir=folder('paired-measurements',t),call=await mcp(dir,t);
  const spec=comparisonFixture();
  const rp=join(dir,'readings.rp');
  const gen=await call('generate_prototype',{spec,output:rp},'draft');
  assert.equal(gen.status,'completed');
  assert.equal(gen.visualReview.status,'not-reviewed');
  assert.equal(gen.audit.warningCount,0,JSON.stringify(gen.audit));
  assert.deepEqual(gen.editorHandoff,{status:'passed',events:2,cases:2,findings:[],mode:'strict'});
  const structure=await call('rp_inspect',{view:'verify',path:rp},'structure');
  assert.deepEqual(structure.structure,{unparseable:0,danglingRefs:0,problems:0});
  const read=readRp(readFileSync(rp),{includeLayout:true,includeMasterWidgets:true});
  const widgets=comparisonNames(read);
  assert(!widgets.some(w=>w.type==='Image'));
  const native=(name,container)=>{
    const widget=widgets.find(w=>w.name===name&&(!container||w.container?.includes('sky_view('+container+')')));
    assert(widget,name);
    return widget;
  };
  const pairs=spec.pages[0].composition.comparison.rows;
  const pairOrigin=native('sky_deck_baseline_mark','paired');
  assert.equal(pairOrigin.type,'VectorShape');
  const deltaOrigin=native('sky_zero_axis','difference');
  const levelScale=75,deltaScale=25;
  // The largest decline reaches the 25 axis; its independent native rect
  // measures half the track, within one pixel of the maximum level ruler.
  const halfTrack=native('sky_deck_change','difference').w;
  const levels=[2*halfTrack,2*halfTrack+1];
  for(const row of pairs){
    const prefix='sky_'+row.id,d=row.alternative-row.baseline;
    for(const [part,value] of [['baseline',row.baseline],['alternative',row.alternative]]){
      const rect=native(prefix+'_'+part+'_mark','paired');
      assert.equal(rect.type,'VectorShape');
      assert.equal(rect.x,pairOrigin.x);
      assert(levels.some(l=>Math.round(l*value/levelScale)===rect.w),prefix+': proportional absolute length');
      assert.equal(native(prefix+'_'+part+'_value','paired').text,String(value));
    }
    const bar=native(prefix+'_change','difference');
    assert.equal(bar.type,'VectorShape');
    assert.equal(d<0?bar.x+bar.w:bar.x,deltaOrigin.x,prefix+': sign uses the correct side of zero');
    assert.equal(bar.w,Math.round(halfTrack*Math.abs(d)/deltaScale),prefix+': proportional signed length');
    assert.equal(native(prefix+'_delta_value','difference').text,(d>0?'+':'')+d);
  }
  assert.equal(native('sky_deck_direction','difference').text,'最大改善');
  assert.equal(native('sky_camp_direction','difference').text,'变差');
  for(const state of ['paired','difference']){
    const event=native('sky_show_'+state).interactions[0];
    assert.equal(event.event,'OnClick');
    assert.deepEqual(event.cases[0].actions.map(a=>a.rp1),[{type:'set-panel-state',target:'sky_view',state}]);
  }

  await t.test('actual Chromium initial view, switch and return', {skip:chrome()?false:'Requires executable Chromium'},async()=>{
    const viewport={width:1240,height:948};
    const text=(target,value)=>({action:'expect',target,expect:{text:value,visible:true}});
    const panel=panelState=>({action:'expect',target:'sky_view',expect:{panelState}});
    const click=target=>({action:'click',target});
    const verify=async (name,steps)=>{
      const screenshot=join(dir,name+'.png');
      const result=await call('verify_prototype',{rp,engine:'studio-html',frame:'artboard',viewport,screenshot,steps},name);
      assert.equal(result.verification.browserLoaded,true);
      assert.equal(result.verification.behaviorVerified,true,JSON.stringify(result.errors));
      assert.equal(result.passed,steps.length);
      return sha256(readFileSync(screenshot));
    };
    const i=await verify('initial',[panel('paired'),text('sky_deck_baseline_value','43'),text('sky_deck_alternative_value','18'),
      text('source','演示数据。两组读数为同一地点的天空背景亮度；不代表实地监测结果。')]);
    const j=await verify('changed',[click('sky_show_difference'),panel('difference'),text('sky_deck_delta_value','-25'),
      text('sky_deck_direction','最大改善'),text('sky_camp_delta_value','+2'),text('sky_camp_direction','变差')]);
    assert.notEqual(i,j,'same source, distinct real pixels');
    await verify('returned',[click('sky_show_difference'),click('sky_show_paired'),panel('paired'),text('sky_parking_alternative_value','37')]);
  });
});

test('decimal equality and neutral comparison use compact source without promoting an increase',async t=>{
  const dir=folder('paired-measurements-compact',t), call=await mcp(dir,t);
  const spec=comparisonFixture();
  spec.domain='mobile';
  const page=spec.pages[0];page.canvas={w:320,h:720};page.composition.look='paper';
  page.composition.brand='Materials lab';page.composition.title='What changed?';page.composition.blocks=[];
  page.composition.comparison={id:'sky',metric:'Mass',unit:'g',baselineLabel:'Day 1',alternativeLabel:'Day 2',
    initialView:'difference',prefer:'neither',rows:[
      {id:'no',label:'First small sample',baseline:0.2,alternative:0.2},
      {id:'up',label:'Second small sample',baseline:0.2,alternative:0.3},
      {id:'zero',label:'Third small sample',baseline:0,alternative:0.001},
    ]};
  const rp=join(dir,'narrow.rp');
  const gen=await call('generate_prototype',{spec,output:rp},'compact');
  assert.equal(gen.status,'completed');
  assert.equal(gen.audit.warningCount,0,JSON.stringify(gen.audit));
  const native=readRp(readFileSync(rp),{includeLayout:true,includeMasterWidgets:true});
  const widgets=comparisonNames(native);
  const at=id=>widgets.find(w=>w.name==='sky_'+id&&w.container?.includes('sky_view(difference)'));
  assert.equal(at('no_delta_value').text,'0');
  assert.equal(at('no_direction').text,'No change');
  assert.equal(at('up_delta_value').text,'+0.1');
  assert.equal(at('up_direction').text,'Up');
  assert.equal(at('zero_delta_value').text,'+0.001');
  assert(at('zero_change').w > 0);
  spec.pages[0].composition.comparison.rows[2].id='no';
  await assert.rejects(call('generate_prototype',{spec,output:join(dir,'invalid.rp')},'invalid'),/E_COMPARISON|distinct short ASCII id/);
});

test('public authoring paths expose no finished reference by default, including omitted stage', async t=>{
  const dir=folder('no-gallery',t),call=await mcp(dir,t);
  const noGallery = /deep-recall-mobile|daily-margin-mobile|field-ledger-web|materials-desk-web|shore-notes-web|qiyu-field-notes|mobile-cards|serendipity|recall-focus|task-instrument|field-story/;
  for(const [name,args] of [
    ['studio_describe',{topic:'workflow'}],
    ['studio_describe',{topic:'rp1'}],
    ['studio_describe',{topic:'design',intent:'learning'}],
    ['prototype_recipe',{includeSource:true}],
    ['diagnose_prototype',{mode:'capabilities',topic:'all'}],
    ['runtime_info',{}],
  ]){
    const data=await call(name,args,name+'-'+(args.topic||'blank'));
    assert(!noGallery.test(JSON.stringify(data)),name+' leaked a finished example');
    if(name==='prototype_recipe') assert.deepEqual(data.recipes,[]);
  }
  const recipe=await call('prototype_recipe',{recipe:'mobile-cards',includeSource:true},'archived-recipe');
  assert.match(recipe.recipes[0].sourceText,/rp\/1/);
  for(const [domain, task, intent] of [
    ['web','把冷藏仓异常读数、停留时间和复核动作做成一页','task'],
    ['mobile','做整门课程的章节阅读工作台，保留资料、练习和自己的笔记','learning'],
  ]){
    const projectDir=join(dir,domain);
    const open=await call('studio_open_project',{projectDir,domain,port:0},domain+'-open');
    const url=open.url;
    const assertNeutral=(r, stage)=>{
      assert.equal(r.ready,true,JSON.stringify(r).slice(0,1200));
      assert.equal(r.stage.current,stage);
      assert.equal(r.platform,domain);
      assert.equal(r.guidance?.id??null,stage==='edit'?null:'task-first');
      assert.equal(r.referencePack,null);
      assert.deepEqual(r.availableReferencePacks,[]);
      assert.equal(r.budget.imageBytes,0);
      assert(!r.guidance?.palette);
      assert(!noGallery.test(JSON.stringify(r)),`${domain} ${stage} leaked a finished example`);
    };
    assertNeutral(await call('studio_stage',{url},domain+'-omitted-stage'),'planning');
    for(const stage of ['planning','skeleton','content','refine','review','edit']){
      const data=await call('studio_stage',{url,stage,intent,brief:task,target:{pageId:'home'},
        includeSource:true,includeImages:true},domain+'-'+stage);
      assertNeutral(data,stage);
      assert.equal(data.brief.task,task);
    }
    // If someone really supplied a known archival ID, compatibility stays.
    if(domain==='mobile'){
      const pack=await call('studio_stage',{url,stage:'skeleton',intent,referencePackId:'deep-recall-mobile',
        includeSource:true,includeImages:true,maxBytes:48000},'explicit-archive');
      assert.equal(pack.referencePack.id,'deep-recall-mobile');
      assert(pack.referencePack.pageSource.root);
      assert(pack.budget.imageBytes>0);
      assert.equal(pack.guidance.id,'task-first');
    }
    await call('studio_open_project',{action:'close',url,projectDir},domain+'-close');
  }
});
