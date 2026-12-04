import test from 'node:test';
import assert from 'node:assert/strict';
import { bindDesignContract } from '../scripts/design-contract.mjs';

const contract={facts:['03:15'],initial:'Stopped',actions:[{id:'play',label:'Review loop',result:'Loop',caseLabel:'Switch to loop'},{id:'stop',label:'Full mix',result:'Stopped'}]};
const root={id:'root',type:'box',children:[
  {id:'t',type:'label',x:300,fontSize:64},{id:'time',type:'label'},
  {id:'rise',type:'button',x:340,fill:'#32476D'}, {id:'fall',type:'button'},
]};
const fixture=()=>({language:'rp/1',target:9,pages:[{id:'home',root:structuredClone(root)}]});
const bindings={status:'home/t',facts:['home/time'],actions:{play:'home/rise',stop:'home/fall'}};

test('one frozen contract binds two unrelated native compositions without editing design geometry, color or original source',()=>{
  const a=fixture(), b=fixture();
  b.pages[0].root.children[0].x=60;
  b.pages[0].root.children[2].fill='#DA4D04';
  const compiledA=bindDesignContract(contract,a,bindings);
  const compiledB=bindDesignContract(contract,b,bindings);
  assert.deepEqual(compiledA.steps,compiledB.steps);
  const [mode,,button]=compiledA.spec.pages[0].root.children;
  assert.deepEqual(mode,{id:'t',type:'label',x:300,fontSize:64,text:'Stopped',name:'Current mode'});
  assert.equal(compiledB.spec.pages[0].root.children[2].fill,'#DA4D04');
  assert.equal(compiledB.spec.pages[0].root.children[0].x,60);
  assert.deepEqual(button.on.click.cases,[{label:'Switch to loop',actions:[{type:'set-text',target:'t',text:'Loop'}]}]);
  assert.ok(!Object.hasOwn(a.pages[0].root.children[2],'onClick'));
  assert.equal(compiledA.steps.filter(step=>step.action==='click').length,2);
});

test('no silent binding to image, hidden text, ambiguous ids or pre-existing behavior',()=>{
  for(const bad of [
    r=>r.children[0].type='image',
    r=>r.children[1].hidden=true,
    r=>r.visible=false,
    r=>r.children[2].goto='next',
    r=>r.children[2].onClick=[],
    r=>r.children[3].id='rise',
  ]){
    const spec=fixture();bad(spec.pages[0].root);
    assert.throws(()=>bindDesignContract(contract,spec,bindings));
  }
  assert.throws(()=>bindDesignContract(contract,fixture(),{...bindings,facts:[]}),/all facts/);
  assert.throws(()=>bindDesignContract({...contract,initial:'=notLiteral'},fixture(),bindings),/literal design contract/);
  assert.throws(()=>bindDesignContract(contract,fixture(),{...bindings,actions:{play:'home/rise',stop:'home/rise'}}),/Duplicate/);
});

test('declared comparable facts cannot invert their type hierarchy, and exact sizes become browser checks',()=>{
  const canv=fixture();
  canv.pages[0].root.children[1].fontSize=24;
  canv.pages[0].root.children.push({id:'other',type:'label',fontSize:48});
  const invariants={...contract,facts:['03:15','02:59'],typographicPriority:[{lead:2,over:1}]};
  const places={...bindings,facts:['home/time','home/other']};
  const r=bindDesignContract(invariants,canv,places);
  assert.deepEqual(r.steps.filter(s=>s.expect?.fontSize).map(s=>s.expect.fontSize),[24,48]);
  assert.throws(()=>bindDesignContract({...invariants,typographicPriority:[{lead:1,over:2}]},canv,places),/priority inverted/);
  assert.throws(()=>bindDesignContract({...invariants,typographicPriority:[{lead:3,over:2}]},canv,places),/1-based/);
});

test('audition cannot publish a look-only mockup or spill private evidence into the blind folder',async()=>{
  const { auditionDesign }=await import('../scripts/design-audition.mjs');
  const base={label:'A',page:'Initial',cwd:'/not-touched/anon/private',visualDirectory:'/not-touched/anon',checkpoint:2};
  const click={action:'click',target:'home/action'};
  const expect={action:'expect',target:'home/fact',expect:{text:'done'}};
  await assert.rejects(auditionDesign({...base,steps:[expect,expect]}),/requires a real action/);
  await assert.rejects(auditionDesign({...base,steps:[click,expect],checkpoint:1}),/checkpoint must follow/);
  await assert.rejects(auditionDesign({...base,steps:[click,expect]}),/Keep private/);
});
