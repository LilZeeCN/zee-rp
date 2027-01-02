import test from 'node:test';import assert from 'node:assert/strict';import{mkdtempSync,readFileSync,writeFileSync,rmSync,copyFileSync,mkdirSync}from'node:fs';import{join}from'node:path';import{tmpdir}from'node:os';import{generatePrototype}from'../scripts/mcp-tools.mjs';import{generateCreativeDesign}from'../studio/creative-delivery.mjs';import{readRp}from'../scripts/rp-read.mjs';import{readNativeWidgetMap}from'../scripts/native-widget-identity.mjs';import{verifyOfficialPreview}from'../scripts/authoring-workflow.mjs';import{importToStudioDocument}from'../studio/document.mjs';import{exportStudioDocumentToRp}from'../studio/export-rp.mjs';
test('explicit empty display name preserves unique source identity and native readback',async t=>{
 const cwd=mkdtempSync(join(tmpdir(),'zee-anonym-'));t.after(()=>rmSync(cwd,{recursive:true,force:true}));
 const html='<title>空名称检查</title><style>body{margin:0;font:16px Arial}div,button{position:absolute;height:32px}#a{top:12px;left:12px;width:120px}#b{top:56px;left:12px;width:120px}#out{top:100px;left:12px;width:120px}#go{top:144px;left:12px;width:120px}.ornament{top:12px;left:180px;width:20px;background:#123456}</style><div id="a">静态标题</div><div id="b">静态说明</div><div id="out">初始</div><button id="go">切换</button><div class="ornament"></div>';
 const rp=join(cwd,'test.rp'),frozen=await generateCreativeDesign({cwd,output:rp,design:{html,viewport:{width:480,height:320}}});assert.equal(frozen.status,'awaiting-mapping');
 const design={draft:frozen.draft,mapping:{pages:{page_1:{names:{a:'',b:'',go:'切换按钮',out:'输出结果'},click:{go:[{type:'set-text',target:'out',text:'完成'}]}}}}};
 const gen=await generateCreativeDesign({cwd,output:rp,design});assert.equal(gen.status,'completed',JSON.stringify(gen).slice(0,2500));
 const r=readRp(readFileSync(rp),{full:true,includeLayout:true});const {symbols}=readNativeWidgetMap(rp);const names=['a','b'].map(id=>symbols.find(s=>s.id===`page_1/${id}`));assert(names.every(s=>s&&s.display===''&&s.officialId));assert.notEqual(names[0].officialId,names[1].officialId);for(const s of names){const ref=s.native[0];assert.equal(r.pages[0].widgets.find(w=>w.id===ref.id).name,'');}assert.equal(r.duplicates.filter(x=>x.name==='').length,0);const decoration=symbols.find(s=>s.id.startsWith('page_1/html_box_')&&s.display==='');assert(decoration?.officialId);assert(!names.some(n=>n.officialId===decoration.officialId));
 const source=JSON.parse(readFileSync(join(rp+'.source','source.json')));assert(source.pages[0].root.children.some(n=>n.id==='a'&&n.name===''));
 const direct=join(cwd,'direct.rp');const specFile=join(cwd,'direct.json');writeFileSync(specFile,JSON.stringify(source));const d=generatePrototype({cwd,source:specFile,output:direct,compact:false});assert.equal(d.status,'completed',JSON.stringify(d).slice(0,2000));assert.equal(readRp(readFileSync(direct),{full:true}).pages[0].widgets.filter(w=>w.name==='').length,3);
 const bare=join(cwd,'bare.rp');copyFileSync(rp,bare);const studioDir=join(cwd,'studio');mkdirSync(studioDir);const imported=importToStudioDocument(bare,{projectDir:studioDir});const anonymous=[];const visit=n=>{if(n.name==='')anonymous.push(n);for(const c of n.children??[])visit(c)};visit(imported.pages[0].root);assert.equal(anonymous.length,3);assert.notEqual(anonymous[0].id,anonymous[1].id);const changed=anonymous.find(n=>n.text==='静态标题');assert(changed);changed.text='人工修改';const reexport=await exportStudioDocumentToRp(imported,{projectDir:studioDir,outRpPath:join(cwd,'reexport.rp')});assert(reexport.threeZerosPassed);const edited=readRp(readFileSync(reexport.outRpPath),{full:true});assert.equal(edited.pages[0].widgets.filter(w=>w.name==='').length,3);assert.equal(edited.pages[0].widgets.find(w=>w.text==='人工修改').name,'');assert.equal(edited.pages[0].widgets.find(w=>w.text==='静态说明').name,'');
 const steps=[{action:'expect',target:'a',expect:{text:'静态标题'}},{action:'expect',target:'b',expect:{text:'静态说明'}},{action:'expect',target:decoration.id,expect:{visible:true}},{action:'click',target:'go'},{action:'expect',target:'out',expect:{text:'完成'}}];
 if(process.env.ZEE_TEST_OFFICIAL_NATIVE==='1'){const result=await verifyOfficialPreview({cwd,rp,source:join(rp+'.source','source.json'),engine:'official',steps,noCache:true,fast:true,proofDirectory:false});assert.equal(result.status,'completed',JSON.stringify(result).slice(-2500));assert.equal(result.passed,steps.length);}
 const bad=structuredClone(design);bad.mapping.pages.page_1.names.out='';const rejected=await generateCreativeDesign({cwd,output:join(cwd,'bad.rp'),design:bad});assert.equal(rejected.status,'failed');assert.match(JSON.stringify(rejected),/E_ANONYMOUS_WIDGET/);
});

test('HTML-first implicit static names reevaluate by symbolic role and never erase explicit names',async t=>{
 const cwd=mkdtempSync(join(tmpdir(),'zee-anonym-policy-'));t.after(()=>rmSync(cwd,{recursive:true,force:true}));
 const html=`<title>状态与名称回归</title><style>body{margin:0;font:16px Arial}div,button{position:absolute;left:10px;width:200px;height:28px}#title{top:10px}#decoration{top:45px;background:#124567}#same{top:80px}#human{top:115px}#state{top:150px}#value{top:185px}#toggle{top:220px}#plain{top:255px}</style><div id="title">静态主标题</div><div id="decoration"></div><div id="same">同ID命名</div><div id="human">原创业务名</div><div id="state">红字状态</div><div id="value">初始结果</div><button id="toggle">切换</button><button id="plain">未绑定按钮</button>`;
 const rp=join(cwd,'policy.rp');const frozen=await generateCreativeDesign({cwd,output:rp,design:{html,viewport:{width:480,height:320}}});assert.equal(frozen.status,'awaiting-mapping');
 const mapping={pages:{page_1:{names:{same:'same',human:'作者明确命名'},styles:{state:{selected:{color:'#FF0000'}}},click:{toggle:[{type:'set-text',target:'value',text:'已经切换'}]}}}};
 const gen=await generateCreativeDesign({cwd,output:rp,design:{draft:frozen.draft,mapping}});assert.equal(gen.status,'completed',JSON.stringify(gen).slice(0,2500));
 const model=readRp(readFileSync(rp),{includeLayout:true,full:true}).pages[0];const symbols=readNativeWidgetMap(rp).symbols;
 const symbol=id=>symbols.find(s=>s.id===`page_1/${id}`);const widget=id=>model.widgets.find(w=>w.guid===symbol(id).native[0].guid);
 for(const id of ['title','decoration']){assert.equal(symbol(id).display,'');assert.equal(widget(id).name,'');assert(symbol(id).officialId);}
 assert.notEqual(symbol('title').officialId,symbol('decoration').officialId);assert.equal(widget('same').name,'same');assert.equal(widget('human').name,'作者明确命名');for(const id of ['state','value','toggle','plain'])assert(widget(id).name,id);
 const spec=JSON.parse(readFileSync(join(rp+'.source','source.json')));assert.equal(spec.pages[0].anonymousStatic,true);const byId=id=>spec.pages[0].root.children.find(n=>n.id===id);assert(!Object.hasOwn(byId('title'),'name'));assert(!Object.hasOwn(byId('decoration'),'name'));assert.equal(byId('same').name,'same');
 const steps=[{action:'expect',target:'title',expect:{text:'静态主标题'}},{action:'expect',target:'decoration',expect:{visible:true}},{action:'click',target:'toggle'},{action:'expect',target:'value',expect:{text:'已经切换'}}];
 if(process.env.ZEE_TEST_OFFICIAL_NATIVE==='1'){const result=await verifyOfficialPreview({cwd,rp,source:join(rp+'.source','source.json'),engine:'official',steps,noCache:true,fast:true,proofDirectory:false});assert.equal(result.status,'completed',JSON.stringify(result).slice(-2500));assert.equal(result.passed,steps.length);}
 const studioDoc=importToStudioDocument(gen.source,{projectDir:rp+'.source'});const go=studioDoc.pages[0].root.children.find(n=>n.id==='toggle');go.on.click.push({type:'set-text',target:'title',text:'现在是交互目标'});const reexport=await exportStudioDocumentToRp(studioDoc,{projectDir:rp+'.source',outRpPath:join(cwd,'changed.rp')});assert(reexport.threeZerosPassed);const rebuilt=readNativeWidgetMap(reexport.outRpPath).symbols;assert(rebuilt.find(s=>s.id==='page_1/title').display);assert.equal(rebuilt.find(s=>s.id==='page_1/decoration').display,'');assert.equal(rebuilt.find(s=>s.id==='page_1/same').display,'same');
 if(process.env.ZEE_TEST_OFFICIAL_NATIVE==='1'){const result=await verifyOfficialPreview({cwd,rp:reexport.outRpPath,source:reexport.sourcePath,engine:'official',steps:[{action:'click',target:'toggle'},{action:'expect',target:'title',expect:{text:'现在是交互目标'}}],noCache:true,fast:true,proofDirectory:false});assert.equal(result.status,'completed',JSON.stringify(result).slice(-2000));assert.equal(result.passed,2);}
});

test('HTML-first interactive nodes get readable names without technical prefixes and wrapper layers are humanized',async t=>{
 const cwd=mkdtempSync(join(tmpdir(),'zee-readable-names-'));t.after(()=>rmSync(cwd,{recursive:true,force:true}));
 const html=`<title>自动可读命名回归</title><style>*{box-sizing:border-box}body{margin:0;font:14px Arial}div,button,input{position:absolute}#heading{left:12px;top:10px;width:200px;height:24px}#ornament{left:240px;top:10px;width:24px;height:24px;background:#336699}#card_search{left:12px;top:44px;width:260px;height:44px;background:#F1F5F9;border:1px solid #CBD5E1}#card_search span{left:10px;top:12px;width:180px;height:20px}#icon_bell{left:284px;top:44px;width:36px;height:36px;background:#FFFFFF;border:1px solid #CBD5E1}#dup_a{left:12px;top:104px;width:100px;height:32px}#dup_b{left:124px;top:104px;width:100px;height:32px}#kw_input{left:12px;top:150px;width:220px;height:34px}</style><div id="heading">纯静态标题</div><div id="ornament"></div><div id="card_search" role="link"><span>搜索网盘文件</span></div><div id="icon_bell" role="link" aria-label="消息通知"><span>›</span></div><button id="dup_a">确定</button><button id="dup_b">确定</button><input id="kw_input" placeholder="输入关键词">`;
 const rp=join(cwd,'readable.rp');
 const frozen=await generateCreativeDesign({cwd,output:rp,design:{html,viewport:{width:480,height:320}}});
 assert.equal(frozen.status,'awaiting-mapping');
 const mapping={pages:{page_1:{click:{card_search:[{type:'set-text',target:'heading',text:'已点击'}],icon_bell:[{type:'set-text',target:'heading',text:'通知'}]}}}}
 const gen=await generateCreativeDesign({cwd,output:rp,design:{draft:frozen.draft,mapping}});
 assert.equal(gen.status,'completed',JSON.stringify(gen).slice(0,2500));
 const page=readRp(readFileSync(rp),{full:true}).pages[0];
 const named=page.widgets.map(w=>w.name).filter(Boolean);
 assert.equal(named.filter(n=>/^(?:bg-|grp-|btn-|txt-|img-|inp-|frame-)/.test(n)).length,0,'unexpected technical names: '+JSON.stringify(named));
 assert(named.includes('搜索网盘文件'),JSON.stringify(named));
 assert(named.includes('搜索网盘文件_底板'),JSON.stringify(named));
 assert(named.includes('消息通知'),JSON.stringify(named));
 assert(named.includes('消息通知_底板'),JSON.stringify(named));
 assert(named.includes('确定')&&named.includes('确定 2'),JSON.stringify(named));
 assert(named.includes('输入关键词'),JSON.stringify(named));
 const spec=JSON.parse(readFileSync(join(rp+'.source','source.json')));
 const byId=id=>spec.pages[0].root.children.find(n=>n.id===id);
 assert(!Object.hasOwn(byId('ornament'),'name'),'static ornament stays anonymous');
 const ornamentSym=readNativeWidgetMap(rp).symbols.find(s=>s.id==='page_1/ornament');
 assert.equal(ornamentSym.display,'');
});

test('RP/1 interactive box without explicit name humanizes its generated bg- wrapper instead of leaking bg-grp-',t=>{
 const cwd=mkdtempSync(join(tmpdir(),'zee-rp1-wrapper-'));t.after(()=>rmSync(cwd,{recursive:true,force:true}));
 const source=join(cwd,'spec.json'),output=join(cwd,'spec.rp');
 writeFileSync(source,JSON.stringify({language:'rp/1',target:9,pages:[{id:'p1',name:'测试',canvasRoot:true,anonymousStatic:true,canvas:{w:390,h:300},root:{id:'root',type:'box',layout:'stack',w:390,h:300,children:[{id:'search_bar',type:'box',layout:'stack',x:16,y:16,w:240,h:40,fill:'#F1F5F9',on:{click:[{type:'set-text',target:'out',text:'ok'}]},children:[{id:'out',type:'label',x:12,y:10,w:120,h:20,text:'搜索'}]}]}}]}));
 const res=generatePrototype({cwd,source,output,compact:false});
 assert.equal(res.status,'completed',JSON.stringify(res).slice(0,2500));
 const names=readRp(readFileSync(output),{full:true}).pages[0].widgets.map(w=>w.name).filter(Boolean);
 assert(!names.some(n=>n.startsWith('bg-grp-')||n.startsWith('bg-box-')),'leaked raw bg wrapper: '+JSON.stringify(names));
 assert(names.includes('grp-search_bar_底板'),JSON.stringify(names));
});
