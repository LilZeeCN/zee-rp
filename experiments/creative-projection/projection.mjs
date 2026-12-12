// Opt-in research harness. Imported by run.mjs only. Not packaged or discovered
// by production MCP. CSS/SVG authors place the scene; this adapter does not design.
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve, join } from 'node:path';
import { importHtmlToRp1Spec } from '../../scripts/html-import.mjs';
import { launchChrome } from '../../studio/cdp.mjs';
import { normalizeVectorNodeSpec } from '../../studio/vector-paths.mjs';

const validId=s=>typeof s==='string' && /^[A-Za-z][A-Za-z0-9_-]{0,55}$/.test(s);
const allKeys=(v,allowed)=>v && typeof v==='object' && !Array.isArray(v)
  && Object.keys(v).every(k=>allowed.includes(k));
const need=(test,message)=>{if(!test)throw Error(message);};

// Browser rectangles and actual CSS paint are measured, not independently hand-drawn.
// Capture just an explicitly opted-in SVG island; ordinary CSS stays on the normal DOM path.
function readIslandManifest(){
  const states=[];
  const symbols=[...document.querySelectorAll('svg[data-rp-native]')];
  if(symbols.length>12) throw Error('At most 12 deliberate SVG islands');
  for(const svg of symbols){
    const b=svg.getBoundingClientRect(), matrix=svg.getScreenCTM(), vb=svg.viewBox.baseVal, css=getComputedStyle(svg);
    if(!matrix||!svg.hasAttribute('viewBox')||svg.getAttribute('preserveAspectRatio')!=='none')
      throw Error('Use an explicit linear viewBox with preserveAspectRatio="none": '+svg.id);
    const fx=b.width/vb.width,fy=b.height/vb.height;
    if(!Number.isFinite(fx)||Math.abs(fx-fy)>.01 || fx<=0 || Math.abs(matrix.b)+Math.abs(matrix.c)>.01 ||
       Math.abs(matrix.a-fx)+Math.abs(matrix.d-fy)>.01 || Math.abs(matrix.e-(b.left-vb.x*fx))+Math.abs(matrix.f-(b.top-vb.y*fy))>.05)
      throw Error('This probe does not project skew, rotation, or nonuniform SVG scales: '+svg.id);
    const none=['filter','maskImage','clipPath'].every(name=>css[name]==='none');
    if(!none||css.mixBlendMode!=='normal'||css.opacity!=='1'||css.visibility!=='visible')
      throw Error('SVG island effects are not natively projectable: '+svg.id);
    const marks=[];
    for(const el of svg.children){
      if(['title','desc'].includes(el.localName))continue;
      if(el.localName!=='path')throw Error('Island supports direct path children only: '+el.localName);
      const a=getComputedStyle(el), r=el.getBBox(), sw=parseFloat(a.strokeWidth);
      const color=s=>{
        if(s==='none')return null;
        const m=String(s).match(/^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/);
        if(!m||m.slice(1).some(x=>Number(x)>255))throw Error('Not a solid sRGB paint: '+s);
        return '#'+m.slice(1).map(x=>Number(x).toString(16).padStart(2,'0')).join('').toUpperCase();
      };
      const fill=color(a.fill), stroke=color(a.stroke);
      if(a.display==='none'||a.transform!=='none'||a.vectorEffect!=='none'||a.filter!=='none'||a.clipPath!=='none'||a.maskImage!=='none'||
         a.strokeDasharray!=='none'||a.opacity!=='1'||a.strokeOpacity!=='1'||a.fillOpacity!=='1'||a.mixBlendMode!=='normal'||
         ['markerStart','markerMid','markerEnd'].some(name=>a[name]!=='none') ||
         (stroke && (!['round'].includes(a.strokeLinecap)||a.strokeLinejoin!=='round'||!Number.isFinite(sw)||sw<=0)))
        throw Error('Native island lacks exact projection for this effect: '+el.id);
      const pp=stroke?sw/2+1/fx:1/fx;
      if(r.x-pp<vb.x || r.y-pp<vb.y || r.x+r.width+pp>vb.x+vb.width || r.y+r.height+pp>vb.y+vb.height)
        throw Error('Artwork could be clipped; respect the island boundary: '+el.id);
      marks.push({ id:el.id,d:el.getAttribute('d'),fill,stroke,strokeWidth:stroke?sw*fx:0,
        fillRule:a.fillRule,visible:a.visibility==='visible',viewBox:{x:r.x-pp,y:r.y-pp,w:r.width+pp*2,h:r.height+pp*2},
        x:(r.x-pp-vb.x)*fx,y:(r.y-pp-vb.y)*fy,w:(r.width+pp*2)*fx,h:(r.height+pp*2)*fy });
    }
    states.push({id:svg.id,marks});
  }
  const copy=[];
  for(const el of document.querySelectorAll('[data-rp-native-copy]')){
    if(el.querySelector('a,button,input,select,textarea,svg,img'))throw Error('A measured copy region must be static: '+el.id);
    const box=el.getBoundingClientRect();
    const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
    const fragments=[];
    while(walker.nextNode()){
      const node=walker.currentNode,text=node.nodeValue.trim().replace(/\s+/g,' ');
      if(!text)continue;
      const cs=getComputedStyle(node.parentElement);
      const rg=document.createRange();rg.selectNodeContents(node);
      const rects=rg.getClientRects();
      if(rects.length!==1||cs.visibility!=='visible')throw Error('Only single positioned lines inside a measured copy island: '+el.id);
      const r=rects[0];
      const m=cs.color.match(/^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/);
      if(!m)throw Error('Only solid copy paint: '+el.id);
      const color='#'+m.slice(1).map(n=>Number(n).toString(16).padStart(2,'0')).join('').toUpperCase();
      fragments.push({text,x:r.x-box.x,y:r.y-box.y,w:r.width,h:r.height,color,fontSize:Number.parseFloat(cs.fontSize),
        fontFamily:cs.fontFamily.split(',')[0].replace(/["']/g,'').trim(),fontWeight:Number(cs.fontWeight),
        letterSpacing:Number.parseFloat(cs.letterSpacing)||0});
    }
    copy.push({id:el.id,fragments});
  }
  const contract=document.getElementById('rp-native-contract');
  return {islands:states,copy,contract:contract?.getAttribute('type')==='application/json'?contract.textContent:null};
}

function awaitFontLayout(page){
  return page.evaluate('(async()=>{await (document.fonts?.ready||Promise.resolve());return true})()');
}

export async function captureContract(file, vp){
  const chrome=await launchChrome({headless:true,width:vp.width,height:vp.height,dpr:1});
  try{
    const page=await chrome.openPage('about:blank');
    // Never execute the authored page to discover bindings. Only extract
    // geometry and JSON. The separate visual test runs our own local HTML JS.
    await page.send('Emulation.setScriptExecutionDisabled',{value:true});
    await page.navigate(pathToFileURL(resolve(file)).href);
    await page.send('Emulation.setScriptExecutionDisabled',{value:false});
    await awaitFontLayout(page);
    return await page.evaluate(`(${readIslandManifest.toString()})()`);
  }finally{await chrome.close();}
}

export async function projectHtml(file, vp, dir){
  const raw=readFileSync(file,'utf8');
  need(!/\b(?:src|href)\s*=\s*["'](?:https?:)?\/\//i.test(raw) && !/\b@import\b/i.test(raw),
    'Only the experiment’s local self-contained fixtures are supported');
  const [ordinary,manifest]=await Promise.all([
    importHtmlToRp1Spec(file,{viewport:vp,cwd:dir,assetsDir:join(dir,'assets'),fitCanvas:'viewport'}),
    captureContract(file,vp),
  ]);
  const result=applyContract(ordinary,manifest);
  return { ...result, legacySpec: ordinary.spec };
}

export function applyContract(ordinary, manifest) {
  const spec=structuredClone(ordinary.spec);
  const geometry=new Map();
  const walk=node=>{
    need(!geometry.has(node.id),'Duplicate normalized node '+node.id);
    geometry.set(node.id,node);
    for(const ch of node.children||[])walk(ch);
  };
  walk(spec.pages[0].root);
  need(manifest.islands.length>0,'No marked scene islands; no experiment performed');
  const localAssets=[];
  const projected=[];
  const round=n=>Math.round(n*1000)/1000;
  for(const {id,marks} of manifest.islands){
    const node=geometry.get(id);
    need(validId(id)&&node?.type==='image'&&marks.length>0&&marks.length<180,
      'Existing importer did not map this SVG to one opaque image: '+id);
    if(node.src)localAssets.push(node.src);
    delete node.src;
    node.type='box';node.layout='stack';node.fill='#00000000';node.children=[];
    for(const mark of marks){
      need(validId(mark.id)&&!geometry.has(mark.id)&&typeof mark.d==='string'&&mark.d.length<6400,
        'A unique editable path ID and bounded path data are required: '+mark.id);
      const {id,d,fill,stroke,strokeWidth,viewBox,fillRule,visible,x,y,w,h}=mark;
      const child={id,type:'path',x:round(x),y:round(y),w:round(w),h:round(h),
        d,viewBox,fill:fill||'#00000000',stroke:stroke||'#00000000',strokeWidth:round(strokeWidth),
        fillRule,strokeLinecap:'round',strokeLinejoin:'round',visible};
      const shape=normalizeVectorNodeSpec(child);
      need(shape.subpaths.length>0 && !shape.nativeCompatibility.fallbackReasons.length,
        'Path does not have exact editable vector support: '+id);
      node.children.push(child);geometry.set(id,child);projected.push({id,island:node.id,points:shape.subpaths.reduce((s,p)=>s+p.points.length,0)});
    }
  }
  const restoredCopy=[];
  const deindex=n=>{geometry.delete(n.id);for(const ch of n.children||[])deindex(ch);};
  for(const {id,fragments} of manifest.copy||[]){
    const node=geometry.get(id);
    need(validId(id)&&id.length<=46&&node&&['box','label','paragraph'].includes(node.type)&&fragments.length>0&&fragments.length<=24,
      'Copy overlay requires a known measured HTML region: '+id);
    for(const ch of node.children||[])deindex(ch);
    const preserved=Object.fromEntries(Object.entries(node).filter(([k])=>['id','x','y','w','h','fill','stroke','strokeWidth','borderSides','shadow','radius'].includes(k)));
    for(const k of Object.keys(node))delete node[k];
    Object.assign(node,preserved,{type:'box',layout:'stack',children:[]});
    for(const [i,fragment] of fragments.entries()){
      const childId=id+'_line_'+(i+1), f=fragment;
      need(!geometry.has(childId)&&f.text.length<=400,'Invalid copy fragment: '+childId);
      const h=Math.max(f.h+2,f.fontSize+5);
      const leaf={id:childId,type:'label',text:f.text,x:round(f.x),y:round(f.y),
        w:round(Math.max(12,f.w+5)),h:round(h),lineHeight:round(h),fontSize:f.fontSize,color:f.color,
        fontWeight:f.fontWeight,fontFamily:f.fontFamily,letterSpacing:f.letterSpacing,wrap:false};
      node.children.push(leaf);geometry.set(childId,leaf);
      restoredCopy.push({id:childId,text:leaf.text,x:leaf.x,y:leaf.y});
    }
  }
  need(typeof manifest.contract==='string'&&manifest.contract.length<20000,'Missing bounded authored action contract');
  const bindings=JSON.parse(manifest.contract);
  need(allKeys(bindings,['click'])&&allKeys(bindings.click,Object.keys(bindings.click||{})),'Expected an object with a click action map');
  need(Object.keys(bindings.click).length>=1&&Object.keys(bindings.click).length<=20,'Need between 1 and 20 intentional event sources');
  const actions=[];
  for(const [id,list] of Object.entries(bindings.click)){
    const btn=geometry.get(id);
    need(validId(id)&&btn?.type==='button'&&Array.isArray(list)&&list.length&&list.length<=16,
      'Expected a native button and a bounded list of actions: '+id);
    need(!btn.on?.click,'The same button already has imported behavior: '+id);
    for(const a of list){
      need(allKeys(a,['type','target','text'])&&validId(a.target)&&geometry.has(a.target),
        'Unrecognized action or actual scene target');
      if(a.type==='set-text') {
        need(['label','paragraph','button'].includes(geometry.get(a.target).type) &&
          typeof a.text==='string'&&a.text.length>0&&a.text.length<=400&&!['=','[[','\\='].some(prefix=>a.text.startsWith(prefix)), 'Target needs literal editable text');
      } else need(['show','hide'].includes(a.type)&&!Object.hasOwn(a,'text'),'This bridge supports only show/hide/set-text');
      actions.push({event:id,...a});
    }
  }
  const geometryOnly=structuredClone(spec);
  for(const [id,list] of Object.entries(bindings.click)){
    const btn=geometry.get(id);btn.on={...(btn.on||{}),click:structuredClone(list)};
  }
  // No input artwork is stretched into a page snapshot. Other imported real
  // media retain their separate assets. The control snapshot is kept by runner.
  return {spec,geometryOnly,report:{projected,restoredCopy,actions,removedRasterIslands:localAssets.length,
    legacyRasterizedSvgCount:ordinary.summary.svgCount,legacySignals:ordinary.summary.behaviorReport,
    boundary:'Fixed measured viewport, linear SVG path islands and explicit click actions. No JS or CSS feature parity claim.'}};
}

export function saveSpec(directory,name,spec){
  const path=join(directory,name+'.json');writeFileSync(path,JSON.stringify(spec,null,2)+'\n');return path;
}
