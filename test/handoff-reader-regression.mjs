import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';import {join} from 'node:path';
import {generatePrototype} from '../scripts/mcp-tools.mjs';import {readRp} from '../scripts/rp-read.mjs';
test('binary action summary preserves select-option vs shape selection vs checkbox state',t=>{
 const cwd=mkdtempSync(join(tmpdir(),'zee-native-reader-'));t.after(()=>rmSync(cwd,{recursive:true,force:true}));
 const source=join(cwd,'form.json'),rp=join(cwd,'form.rp');
 const data={language:'rp/1',target:9,pages:[{id:'page',name:'登记',canvas:[520,320],root:{type:'box',layout:'stack',id:'root',children:[
  {id:'flag',type:'checkbox',text:'已核对',x:12,y:12,w:140,h:32},
  {id:'note',type:'label',name:'提示',text:'库存',x:12,y:54,w:140,h:32},
  {id:'list',type:'combobox',name:'去向',options:['存放','返修'],x:12,y:95,w:130,h:32},
  {id:'apply',type:'button',name:'登记去向',text:'登记去向',x:12,y:150,w:150,h:40,onClick:[
   {type:'set-check',target:'flag',checked:true},{type:'set-selected',target:'note',selected:true},{type:'set-option',target:'list',value:'返修'}]}
 ]}}]};
 writeFileSync(source,JSON.stringify(data));const build=generatePrototype({source,output:rp,cwd});assert.equal(build.status,'completed',JSON.stringify(build.diagnostics));
 const button=readRp(readFileSync(rp),{full:true,includeUsage:true}).pages[0].widgets.find(w=>w.name==='登记去向');
 const actions=button.interactions.find(e=>e.event==='OnClick').cases[0].actions;
 assert.deepEqual(actions.map(a=>a.type),['set-check','set-selected','set-option']);
 assert.match(actions[1].human,/set-selected 提示（SetCheckState）/);assert.match(actions[2].human,/set-option 去向（SetSelectedOption）/);
});
