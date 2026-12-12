import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { importToStudioDocument } from '../studio/document.mjs';
import { StudioRuntimeSession } from '../studio/runtime.mjs';
import { startStudioServer } from '../studio/server.mjs';
import { runInteractionSteps } from '../studio/scenario-executors.mjs';

const label = (id,text,x=0,y=0,w=128) => ({id,text,x,y,w,h:22,type:'label'});
const button = (id,text,x,y,actions) => ({id,text,x,y,w:100,h:38,type:'button',on:{click:actions}});
const box = (id,children,w,h) => ({id,w,h,type:'box',layout:'stack',children});
const stateId = (r,k,s)=>`page/${r}/@row/${k}/${s}`;

function fixture() {
  const list = (id,y) => ({
    id,type:'repeater',x:24,y,w:712,h:224,dataset:'jobs',key:'slug',rowHeight:108,rowGap:8,
    on:{itemload:[
      {type:'set-text',target:'info',text:'=item.savedText'},
      {type:'set-check',target:'ready',checked:'=item.approved'},
    ]},
    template: {
      ...box('line',[
        label('title','=item.title',12,12,112),
        label('info','Waiting',130,12,140),
        {id:'ready',type:'checkbox',text:'Approved',checked:false,x:272,y:12,w:86,h:28,on:{change:[
          {type:'set-text',target:'note',text:'=concat(item.title, " checkbox")'},
        ]}},
        {id:'edit',type:'input',value:'',x:362,y:8,w:108,h:38,on:{change:[
          {type:'set-text',target:'info',text:'=concat(item.title, ": ", widget.edit.value)'},
        ]}},
        button('pick','Apply',474,8,[
          {type:'set-variable',name:'last',value:'=item.title'},
          {type:'set-text',target:'info',text:'=concat(item.title, " ready")'},
          {type:'set-text',target:'page/pageInfo',text:'=concat("Chosen: ", item.title)'},
          {type:'set-check',target:'ready',checked:true},
          {type:'set-panel-state',target:'detail',state:'open'},
          {type:'show',target:'tooltip'},
        ]),
        {id:'detail',type:'dynamic-panel',x:580,y:6,w:125,h:22,activeState:'closed',states:[
          {id:'closed',root:label('detailText','Closed',0,0,125)},
          {id:'open',root:label('detailText','=item.title',0,0,125)},
        ]},
        {...label('tooltip','Shown',580,28,116),visible:false},
        {id:'radioA',type:'radio',group:'owner',checked:true,x:12,y:56,w:92,h:38,text:'A'},
        {id:'radioB',type:'radio',group:'owner',checked:false,x:110,y:56,w:90,h:38,text:'B',on:{change:[
          {type:'set-text',target:'note',text:'=concat(item.title, " radio")'},
        ]}},
        {id:'combo',type:'combobox',options:['Low','High'],selectedIndex:0,x:202,y:56,w:118,h:38,on:{change:[
          {type:'set-text',target:'note',text:'=concat(item.title, " priority ", widget.combo.value)'},
        ]}},
        {id:'multi',type:'listbox',multiple:true,options:['A','B','C'],selectedIndices:[0,2],x:324,y:51,w:100,h:55,on:{change:[
          {type:'set-text',target:'note',text:'=concat(item.title, " tags ", widget.multi.value)'},
        ]}},
        label('note','Not changed',434,62,165),
        button('saveRow','Save row',604,57,[{type:'data-update',target:'list',where:'=item.slug == caller.slug',
          set:{savedText:'=concat(caller.title, " saved")',approved:true}}]),
      ],712,108),
      fill:'#E8EAF3',
    },
  });
  return {
    variables:{last:{type:'text',value:'none'}},
    computed:{leftCount:{repeater:'list',dataset:'jobs',scope:'visible',op:'count'},
      mirrorCount:{repeater:'mirror',dataset:'jobs',scope:'visible',op:'count'}},
    datasets:{jobs:{key:'slug',rows:[{slug:'a~1',title:'Alpha',savedText:'Waiting',approved:false},{slug:'b',title:'Beta',savedText:'Waiting',approved:false}]}},
    domain:'web', pages:[{id:'page',name:'Queue',canvas:{w:760,h:660},root:box('root',[
      {...label('pageInfo','No choice',24,17,220),name:'info'},
      list('list',62),list('mirror',310),
      button('desc','Sort',24,554,[{type:'data-sort',target:'list',column:'title',direction:'descending'}]),
      button('only','Filter',132,554,[{type:'data-filter',target:'list',name:'alpha',where:{op:'==',left:{item:'slug'},right:'a~1'}}]),
      button('clear','Clear',240,554,[{type:'data-clear-filter',target:'list',name:'alpha'}]),
      button('replace','Replace',348,554,[
        {type:'data-delete',target:'list',where:{op:'==',left:{item:'slug'},right:'b'}},
        {type:'data-add',target:'list',rows:[{slug:'b',title:'Beta new',savedText:'Waiting',approved:false}]},
      ]),
    ],760,660)}],
  };
}

const a=(id)=>stateId('list','a%7E1',id);
const b=(id)=>stateId('list','b',id);
const mirror=(id)=>stateId('mirror','b',id);

test('an unevaluable repeater predicate cannot update or delete every row', () => {
  for(const type of ['data-update','data-delete']){
    const source=fixture();
    source.pages[0].root.children.push(button('invalid-query','Bad row query',460,554,[{
      type,target:'list',where:'=item.slug == caller.slug',...(type==='data-update'?{set:{savedText:'wrong'}}:{})
    }]));
    const rt=new StudioRuntimeSession(importToStudioDocument(source));
    const initial=structuredClone(rt.datasets.jobs);
    assert.throws(()=>rt.click('invalid-query'),{code:'E_REPEATER_EXPRESSION'});
    assert.deepEqual(rt.datasets.jobs,initial);
  }
});

test('Studio runtime addresses live row instances, shares no form or text state across rows and retires replaced identity', () => {
  const rt = new StudioRuntimeSession(importToStudioDocument(fixture()));
  assert.equal(rt.getWidgetText(a('title')),'Alpha');
  assert.equal(rt.getWidgetText(b('title')),'Beta');
  assert.equal(rt.getWidgetRect(b('pick')).y-rt.getWidgetRect(a('pick')).y,116);
  assert.throws(()=>rt.click('page/list/template/pick'),{code:'E_REPEATER_TARGET_AMBIGUOUS'});
  rt.click('page/list/item/pick[1]');
  assert.equal(rt.variables.last,'Beta');
  assert.equal(rt.getWidgetText('page/pageInfo'),'Chosen: Beta');
  assert.equal(rt.getWidgetText(b('info')),'Beta ready');
  assert.equal(rt.getWidgetText(a('info')),'Waiting');
  assert.equal(rt.getWidgetText(mirror('info')),'Waiting');
  assert.equal(rt.getWidgetState(a('ready'),'checked'),false);
  assert.equal(rt.getWidgetState(b('ready'),'checked'),true);
  assert.equal(rt.getWidgetState(mirror('ready'),'checked'),false);
  assert.equal(rt.getWidgetState(b('detail'),'state'),'open');
  assert.equal(rt.getWidgetState(a('detail'),'state'),'closed');
  assert.equal(rt.getWidgetText(b('detail/open/detailText')),'Beta');
  assert.equal(rt.isNodeVisible(b('tooltip')),true);
  assert.equal(rt.isNodeVisible(a('tooltip')),false);

  rt.click(a('ready'));
  assert.equal(rt.getWidgetText(a('note')),'Alpha checkbox');
  assert.equal(rt.getWidgetText(b('note')),'Beta checkbox');
  rt.click(b('radioB'));
  assert.equal(rt.getWidgetText(b('note')),'Beta radio');
  assert.equal(rt.getWidgetState(b('radioA'),'checked'),false);
  assert.equal(rt.getWidgetState(b('radioB'),'checked'),true);
  assert.equal(rt.getWidgetState(a('radioA'),'checked'),true);
  assert.equal(rt.getWidgetState(a('radioB'),'checked'),false);
  assert.equal(rt.getWidgetState(mirror('radioB'),'checked'),false);
  rt.setInput(b('combo'),'High');
  assert.equal(rt.getWidgetText(b('note')),'Beta priority High');
  assert.equal(rt.getWidgetState(a('combo'),'selected'),'Low');
  assert.deepEqual(rt.getWidgetState(b('multi'),'selected'),['A','C']);
  rt.setInput(b('multi'),'B');
  assert.deepEqual(rt.getWidgetState(a('multi'),'selected'),['A','C']);
  assert.deepEqual(rt.getWidgetState(b('multi'),'selected'),['A','C','B']);
  assert.equal(rt.getWidgetText(b('note')),'Beta tags A, C, B');
  rt.setInput(b('edit'),'memo');
  assert.equal(rt.getWidgetText(b('info')),'Beta: memo');
  assert.equal(rt.getWidgetText(a('edit')),'');
  assert.equal(rt.getWidgetText(mirror('edit')),'');
  rt.click('desc');
  assert.equal(rt.getWidgetRect(b('pick')).y+116,rt.getWidgetRect(a('pick')).y);
  assert.equal(rt.getWidgetText('page/list/item/title[0]'),'Beta');
  assert.equal(rt.getWidgetText('page/list/item/info[0]'),'Waiting');
  assert.equal(rt.getWidgetState(b('ready'),'checked'),false);
  assert.deepEqual(rt.getWidgetState(b('multi'),'selected'),['A','C']);
  assert.equal(rt.getWidgetState(b('detail'),'state'),'closed');
  assert.equal(rt.isNodeVisible(b('tooltip')),false);
  assert.equal(rt.getWidgetText('page/mirror/item/title[0]'),'Alpha');
  rt.click(b('saveRow'));
  assert.deepEqual(rt.datasets.jobs.map(row=>[row.slug,row.savedText,row.approved]),
    [['a~1','Waiting',false],['b','Beta saved',true]]);
  assert.equal(rt.getWidgetState(a('ready'),'checked'),false);
  assert.equal(rt.getWidgetText(a('info')),'Waiting');
  assert.equal(rt.getWidgetText(b('info')),'Beta saved');
  assert.equal(rt.getWidgetText(mirror('info')),'Beta saved');
  rt.click('only');
  assert.equal(rt.variables.leftCount,1);
  assert.equal(rt.variables.mirrorCount,2);
  assert.equal(rt.findNodeEntry('page',b('pick')),null);
  assert.equal(rt.getWidgetText('page/list/item/info[0]'),'Waiting');
  assert.equal(rt.getWidgetText(mirror('info')),'Beta saved');
  rt.click('clear');
  assert.equal(rt.getWidgetState(b('ready'),'checked'),true);
  assert.equal(rt.getWidgetText(b('info')),'Beta saved');

  rt.click('replace');
  const next = stateId('list','b~1','info');
  assert.equal(rt.findNodeEntry('page',b('info')),null);
  assert.equal(rt.getWidgetText(next),'Waiting');
  assert.equal(rt.getWidgetState(stateId('list','b~1','ready'),'checked'),false);
  assert.equal(rt.getWidgetText(stateId('list','b~1','title')),'Beta new');
  assert.equal(rt.getWidgetText(a('info')),'Waiting');
  rt.reset();
  assert.equal(rt.getWidgetText(b('title')),'Beta');
  assert.equal(rt.getWidgetState(b('ready'),'checked'),false);
  const literal=fixture();
  literal.datasets.jobs.rows[1].title='=var.last';
  const fresh=new StudioRuntimeSession(importToStudioDocument(literal));
  assert.equal(fresh.getWidgetText(b('title')),'=var.last');
  assert.equal(fresh.getState().activePageScene.nodes.find(n=>n.scopedId===b('title')).text,'=var.last');
  const authored=fixture();
  authored.pages[0].root.children.find(n=>n.id==='list').template.children.find(n=>n.id==='title').text='=concat(item.title, " row")';
  const evaluated=new StudioRuntimeSession(importToStudioDocument(authored));
  evaluated.variables.last='changed, cache miss on purpose';
  assert.ok(evaluated.getWidgetRect(b('title')));
  assert.equal(evaluated.getState().activePageScene.nodes.find(n=>n.scopedId===b('title')).text,'Beta row');
});

test('Studio live CDP clicks specific row controls, updates row-local UI and leaves ordinary authoring intact', async () => {
  const dir = mkdtempSync(join(tmpdir(),'zee-studio-live-row-'));
  let studio;
  try {
    const sourcePath=join(dir,'source.json');
    writeFileSync(sourcePath,JSON.stringify(fixture()));
    ({studio}=await startStudioServer({projectDir:join(dir,'project'),sourcePath,port:0}));
    const designHash=studio.store.doc.contentHash;
    const page=await studio.ensureManagedBrowserPage();
    const scene=await runInteractionSteps(page,studio.store.doc,[
      {action:'expect',expect:{text:{[a('title')]:'Alpha',[b('title')]:'Beta'},checked:{[a('ready')]:false,[b('ready')]:false}}},
      {action:'click',target:'page/list/item/pick[1]',expect:{
        variables:{last:'Beta'},
        text:{'page/pageInfo':'Chosen: Beta',[b('info')]:'Beta ready',[a('info')]:'Waiting',[mirror('info')]:'Waiting',[b('detail/open/detailText')]:'Beta'},
        checked:{[a('ready')]:false,[b('ready')]:true,[mirror('ready')]:false},
        visible:{[b('tooltip')]:true,[a('tooltip')]:false},
        panelState:{[b('detail')]:'open'},
      }},
      {action:'click',target:a('ready'),expect:{text:{[a('note')]:'Alpha checkbox',[b('note')]:'Beta checkbox'},
        checked:{[a('ready')]:true,[b('ready')]:true,[mirror('ready')]:false}}},
      {action:'click',target:b('radioB'),expect:{text:{[b('note')]:'Beta radio'},
        checked:{[b('radioA')]:false,[b('radioB')]:true,[a('radioA')]:true,[a('radioB')]:false,[mirror('radioB')]:false}}},
      {action:'input',target:b('combo'),value:'High',expect:{text:{[b('note')]:'Beta priority High'},selected:{[b('combo')]:'High',[a('combo')]:'Low'}}},
      {action:'expect',expect:{selected:{[b('multi')]:['A','C'],[a('multi')]:['A','C']}}},
      {action:'input',target:b('multi'),value:'B',expect:{text:{[b('note')]:'Beta tags A, C, B'},selected:{[b('multi')]:['A','C','B'],[a('multi')]:['A','C']}}},
      {action:'input',target:b('edit'),value:'memo',expect:{text:{[b('info')]:'Beta: memo',[a('info')]:'Waiting'}}},
      {action:'click',target:'page/desc',expect:{text:{'page/list/item/title[0]':'Beta','page/list/item/info[0]':'Waiting','page/mirror/item/title[0]':'Alpha'},
        checked:{[b('ready')]:false},selected:{[b('multi')]:['A','C']},panelState:{[b('detail')]:'closed'},visible:{[b('tooltip')]:false}}},
      {action:'click',target:'page/list/item/saveRow[0]',expect:{text:{[b('info')]:'Beta saved',[mirror('info')]:'Beta saved',[a('info')]:'Waiting'},
        checked:{[b('ready')]:true,[a('ready')]:false}}},
      {action:'click',target:'page/only',expect:{text:{'page/list/item/info[0]':'Waiting',[mirror('info')]:'Beta saved'},visible:{[b('info')]:false}}},
      {action:'click',target:'page/clear',expect:{text:{'page/list/item/info[0]':'Beta saved'},checked:{[b('ready')]:true},selected:{[b('multi')]:['A','C']}}},
    ],{layer:'browser',startPageId:'page'});
    assert.equal(scene.passed,true,JSON.stringify({message:scene.message, statuses:scene.history?.map(step=>[step.stepIndex,step.action,step.failures]),failedStep:scene.failedStep}));
    const observed=await page.evaluate(`(() => {
      const state=window.__STUDIO_APP__.state.runtimeState;
      const q=scope=>[...document.querySelectorAll('#screen-root [data-scoped-id]')].filter(el=>el.dataset.scopedId===scope);
      return {checked:q(${JSON.stringify(b('ready'))}).map(el=>el.dataset.checked),
        titleDomCount:q(${JSON.stringify(b('title'))}).length,
        authoredTemplateDomCount:q('page/list/template/title').length,
        selected:state.datasets.jobs.selectedRowIds};
    })()`);
    assert.deepEqual(observed,{checked:['true'],titleDomCount:1,authoredTemplateDomCount:0,selected:[]});
    assert.equal(studio.store.doc.contentHash,designHash);
    const result=studio.store.applyTransaction({baseRevision:studio.store.doc.revision,
      commands:[{type:'setText',pageId:'page',nodeId:'pageInfo',text:'Ordinary edit'}]});
    assert.equal(result.ok,true,JSON.stringify(result));
    assert.notEqual(studio.store.doc.contentHash,designHash);
    assert.equal(new StudioRuntimeSession(studio.store.doc).getWidgetText('page/pageInfo'),'Ordinary edit');
    const negative=await runInteractionSteps(page,studio.store.doc,[
      {action:'expect',expect:{checked:{[stateId('list','no-such-row','ready')]:false}}},
    ],{layer:'browser',startPageId:'page'});
    assert.equal(negative.passed,false);
    assert(negative.history[0]?.failures?.includes('checked:'+stateId('list','no-such-row','ready')));
  } finally {
    if(studio) await studio.close();
    rmSync(dir,{recursive:true,force:true});
  }
});
