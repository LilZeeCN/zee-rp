import test from 'node:test';import assert from 'node:assert/strict';import {mkdtempSync,readFileSync,rmSync} from 'node:fs';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {createEmptyStudioDocument} from '../studio/document.mjs';import {StudioDocumentStore} from '../studio/commands.mjs';import {exportStudioDocumentToRp} from '../studio/export-rp.mjs';import {readNativeWidgetMap} from '../scripts/native-widget-identity.mjs';import {readRp} from '../scripts/rp-read.mjs';

test('Studio naming commands preserve authorship even when display name equals logical ID',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'zee-studio-explicit-name-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const doc=createEmptyStudioDocument({domain:'web'});doc.pages[0].anonymousStatic=true;const store=new StudioDocumentStore(doc);
 const n=(id,y,extra={})=>({type:'label',id,text:id,x:18,y,w:140,h:30,...extra});
 const added=store.applyTransaction({commands:[{type:'addNode',node:n('byAdd',20,{name:'byAdd'})},{type:'addNode',node:n('implicit',55)},{type:'addNode',node:n('byRename',90)},{type:'addNode',node:n('byProperty',125)},{type:'addNode',node:n('empty',160,{name:'was-named'})},{type:'addNode',node:{type:'box',id:'nested',layout:'stack',x:200,y:20,w:220,h:80,children:[n('nestedLabel',5,{name:'nestedLabel'})]}}]});assert(added.ok,JSON.stringify(added));
 const edit=store.applyTransaction({commands:[{type:'renameNode',nodeId:'byRename',name:'byRename'},{type:'setProperties',nodeId:'byProperty',properties:{name:'byProperty'}},{type:'renameNode',nodeId:'empty',name:''}]});assert(edit.ok,JSON.stringify(edit));
 const rp=join(dir,'studio-names.rp');const exported=await exportStudioDocumentToRp(store.doc,{projectDir:dir,outRpPath:rp});assert(exported.threeZerosPassed);
 const symbols=readNativeWidgetMap(rp).symbols,widgets=readRp(readFileSync(rp)).pages[0].widgets;
 for(const id of ['byAdd','byRename','byProperty','nestedLabel','implicit','empty']){const sym=symbols.find(s=>s.id===`home/${id}`);assert(sym,id);const actual=widgets.find(w=>w.guid===sym.native[0].guid);assert(actual,id);assert.equal(actual.name,['implicit','empty'].includes(id)?'':id,id);}
 const spec=JSON.parse(readFileSync(exported.sourcePath));const children=spec.pages[0].root.children;assert(!Object.hasOwn(children.find(n=>n.id==='implicit'),'name'));assert.equal(children.find(n=>n.id==='empty').name,'');
});
