import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { generatePrototype } from '../scripts/mcp-tools.mjs';
import { readRp } from '../scripts/rp-read.mjs';
import { reuseNativeFlow } from '../scripts/reuse-native-flow.mjs';

test('native flow keeps original pages and external links but reconnects both directions in the cloned flow',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'zee-flow-test-'));
  try{
    const rp=join(dir,'source.rp'),output=join(dir,'variant.rp');
    const gen=generatePrototype({output:rp,cwd:dir,rp1:[
      'rp/1 target=9 name="Flow"',
      'page #a name="Home"',
      '  box #root [400x500] layout=column gap=12 padding=16',
      '    label #title [340x28] "Existing home"',
      '    button #go [160x40] "Go" goto="b"',
      '    button #help [160x40] "Help" goto="c"',
      'page #b name="Detail"',
      '  box #body [400x500] layout=column gap=12 padding=16',
      '    label #title [340x28] "Detail"',
      '    button #back [160x40] "Back" goto="a"',
      'page #c name="Help center"',
      '  box #helpbody [400x500] layout=column gap=12 padding=16',
      '    label #info [340x28] "Ask for help"',
      '    button #cancel [160x40] "Cancel" goto="a"',
    ].join('\n')});
    assert.equal(gen.status,'completed',JSON.stringify(gen.diagnostics));
    const source=readFileSync(rp);
    const plan={pages:[{from:'Home',to:'Refund home',text:[{target:{text:'Existing home'},value:'Refund'}]},
      {from:'Detail',to:'Refund detail'}],scenarios:[{name:'roundtrip',start:'Home',steps:[
      {action:'click',target:{text:'Go'}},{action:'expect',expect:{page:'Refund detail'}},
      {action:'click',from:'Detail',target:{text:'Back'}},{action:'expect',expect:{page:'Refund home'}}]}]};
    const received=[];
    const out=await reuseNativeFlow({source:rp,output,plan},{verify:async input=>{
      assert.equal(existsSync(output),false);received.push(input);
      return {status:'completed',engine:'official',passed:input.steps.length,total:input.steps.length,final:{page:'Refund home'}};
    }});
    assert.deepEqual(out.internalLinksRebound.map(x=>[x.from,x.to]).sort(),[['Detail','Refund detail'],['Home','Refund home']]);
    assert.ok(out.structure.originalRecordsByteIdentical>0);
    assert.equal(received[0].page,'Refund home');
    const model=readRp(readFileSync(output),{includeUsage:true});
    const find=(name,text)=>model.pages.find(p=>p.name===name).widgets.find(w=>w.text===text);
    const action=(name,text)=>find(name,text).interactions.flatMap(e=>e.cases.flatMap(c=>c.actions.map(a=>a.human)))[0];
    assert.equal(received[0].steps[0].target.guid,find('Refund home','Go').guid);
    assert.equal(received[0].steps[2].target.guid,find('Refund detail','Back').guid);
    assert.notEqual(find('Refund home','Go').guid,find('Home','Go').guid);
    assert.ok(find('Refund home','Refund'));
    assert.match(action('Home','Go'),/Detail/);
    assert.match(action('Refund home','Go'),/Refund detail/);
    assert.match(action('Refund detail','Back'),/Refund home/);
    assert.match(action('Refund home','Help'),/Help center/);
    assert.deepEqual(readFileSync(rp),source);
    const failure=join(dir,'failed.rp');
    await assert.rejects(reuseNativeFlow({source:rp,output:failure,plan},{verify:async()=>({status:'failed'})}),/Official scenario failed/);
    assert.equal(existsSync(failure),false);
    await assert.rejects(reuseNativeFlow({source:rp,output:failure,plan:{pages:[{from:'Home',to:'A'},{from:'Detail',to:'a'}]}}),/Duplicate/);
    assert.equal(existsSync(failure),false);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
