// Fixed-viewport CSS/SVG is measured once. This adapter has no layout presets.
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { lstatSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { assertNotProtected, assertWritable, resolveWorkDir } from './engine.mjs';
import { extractInBrowserDom, normalizeHtmlSnapshot, promoteHtmlTables } from './html-import.mjs';
import { launchChrome } from '../studio/cdp.mjs';
import { decodePng } from '../studio/png-decode.mjs';
import { normalizeVectorNodeSpec } from '../studio/vector-paths.mjs';

const HTML_BYTES=2*1024*1024;
const MAX_DESIGN_PAGES=64;
const NATIVE_BYTES=128*1024;
const validId=s=>typeof s==='string' && /^[A-Za-z_][A-Za-z0-9_-]{0,55}$/.test(s) && !['__proto__','prototype','constructor','root'].includes(s);
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const allKeys=(v,allowed)=>object(v)&&Object.keys(v).every(k=>allowed.includes(k));
const fail=(code,message)=>{throw Object.assign(Error(message),{code});};
const need=(test,message,code='E_DESIGN_CONTRACT')=>{if(!test) fail(code,message);};
const goodName=(name,id)=>name===undefined ? id : (
  need(typeof name==='string' && name.trim() && name.length<=80 && !/[\u0000-\u001f\u007f]/.test(name),'Name must be 1–80 printable characters: '+id,'E_DESIGN_NAME'),name.trim()
);
const goodWidgetName=(name,id)=>name===''?'':goodName(name,id);
const safeKeys = ['id','name','html','source','viewport'];
const dataType = v=>v===null || ['number','string','boolean'].includes(typeof v);
const round=n=>Math.round(n*1000)/1000;

// The exact per-page / native declaration is returned on demand by studio_describe.
export const DESIGN_INPUT_SCHEMA = {type:'object'};

export const DESIGN_AUTHORING = {
  defaultFor:'新建或重新设计：先根据用户任务自由写普通 HTML/CSS/SVG，不读成品模板或先设计 Axure 控件。',
  editExisting:'既有项目用 studio_command / revise_prototype 局部修改，不重投影覆盖。',
  author:'优先把真实内容、状态与构图做好。第一步只提交静态 HTML；不要求原生占位、类型标记、组件库或视觉模板。',
  call:'generate_prototype({output,design:{html 或 source,viewport:{width,height}}})；多页用 design.pages。得到冻结稿后再处理映射。',
  studio:'studio_open_project({projectDir,design}) 采用同一两步流程，第二步才建立新画布。',
};
const SLOT_TYPES=Object.freeze(['repeater','dynamic-panel','input','checkbox','radio','combobox','listbox','table']);
const NATIVE_CARD=Object.freeze({
  repeater:'同一行结构承载可操作的真实数据；视觉相似不是证据。',
  'dynamic-panel':'同页 Tab 或弹层切换用 DynamicPanel 动态面板，给每个业务状态命名。',
  input:'普通 HTML 单行文本输入可投影为原生 TextBox。',
  textarea:'普通 HTML 文本域可投影为原生 TextArea；多行加 maxLength 目前不支持严格原生投影。',
  checkbox:'独立二值选择；确认初值和点击后的状态。',
  radio:'同组互斥选择。',combobox:'有限选项的下拉选择。',
  listbox:'真实 HTML 列表式 select（size 或 multiple）可保留原生列表框；普通下拉不会被误换。',
  table:'普通 HTML <table> 的规则静态文字网格自动生成原生 Table 与 TableCell。合并格、嵌套控件和交互行保留各自结构。分页、筛选用 repeater。',
  master:'跨页重复底栏、侧栏用 RP/1 Master 母版复用，HTML 映射不会自动合并相似区域。',
  folder:'按角色或业务模块分组页面。用 folder 指定原生页面树文件夹，嵌套路径用名称数组。',
  'adaptive-view':'需要真实自适应视图时使用完整 RP/1；冻结画板按既定视口测量。',
  vectors:'mapping.autoVectors:true 将简单单色小图标提升为可编辑 path，复杂 SVG 保留独立图片。',
  actions:'整张卡片、导航项在容器上挂一次 click，保留原生 Group 组合。条件分支写独立业务名。',
});
export function describeNativeHtmlDesign({name,draft,cwd}={}) {
  if(draft===undefined){
    need(!name,'Freeze the ordinary HTML first, then request an exact native mapping contract','E_DESIGN_FREEZE_REQUIRED');
    return {...DESIGN_AUTHORING,stage:'author-html'};
  }
  const {draft:sealed}=readFrozenDesign(draft,cwd);
  if(name!==undefined)need(Object.hasOwn(NATIVE_CARD,name),'Unknown native mapping capability: '+name);
  const details={
    table:'静态表用 border-collapse:collapse 或 border-spacing:0，边框放在 th/td 上。mapping:{} 即可。指定 slots[表ID]={type:"table",id:表ID} 可要求精确转换，无法转换会报错。',
    repeater:'mapping.pages[pageId].repeaters[anchorId]={id,name,reason,dataset,key,rows:[首屏直接子行ID（数据顺序）],pageSize:可选且等于首屏行数,fields:{第一行ID:列名 或 {column:列名,property:"text"|"value"|"checked"|"selected"}}}。mapping.native.datasets 提供全部数据（最多300行）。省略 pageSize 时必须逐行对应全部数据。同型等节距、数据与原稿初值一致才提升。不需改写 HTML。',
    'dynamic-panel':'mapping.pages[pageId].slots[anchorId] 是同 ID 的原生 dynamic-panel。states 第一项只给 {id,name}：直接保留原稿区域作为初态；其余状态可声明可编辑 root。',
    master:'完整 RP/1 用 masters.nav={name,w,h,root} 定义一次，在 stack 页面用 master:{master:"nav",x:0,y:774} 引用。共同导航放母版，页面内容与动态面板留在页面。',
    folder:'mapping.pages[pageId].folder="学生端" 或 ["管理后台","审核"]。RP/1 用 page.folder，链接仍指向页面 ID。移动页默认居中，mapping.pages[pageId].alignment 可设 left 或 center。普通页默认鼠标，显式 nativeViewer:{w:390,h:844} 开启设备预览。',
    vectors:'mapping.autoVectors=true 或 mapping.pages[pageId].autoVectors=true。等比 viewBox、最大 48px、单色、无特效，每页 ≤4000 点。vectors:[SVG ID] 优先且要求严格保真，查看 projected 的 automatic 与 points。',
    actions:'mapping.pages[pageId].click={card0:[{type:"link",page:"detail"}]} 可绑定按钮、a 或 role=link 的整组子元素。单分支可不写 label，多分支分别命名。也可 on={节点ID:{click:{cases:[{label,when,actions},…]}}}、pageOn。使用 data-filter/data-clear-filter → {target:{ref:中继器ID}}；用 names={ID:业务名} 只改交接名称。',
  };
  return {stage:'map-native',draft:sealed,capabilities:name?{[name]:NATIVE_CARD[name]}:NATIVE_CARD,
    ...(name?{guidance:details[name]??'Use mapping.pages[pageId].slots[anchorId], with a real RP/1 node, same ID; the measured box owns its geometry.'}:{}),
    input:'generate_prototype({output,design:{draft,mapping:{autoVectors,native:{datasets,variables},pages:{[pageId]:{folder,alignment,nativeViewer,names,repeaters,slots,vectors,autoVectors,initial,styles,click,on,pageOn}}}}})；不需要原生提升时 mapping:{}。不要靠长相转换。',
    limits:'无法保留用户明确的原生语义就停止，诊断或建议完整 RP/1；不执行网页脚本。选择后发真实点击验证，不把映射当作审美或官方 Axure 证明。'};
}

function pageInput(input,cwd) {
  need(allKeys(input,safeKeys),'Design page only accepts id/name/html/source/viewport');
  need((typeof input.html==='string')!==(typeof input.source==='string'),'Each design page requires exactly one html or source');
  let html=input.html;
  if (typeof input.source==='string') {
    const source=input.source.trim();
    need(source && !/^(?:https?|file|data):/i.test(source) && /\.html?$/i.test(source),'Design source must be a local .html file','E_DESIGN_SOURCE');
    const lexical=isAbsolute(source)?source:resolve(resolveWorkDir(cwd),source);
    assertNotProtected(lexical);
    const file=realpathSync(lexical);
    assertNotProtected(file);
    const stat=statSync(file);
    need(stat.isFile()&&stat.size<=HTML_BYTES,'Design HTML must be a regular file up to 2 MiB','E_DESIGN_SIZE');
    try {html=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(readFileSync(file));}
    catch {fail('E_DESIGN_ENCODING','HTML source must be valid UTF-8');}
  }
  need(typeof html==='string' && html.trim() && Buffer.byteLength(html)<=HTML_BYTES,'Design HTML must contain 1 byte–2 MiB','E_DESIGN_SIZE');
  const viewport=input.viewport??{width:1280,height:900};
  need(allKeys(viewport,['width','height'])&&Number.isInteger(viewport.width)&&Number.isInteger(viewport.height)
    && viewport.width>=320&&viewport.width<=3840&&viewport.height>=320&&viewport.height<=2160,'Design viewport must be 320×320 to 3840×2160','E_DESIGN_CANVAS');
  return {html,vp:{width:viewport.width,height:viewport.height}};
}

const CSP=[
  "default-src 'none'","script-src 'none'","style-src 'unsafe-inline'",
  "img-src data:","font-src data:","base-uri 'none'","form-action 'none'","frame-ancestors 'none'",
].join('; ');
// Browser rectangles and actual CSS paint are measured, not independently hand-drawn.
// Explicit islands must succeed. Optional small icons use the same paint and geometry checks.
function readIslandManifest(vectors=[],late=false,autoVectors=false){
  const states=[];
  const slots=[];
  for (const el of document.querySelectorAll('[data-rp-slot]')) {
    const cs=getComputedStyle(el), rect=el.getBoundingClientRect();
    if (el.tagName!=='DIV'||!el.id||el.childElementCount||el.textContent.trim()||
        cs.visibility!=='visible'||rect.width<4||rect.height<4)
      throw Error('Native slots need an empty, visible div with an ID: '+el.id);
    for(let parent=el;parent&&parent!==document.documentElement;parent=parent.parentElement){
      const c=getComputedStyle(parent),frame=parent.getBoundingClientRect();
      if(c.transform!=='none'||c.rotate!=='none'||c.scale!=='none'||c.translate!=='none'||
         c.clipPath!=='none'||c.maskImage!=='none'||Number(c.opacity)!==1)
        throw Error('Native slots cannot inherit a transform, mask or translucency: '+el.id);
      if(parent!==el&&parent!==document.body&&(['hidden','clip','scroll','auto'].includes(c.overflowX)&&(rect.left<frame.left||rect.right>frame.right)||
        ['hidden','clip','scroll','auto'].includes(c.overflowY)&&(rect.top<frame.top||rect.bottom>frame.bottom)))
        throw Error('A native slot must not be clipped by a parent: '+el.id);
    }
    slots.push(el.id);
  }
  const nodeName=el=>el.getAttribute('data-rp-name')||undefined;
  if(document.querySelectorAll('*').length>1600)throw Error('HTML exceeds the 1600-element design limit');
  const svgs=[...document.querySelectorAll('svg')];
  const symbols=svgs.filter(svg=>svg.hasAttribute('data-rp-native')||vectors.includes(svg.id));
  for(const id of vectors)if(!symbols.some(svg=>svg.id===id))throw Error('Unknown measured SVG: '+id);
  if(symbols.length>12) throw Error('At most 12 deliberate SVG islands');
  const pathData=el=>{
    if(el.localName==='path')return el.getAttribute('d');
    const r=el.getBBox();
    if(['circle','ellipse'].includes(el.localName)){
      const x=r.x,y=r.y+r.height/2,a=r.width/2,b=r.height/2;
      return `M${x} ${y}a${a} ${b} 0 1 0 ${r.width} 0a${a} ${b} 0 1 0 ${-r.width} 0Z`;
    }
    if(el.localName==='line')return `M${el.x1.baseVal.value} ${el.y1.baseVal.value}L${el.x2.baseVal.value} ${el.y2.baseVal.value}`;
    if(['polygon','polyline'].includes(el.localName))
      return 'M'+Array.from(el.points,p=>p.x+' '+p.y).join('L')+(el.localName==='polygon'?'Z':'');
    if(el.localName==='rect'&&!parseFloat(getComputedStyle(el).rx)&&!parseFloat(getComputedStyle(el).ry))
      return `M${r.x} ${r.y}h${r.width}v${r.height}h${-r.width}Z`;
    throw Error('Unsupported SVG element: '+el.localName);
  };
  const inspect=(svg,autoIndex)=>{
    const auto=autoIndex!==undefined;
    const b=svg.getBoundingClientRect(), matrix=svg.getScreenCTM(), vb=svg.viewBox.baseVal, css=getComputedStyle(svg);
    if(auto&&(Math.max(b.width,b.height)>48||Math.min(b.width,b.height)<4||svg.childElementCount>8||
      css.backgroundImage!=='none'||css.backgroundColor!=='rgba(0, 0, 0, 0)'||css.boxShadow!=='none'||
      css.transform!=='none'||css.rotate!=='none'||css.translate!=='none'||css.scale!=='none'||svg.ownerSVGElement||
      ['Top','Right','Bottom','Left'].some(side=>parseFloat(css['border'+side+'Width'])||parseFloat(css['padding'+side]))))throw Error('Not a standalone simple icon');
    if(!matrix||!svg.hasAttribute('viewBox')||(!late&&svg.getAttribute('preserveAspectRatio')!=='none'))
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
      if(!auto&&el.localName!=='path')throw Error('Island supports direct path children only: '+el.localName);
      const d=pathData(el);
      if(marks.length>=220 || !d || d.length>6400)
        throw Error('Native SVG exceeds the path budget');
      const a=getComputedStyle(el), r=el.getBBox(), sw=parseFloat(a.strokeWidth);
      const color=s=>{
        if(s==='none')return null;
        const m=String(s).match(/^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/);
        if(!m||m.slice(1).some(x=>Number(x)>255))throw Error('Not a solid sRGB paint: '+s);
        return '#'+m.slice(1).map(x=>Number(x).toString(16).padStart(2,'0')).join('').toUpperCase();
      };
      const fill=el.localName==='line'?null:color(a.fill), stroke=color(a.stroke);
      if(auto&&(a.visibility!=='visible'||!fill&&!stroke||el.childElementCount||
          a.rotate!=='none'||a.translate!=='none'||a.scale!=='none'||a.transitionDuration!=='0s'||a.animationName!=='none'))
        throw Error('Unsupported icon paint');
      if(a.display==='none'||a.transform!=='none'||a.vectorEffect!=='none'||a.filter!=='none'||a.clipPath!=='none'||a.maskImage!=='none'||
         a.strokeDasharray!=='none'||a.opacity!=='1'||a.strokeOpacity!=='1'||a.fillOpacity!=='1'||a.mixBlendMode!=='normal'||
         ['markerStart','markerMid','markerEnd'].some(name=>a[name]!=='none') ||
         (stroke && (!['round'].includes(a.strokeLinecap)||a.strokeLinejoin!=='round'||!Number.isFinite(sw)||sw<=0)))
        throw Error('Native island lacks exact projection for this effect: '+el.id);
      const pp=(stroke?sw/2:0)+(auto?0:1/fx);
      if(r.x-pp<vb.x || r.y-pp<vb.y || r.x+r.width+pp>vb.x+vb.width || r.y+r.height+pp>vb.y+vb.height)
        throw Error('Artwork could be clipped; respect the island boundary: '+el.id);
      const stem=svg.id||'svg_icon_'+autoIndex;
      if(auto&&!el.id&&document.getElementById(stem+'_p'+(marks.length+1)))throw Error('Icon path ID collision');
      marks.push({ id:el.id||(late?stem+'_p'+(marks.length+1):''),name:nodeName(el),d,fill,stroke,strokeWidth:stroke?sw*fx:0,
        ...(auto?{iconBox:{x:vb.x,y:vb.y,w:vb.width,h:vb.height,width:b.width,height:b.height}}:{}),
        fillRule:a.fillRule,visible:a.visibility==='visible',viewBox:{x:r.x-pp,y:r.y-pp,w:r.width+pp*2,h:r.height+pp*2},
        x:(r.x-pp-vb.x)*fx,y:(r.y-pp-vb.y)*fy,w:(r.width+pp*2)*fx,h:(r.height+pp*2)*fy });
    }
    if(auto&&new Set(marks.flatMap(m=>[m.fill,m.stroke]).filter(Boolean)).size!==1)
      throw Error('Expected a monochrome icon');
    return {id:svg.id,marks,...(auto?{autoIndex}:{})};
  };
  for(const svg of symbols)states.push(inspect(svg));
  if(autoVectors)for(const [i,svg] of svgs.entries()){
    if(symbols.includes(svg))continue;
    try{states.push(inspect(svg,i));}catch{ /* Keep unsupported artwork on the ordinary image path. */ }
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
      const family=cs.fontFamily.split(',')[0].replace(/["']/g,'').trim();
      fragments.push({text,x:r.x-box.x,y:r.y-box.y,w:r.width,h:r.height,color,fontSize:Number.parseFloat(cs.fontSize),
        fontFamily:/^[\p{L}\p{N}_. -]{1,100}$/u.test(family)?family:undefined,fontWeight:Number(cs.fontWeight),
        letterSpacing:Number.parseFloat(cs.letterSpacing)||0});
    }
    copy.push({id:el.id,name:nodeName(el),fragments});
  }
  const contract=document.getElementById('rp-native-contract');
  if (contract && contract.getAttribute('type')!=='application/json')
    throw Error('rp-native-contract must be application/json');
  return {islands:states,copy,slots,contract:contract?.textContent??null,
    ignoredScripts:[...document.scripts].filter(el=>el.getAttribute('type')!=='application/json').length};
}


// A CSS-clipped background may be redundant even if its parent's rounded
// native shape cannot cover the full un-clipped child rectangle. Establish
// the proof in the original HTML, not by teaching the RP/1 renderer to
// pretend rounded parents are square.
function clippedPaintCandidates() {
  const rect=e=>e.getBoundingClientRect();
  const inside=(a,b)=>a.left>=b.left&&a.top>=b.top&&a.right<=b.right&&a.bottom<=b.bottom;
  const intersects=(a,b)=>a.left<b.right&&a.right>b.left&&a.top<b.bottom&&a.bottom>b.top;
  const plain=(e,c)=>c.backgroundImage==='none'&&c.backgroundClip==='border-box'&&c.opacity==='1'&&c.transform==='none'&&c.rotate==='none'&&
    c.scale==='none'&&c.translate==='none'&&c.clipPath==='none'&&c.maskImage==='none'&&
    c.filter==='none'&&c.backdropFilter==='none'&&c.mixBlendMode==='normal'&&c.boxShadow==='none'&&
    (c.outlineStyle==='none'||parseFloat(c.outlineWidth)===0)&&c.animationName==='none'&&c.transitionDuration.split(',').every(d=>parseFloat(d)===0)&&
    ['::before','::after'].every(p=>['normal','none'].includes(getComputedStyle(e,p).content));
  const opaque=v=>/^rgb\(\d+,\s*\d+,\s*\d+\)$/.test(v);
  const normalOrder=c=>['auto','0'].includes(c.zIndex)&&c.float==='none';
  const stateRules=[];
  const collect=items=>{for(const rule of items){if(rule.selectorText)stateRules.push(rule.selectorText);else if(rule.cssRules)collect(rule.cssRules);}};
  try{for(const sheet of document.styleSheets)collect(sheet.cssRules);}catch{return [];}
  const statePseudo=/:hover\b|:focus(?:-visible|-within)?\b|:active\b|:checked\b|:disabled\b|:enabled\b|:target\b|:visited\b|:link\b/g;
  const stateDependent=e=>stateRules.some(selector=>{
    if(/:has\(/.test(selector))return true; // relational dynamic state not proven
    const stripped=selector.replace(statePseudo,'');
    if(stripped===selector)return false;
    try{return e.matches(stripped);}catch{return true;}
  });
  const measured=[];
  for(const e of document.querySelectorAll('div[id],section[id],article[id]')){
    const p=e.parentElement;if(!p?.id||!e.children.length||e.hasAttribute('data-rp-name')||p.hasAttribute('data-rp-name'))continue;
    const a=getComputedStyle(e),b=getComputedStyle(p),r=rect(e),q=rect(p);
    if(!['hidden','clip'].includes(b.overflowX)||!['hidden','clip'].includes(b.overflowY)||
      !plain(e,a)||!plain(p,b)||stateDependent(e)||stateDependent(p)||!normalOrder(a)||!normalOrder(b)||
      [...p.querySelectorAll('*')].some(n=>!normalOrder(getComputedStyle(n)))||!opaque(a.backgroundColor)||a.backgroundColor!==b.backgroundColor||
      a.borderRadius.split(' ').some(v=>parseFloat(v)!==0)||['Top','Right','Bottom','Left'].some(side=>parseFloat(a['border'+side+'Width'])!==0)||
      !inside(r,q)||r.width<4||r.height<4||r.left<0||r.top<0||r.right>innerWidth||r.bottom>innerHeight||
      ![r.x,r.y,r.width,r.height,q.x,q.y,q.width,q.height].every(Number.isInteger))continue;
    // Prove all earlier siblings and their actual ink are disjoint. Touching
    // border boxes alone are allowed; a hidden, transformed or positioned
    // sibling whose paint order cannot be proven prevents normalization.
    const preceding=[];let safe=true;
    for(const sibling of p.children){
      if(sibling===e)break;
      if(!sibling.id){safe=false;break;}
      preceding.push(sibling.id);
      for(const node of [sibling,...sibling.querySelectorAll('*')]){
        const c=getComputedStyle(node),z=rect(node);
        if(c.display==='none'||c.visibility!=='visible'||!normalOrder(c)||stateDependent(node)||c.transform!=='none'||c.rotate!=='none'||
          c.scale!=='none'||c.translate!=='none'||c.boxShadow!=='none'||c.textShadow!=='none'||
          (c.outlineStyle!=='none'&&parseFloat(c.outlineWidth)>0)||
          c.filter!=='none'||c.backdropFilter!=='none'||c.mixBlendMode!=='normal'||
          ['::before','::after'].some(p=>!['normal','none'].includes(getComputedStyle(node,p).content))||
          intersects(z,r)){safe=false;break;}
        for(const text of node.childNodes)if(text.nodeType===3&&text.textContent.trim()){
          const range=document.createRange();range.selectNodeContents(text);
          if([...range.getClientRects()].some(ink=>intersects(ink,r))){safe=false;break;}
        }
        if(!safe)break;
      }
      if(!safe)break;
    }
    if(safe)measured.push({child:e.id,owner:p.id,fill:a.backgroundColor,clip:[b.overflowX,b.overflowY],
      radius:b.borderRadius,preceding,rect:{x:r.x,y:r.y,w:r.width,h:r.height},ownerRect:{x:q.x,y:q.y,w:q.width,h:q.height}});
  }
  return measured;
}

async function proveClippedPaint(page) {
  const candidates=await page.evaluate(`(${clippedPaintCandidates.toString()})()`);
  const result=[];
  // Bound renderer work. Every accepted candidate has geometry proof AND an
  // independent source screenshot check, not just an opaque-color heuristic.
  for(const candidate of candidates.slice(0,6)){
    const {child,rect}=candidate,id=JSON.stringify(child);
    const read=()=>page.screenshot({clip:rect});
    const before=decodePng(await read());
    const ownerId=JSON.stringify(candidate.owner);
    const currentGeometry=()=>page.evaluate(`([document.getElementById(${id}),document.getElementById(${ownerId})].map(e=>{const r=e.getBoundingClientRect();return [r.x,r.y,r.width,r.height]}))`);
    const originalGeometry=await currentGeometry();
    const saved=await page.evaluate(`(()=>{const e=document.getElementById(${id}),old=e.getAttribute('style');e.style.setProperty('background-color','transparent','important');return old;})()`);
    try {
      await page.evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
      if(JSON.stringify(await currentGeometry())!==JSON.stringify(originalGeometry))continue;
      const after=decodePng(await read());
      if(before.width!==after.width||before.height!==after.height)continue;
      let changed=0,maxDelta=0,interiorChange=false;
      for(let i=0;i<before.pixels.length;i+=4){
        const delta=Math.max(...[0,1,2,3].map(j=>Math.abs(before.pixels[i+j]-after.pixels[i+j])));
        if(!delta)continue;
        changed++;maxDelta=Math.max(maxDelta,delta);
        const x=i/4%before.width,y=Math.floor(i/4/before.width);
        if(x>1&&y>1&&x<before.width-2&&y<before.height-2)interiorChange=true;
      }
      if(!interiorChange&&maxDelta<=3&&changed<=Math.max(32,2*(before.width+before.height)))
        result.push({...candidate,pixelEvidence:{width:before.width,height:before.height,changed,maxDelta}});
    }finally{
      await page.evaluate(`(()=>{const e=document.getElementById(${id}),v=${JSON.stringify(saved)};if(v===null)e.removeAttribute('style');else e.setAttribute('style',v);return new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));})()`);
      if(JSON.stringify(await currentGeometry())!==JSON.stringify(originalGeometry))throw Error('Paint proof did not restore source geometry');
    }
  }
  return {evidence:result,eligible:candidates.length,measured:Math.min(candidates.length,6)};
}

function vectorPath(mark){
  const {id,d,fill,stroke,strokeWidth,fillRule,visible,iconBox}=mark;
  // Keep a small icon on its measured pixel grid, including its padding.
  const {x,y,w,h,viewBox}=iconBox?{x:0,y:0,w:iconBox.width,h:iconBox.height,
    viewBox:{x:iconBox.x,y:iconBox.y,w:iconBox.w,h:iconBox.h}}:mark;
  const child={id,type:'path',d,viewBox,fill:fill||'#00000000',stroke:stroke||'#00000000',strokeWidth:round(strokeWidth),
    ...(mark.name!==undefined?{name:goodWidgetName(mark.name,id)}:{}),
    fillRule,strokeLinecap:'round',strokeLinejoin:'round',visible};
  const shape=normalizeVectorNodeSpec(child);
  const points=shape.subpaths.reduce((n,p)=>n+p.points.length,0);
  // Browser getBBox bounds the painted curve, not its Bézier handles.
  // Native controls are confined to their widget: include the invisible
  // handle hull without changing the authored SVG screen coordinates.
  const sx=w/viewBox.w,sy=h/viewBox.h;
  let left=viewBox.x,top=viewBox.y,right=left+viewBox.w,bottom=top+viewBox.h;
  for(const ring of shape.subpaths)for(const point of ring.points)
    for(const anchor of [point,point.in,point.out].filter(Boolean)){
      need(Number.isFinite(anchor.x)&&Number.isFinite(anchor.y),'Non-finite vector coordinate: '+id,'E_DESIGN_VECTOR');
      left=Math.min(left,anchor.x);right=Math.max(right,anchor.x);
      top=Math.min(top,anchor.y);bottom=Math.max(bottom,anchor.y);
    }
  const boxW=Math.max(4,(right-left)*sx),boxH=Math.max(4,(bottom-top)*sy);
  need(boxW<=3840&&boxH<=4800,'Vector control hull is too large for an editable widget: '+id,'E_DESIGN_VECTOR');
  Object.assign(child,{x:round(x+(left-viewBox.x)*sx),y:round(y+(top-viewBox.y)*sy),w:round(boxW),h:round(boxH),
    viewBox:{x:left,y:top,w:boxW/sx,h:boxH/sy}});
  need(shape.subpaths.length&&shape.subpaths.every(p=>p.points.length>1)&&!shape.nativeCompatibility.fallbackReasons.length,
    'This path cannot be projected exactly: '+id,'E_DESIGN_VECTOR');
  return {child,points};
}

// Reserve explicit selections first. An optional icon is atomic: all paths fit
// and are editable, or the DOM extractor rasterizes the original SVG once.
function planIslands(islands){
  const selected=[],ids=new Set();
  let paths=0,points=0;
  for(const {id,autoIndex,marks} of islands){
    try{
      need(paths+marks.length<=220,'Native SVG exceeds the path budget','E_DESIGN_VECTOR');
      const prepared=marks.map(vectorPath);
      const cost=prepared.reduce((n,p)=>n+p.points,0);
      need(points+cost<=4000,'Native SVG exceeds the vector point budget: '+id,'E_DESIGN_VECTOR');
      need(marks.every(m=>validId(m.id)&&!ids.has(m.id))&&new Set(marks.map(m=>m.id)).size===marks.length,
        'Each SVG path needs a unique editable ID: '+id,'E_DESIGN_VECTOR');
      selected.push({id,autoIndex,paths:prepared});
      for(const mark of marks)ids.add(mark.id);
      paths+=marks.length;points+=cost;
    }catch(error){if(autoIndex===undefined)throw error;}
  }
  return selected;
}

async function captureDesign(html,vp,{late=false,vectors=[],autoVectors=false,paintProof=false}={}) {
  // Fulfill one synthetic document inside CDP; never serve user files.
  // A deny-only loopback proxy is a second boundary for browser-level
  // preconnect, speculative requests, or anything outside this tab's Fetch.
  const proxy=createServer((_req,res)=>res.writeHead(403).end());
  proxy.on('connect',(_req,socket)=>socket.destroy());
  proxy.on('upgrade',(_req,socket)=>socket.destroy());
  let chrome;
  try {
    proxy.listen(0,'127.0.0.1');
    await once(proxy,'listening');
    const address='https://zee-design.invalid/document';
    const isolatedDocumentProxy='http://127.0.0.1:'+proxy.address().port;
    try { chrome=await launchChrome({headless:true,...vp,dpr:1,isolatedDocumentProxy}); }
    catch (cause) { fail('E_DESIGN_CHROMIUM','Editable HTML design requires Chromium/Chrome (or CHROME_BIN). '+cause.message); }
    const page=await chrome.openPage('about:blank');
    await page.send('Network.enable');
    await page.send('Network.setCacheDisabled',{cacheDisabled:true});
    await page.send('Network.setBypassServiceWorker',{bypass:true});
    const responseHeaders=Object.entries({
      'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':CSP,
      'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','X-DNS-Prefetch-Control':'off',
    }).map(([name,value])=>({name,value}));
    const body=Buffer.from(html,'utf8').toString('base64');
    let allowed=false,blocked=0;
    page.on('Fetch.requestPaused',({requestId,request,resourceType})=>{
      const main=!allowed&&request.url===address&&request.method==='GET'&&resourceType==='Document';
      const inline=request.url.startsWith('data:')&&['Image','Font'].includes(resourceType);
      if(main){
        allowed=true;
        void page.send('Fetch.fulfillRequest',{requestId,responseCode:200,responseHeaders,body}).catch(()=>{});
      }else if(inline){
        void page.send('Fetch.continueRequest',{requestId}).catch(()=>{});
      }else{
        blocked++;
        void page.send('Fetch.failRequest',{requestId,errorReason:'BlockedByClient'}).catch(()=>{});
      }
    });
    await page.send('Fetch.enable',{patterns:[{urlPattern:'*',requestStage:'Request'}]});
    await page.navigate(address,12000);
    await page.evaluate('(async()=>{await document.fonts.ready;return true})()', {timeoutMs:10000});
    const details=await page.evaluate(`(${readIslandManifest.toString()})(${JSON.stringify(vectors)},${late},${autoVectors})`);
    details.islands=planIslands(details.islands);
    const captureSnapshot=async()=> {
      const indexes=details.islands.flatMap(i=>i.autoIndex===undefined?[]:[i.autoIndex]);
      return page.evaluate(`(${extractInBrowserDom.toString()})(true,${late},${JSON.stringify(vectors)},${JSON.stringify(indexes)})`,{timeoutMs:15000});
    };
    let snapshot=await captureSnapshot();
    if(details.islands.length){
      // The DOM's explicit IDs are not the full RP/1 namespace: ordinary
      // measured leaves also receive stable generated IDs. Reserve those
      // before adding any SVG path IDs. Explicit selections are strict,
      // optional icons relinquish their entire island atomically.
      const measure=s=>measureRecord(normalizeHtmlSnapshot(structuredClone(s),{
        vp,fitCanvas:'viewport',effectiveDomain:vp.width<=520?'mobile':'web',editableDesign:true}));
      const before=measure(snapshot),occupied=new Set(before.data.map(n=>n.id));
      const retained=details.islands.filter(island=>{
        const collision=island.paths.find(path=>occupied.has(path.child.id));
        if(!collision)return true;
        need(island.autoIndex!==undefined,'Each marked SVG path needs a unique editable ID: '+collision.child.id,'E_DESIGN_VECTOR');
        return false;
      });
      if(retained.length!==details.islands.length){
        details.islands=retained;
        // Only rare namespace conflicts need another extraction. With the
        // declined auto indices removed the original SVG is rasterized by
        // the normal image path; its measured root ID and geometry remain.
        snapshot=await captureSnapshot();
        need(measure(snapshot).geometry===before.geometry,'Optional SVG fallback changed measured identity or layout','E_DESIGN_LAYOUT_DRIFT');
      }
    }
    const captured={snapshot,details};
    need(captured?.snapshot?.root && captured.snapshot.url===address,'The design page was not measured at its original location','E_DESIGN_BROWSER');
    // Only named, native controls are sampled, using real Chromium state.
    // The isolated document CSP forbids scripts and form actions and Fetch
    // blocks external requests. Never focus/click an element or infer selected.
    if(paintProof){
      try{const probe=await proveClippedPaint(page);captured.details.clippedPaint=probe.evidence;captured.details.clippedPaintProbe={status:'completed',eligible:probe.eligible,measured:probe.measured,proved:probe.evidence.length};}
      catch(error){captured.details.clippedPaint=[];captured.details.clippedPaintProbe={status:'unavailable',reason:String(error.message).slice(0,240)};}
    }
    if(late)try{captured.snapshot.statePaint=await sampleControlStatePaint(page);}
    catch{captured.snapshot.statePaint={samples:{},warnings:[{node:'root',feature:'CSS state sampling unavailable; declare styles explicitly'}]};}
    return {...captured,blocked};
  } catch(cause) {
    if(cause.code) throw cause;
    fail('E_DESIGN_BROWSER',cause.message);
  } finally {
    try { await chrome?.close(); } finally { proxy.close();proxy.closeAllConnections?.(); }
  }
}

async function sampleControlStatePaint(page) {
  const candidates=await page.evaluate(`(()=>{
    const rules=[];const collect=items=>{for(const r of items){if(r.selectorText)rules.push(r.selectorText);else if(r.cssRules)collect(r.cssRules);}};
    for(const sheet of document.styleSheets)try{collect(sheet.cssRules)}catch{}
    return Array.from(document.querySelectorAll('button[id],input[id],textarea[id],select[id]'))
      .filter(e=>e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0).map(e=>{
        const states={};for(const [state,pattern] of [['hover',/:hover\\b/g],['focused',/:focus(?:-visible|-within)?\\b/g],['disabled',/:(?:disabled|enabled)\\b/g]]){
          states[state]=rules.some(selector=>{const stripped=selector.replace(pattern,'');if(stripped===selector)return false;try{return e.matches(stripped)}catch{return true}});
        }
        if(e.matches(':disabled'))states.disabled=true;
        return {id:e.id,disabled:e.disabled,htmlDisabled:e.matches(':disabled'),states};
      }).filter(e=>Object.values(e.states).some(Boolean));})()`);
  if(candidates.length>80)return {samples:{},warnings:[{node:'root',feature:'CSS state sampling budget exceeded; declare styles explicitly'}]};
  const samples=Object.create(null),warnings=[];
  await page.send('DOM.enable');await page.send('CSS.enable');
  const {root}=await page.send('DOM.getDocument',{depth:0});
  for(const {id,disabled,htmlDisabled,states} of candidates){
    if(htmlDisabled!==disabled){warnings.push({node:id,feature:'Inherited CSS disabled state requires explicit native state styles'});continue;}
    const query=JSON.stringify(id), selector=await page.evaluate(`'#'+CSS.escape(${query})`);
    const {nodeId}=await page.send('DOM.querySelector',{nodeId:root.nodeId,selector});
    if(!nodeId)continue;
    const read=()=>page.evaluate(`(()=>{const e=document.getElementById(${query}),c=getComputedStyle(e),r=e.getBoundingClientRect();
      const hex=v=>{const m=v.match(/^rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)(?:,\\s*([\\d.]+))?\\)$/);return m?'#'+[+m[1],+m[2],+m[3],Math.round((m[4]===undefined?1:+m[4])*255)].map(x=>x.toString(16).padStart(2,'0')).join('').replace(/ff$/,''):null};
      const sides=['Top','Right','Bottom','Left'];const borders=sides.map(side=>[c['border'+side+'Width'],c['border'+side+'Color'],c['border'+side+'Style']]);
      const paint={fill:c.backgroundImage==='none'?hex(c.backgroundColor):null,color:hex(c.color),opacity:Number(c.opacity)};
      if(borders.every(b=>String(b)===String(borders[0]))){paint.stroke=hex(borders[0][1]);paint.strokeWidth=parseFloat(borders[0][0]);}
      const unsupported=[c.backgroundImage,c.boxShadow,c.textShadow,c.outlineStyle,c.outlineStyle!=='none'?c.outlineWidth:null,c.outlineStyle!=='none'?c.outlineColor:null,c.transform,c.fontFamily,c.fontSize,c.fontWeight,c.borderRadius,c.borderStyle,c.display,c.visibility];
      return {rect:[r.x,r.y,r.width,r.height],paint,unsupported};})()`);
    const set=enabled=>page.evaluate(`(()=>{document.getElementById(${query}).disabled=${!enabled};return true})()`);
    const force=pseudoClasses=>page.send('CSS.forcePseudoState',{nodeId,forcedPseudoClasses:pseudoClasses});
    const oldStyle=await page.evaluate(`document.getElementById(${query}).getAttribute('style')`);
    try{
      await page.evaluate(`(()=>{document.getElementById(${query}).style.setProperty('transition','none','important');return true})()`);
      await set(true);const normal=await read();const styles={};
      for(const [state,pseudo] of [['hover',['hover']],['focused',['focus','focus-visible']],['disabled',[]]]){
        if(!states[state])continue;
        if(state==='disabled')await set(false);else await force(pseudo);
        const actual=await read();
        const diff=Object.fromEntries(Object.entries(actual.paint).filter(([key,value])=>value!==null&&value!==undefined&&normal.paint[key]!==value));
        if(JSON.stringify(normal.rect)!==JSON.stringify(actual.rect)){
          warnings.push({node:id,feature:'CSS '+state+' changes geometry; declare native style explicitly'});
        }else{
          if(Object.keys(diff).length)styles[state]=diff;
          if(Object.keys(diff).length&&JSON.stringify(normal.unsupported)!==JSON.stringify(actual.unsupported))
            warnings.push({node:id,feature:'CSS '+state+' includes additional unsupported paint; projected only measured fill/stroke/color/opacity'});
        }
        await force([]);await set(true);
      }
      samples[id]={styles,...(disabled&&styles.disabled?{normal:Object.fromEntries(Object.entries(normal.paint).filter(([key,value])=>Object.hasOwn(styles.disabled,key)&&value!==null&&value!==undefined))}:{})};
    }finally{
      await force([]);await set(!disabled);await page.evaluate(`(()=>{const e=document.getElementById(${query});const v=${JSON.stringify(oldStyle)};if(v===null)e.removeAttribute('style');else e.setAttribute('style',v);return true})()`);
    }
  }
  return {samples,warnings};
}

function liftMeasuredRepeater(anchor,rule,projectNative,nodes,pageId,formLosses) {
  const code='E_DESIGN_REPEATER_BINDING';
  const check=(ok,message)=>need(ok,message,code);
  check(anchor?.type==='box'&&Array.isArray(anchor.children),'Select a measured parent for the repeated data');
  check(allKeys(rule,['id','name','reason','dataset','key','rows','fields','pageSize'])&&validId(rule.id)&&!nodes.has(rule.id)
    &&typeof rule.reason==='string'&&rule.reason.trim()&&rule.reason.length<=300
    &&validId(rule.dataset)&&validId(rule.key)&&Array.isArray(rule.rows)&&rule.rows.length>=2
    &&new Set(rule.rows).size===rule.rows.length&&object(rule.fields)&&Object.keys(rule.fields).length>0,
    'A Repeater needs an explicit semantic reason, dataset/key, contiguous measured rows and text-to-column bindings');
  const ds=Object.hasOwn(projectNative.datasets??{},rule.dataset)?projectNative.datasets[rule.dataset]:null;
  const rows=Array.isArray(ds)?ds:ds?.rows;
  const paged=rule.pageSize!==undefined;
  check(!paged||rule.pageSize===rule.rows.length,'pageSize must equal the number of measured first-page rows');
  check(Array.isArray(rows)&&(paged?rows.length>=rule.pageSize:rows.length===rule.rows.length)
    &&rows.every(row=>typeof row[rule.key]==='string'&&row[rule.key])
    &&new Set(rows.map(row=>row[rule.key])).size===rows.length,
    'Dataset must match the original visible rows in order and have unique text keys');
  const start=anchor.children.findIndex(node=>node.id===rule.rows[0]);
  const members=start<0?[]:anchor.children.slice(start,start+rule.rows.length);
  check(members.length===rule.rows.length&&members.every((node,i)=>node.id===rule.rows[i]),
    'Repeater rows must be explicit consecutive siblings in the authored layout');
  const first=members[0],pitch=members[1].y-first.y,h=first.h+(members.length-1)*pitch;
  check(pitch>=first.h&&first.x>=0&&first.y>=0&&first.x+first.w<=anchor.w&&first.y+h<=anchor.h&&
    members.every((n,i)=>n.x===first.x&&n.w===first.w&&n.h===first.h&&n.y===first.y+i*pitch),
    'The measured rows must be nonoverlapping, same size and evenly spaced within the container');
  check(anchor.children.filter(n=>!members.includes(n)).every(n=>n.x+n.w<=first.x||n.x>=first.x+first.w
    ||n.y+n.h<=first.y||n.y>=first.y+h),
    'A native Repeater cannot occlude an authored sibling; leave surrounding content outside its measured region');
  const template=structuredClone(first);
  const fields=new Map(Object.entries(rule.fields));
  const found=new Set(),leafMetrics=[],itemLoad=[],rowForms=[];
  const radioGroups=members.map(()=>new Map());
  // Design measurement carries original styles and local coordinates; our
  // equivalence check only ignores the explicitly bound field text and IDs.
  const optionsOf=n=>n.type==='listbox' ? n.options?.[(n.selectedIndices??[])[0]] : n.options?.[n.selectedIndex??0];
  const lens=(n,prop)=>Object.fromEntries(Object.entries(n).filter(([k])=>!['id','name','x','y','children'].includes(k)
    && !(n.type==='radio'&&k==='group')
    && !(prop==='selected'&&['selectedIndex','selectedIndices'].includes(k))&&k!==prop));
  const canon=v=>Array.isArray(v)?v.map(canon):object(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canon(v[k])])):v;
  const formKinds=new Set(['input','checkbox','radio','combobox','listbox']);
  const allowed=new Set(['box','label','paragraph','button','divider',...formKinds]);
  const visit=(base,others,x=0,y=0,root=false)=>{
    const binding=fields.get(base.id),bound=fields.has(base.id);
    const column=typeof binding==='string' ? binding : binding?.column;
    const prop=bound ? typeof binding==='string' ? (base.type==='input'?'value':'text') : binding?.property : null;
    check(allowed.has(base.type)&&!base.on&&!base.src,'Element cannot be lifted without changing its native role: '+base.id);
    if(formKinds.has(base.type)) {
      check(![base,...others].some(n=>formLosses.has(n?.id) || n?.multiline && n?.maxLength!==undefined),
        'A measured row form cannot preserve the authored input type, options or multiline length setting: '+base.id);
      rowForms.push({id:base.id,type:base.type==='input'&&base.multiline?'textarea':base.type,name:base.name??base.id,
        owner:rule.id,scope:pageId+'/'+rule.id+'/item/'+base.id,expectedBounds:{x,y,w:base.w,h:base.h}});
    }
    if(bound){
      const compatible=prop==='text' ? ['label','paragraph','button'].includes(base.type) && !base.spans
        : prop==='value' ? base.type==='input'
        : prop==='checked' ? ['checkbox','radio'].includes(base.type)
        : prop==='selected' ? ['combobox','listbox'].includes(base.type)&&!base.multiple&&new Set(base.options).size===base.options.length
        : false;
      check((typeof binding==='string'||allKeys(binding,['column','property']))&&validId(column)&&compatible&&!base.children?.length,
        'Bind an editable leaf to a matching text, value, checked or single selection column: '+base.id);
      for(let i=members.length;i<rows.length;i++){
        const cell=rows[i][column];
        check(Object.hasOwn(rows[i],column) && (prop==='checked' ? typeof cell==='boolean'
          : prop==='selected' ? base.options.includes(cell) : true),
          'Invalid dataset value in row '+(i+1)+' at '+base.id+' ('+prop+')');
      }
      found.add(base.id);
      leafMetrics.push({id:base.id,column,property:prop,x,y,w:base.w,h:base.h});
    }
    const sig=JSON.stringify(canon(lens(base,prop)));
    for(const [i,n] of others.entries()){
      check(n&&(root||n.x===base.x&&n.y===base.y)&&JSON.stringify(canon(lens(n,prop)))===sig
        && (n.children?.length??0)===(base.children?.length??0),
        'Measured repeater rows differ in paint, geometry or unbound content at '+base.id);
      if(base.type==='radio'){
        check(Boolean(base.group)===Boolean(n.group),'Repeated radio groups differ at '+base.id);
        if(base.group){
          const rowGroups=radioGroups[i], existing=rowGroups.get(base.group);
          check(existing===undefined ? ![...rowGroups.values()].includes(n.group) : existing===n.group,
            'Repeated rows have different radio group topology: '+base.id);
          rowGroups.set(base.group,n.group);
        }
      }
      if(bound){
        const cell=rows[i][column];
        const same=prop==='checked' ? typeof cell==='boolean'&&cell===Boolean(n.checked)
          : prop==='selected' ? typeof cell==='string'&&cell===optionsOf(n)
          : Object.hasOwn(rows[i],column)&&String(cell)===String(n[prop]??'');
        check(same,'Dataset value disagrees with frozen row '+(i+1)+' at '+base.id+' ('+prop+')');
      }
    }
    if(prop==='text'||prop==='value')base[prop]=rows.some(row=>typeof row[column]!=='string')
      ? {fn:'text',args:[{item:column}]} : {item:column};
    if(prop==='checked')itemLoad.push({type:'set-check',target:base.id,checked:{item:column}});
    if(prop==='selected')itemLoad.push({type:'set-option',target:base.id,value:{item:column}});
    for(const [i,child] of (base.children??[]).entries())
      visit(child,others.map(n=>n.children[i]),x+(child.x??0),y+(child.y??0));
  };
  visit(template,members,0,0,true);
  check(found.size===fields.size,'At least one mapped field is not an editable leaf of the first measured row');
  const seen=new Set();
  for(const groups of radioGroups) for(const name of groups.values()){
    check(!seen.has(name),'HTML radio name couples different rows; use separate groups before projecting isolated native rows: '+name);
    seen.add(name);
  }
  Object.assign(template,{x:0,y:0});
  const node={id:rule.id,name:goodName(rule.name,rule.id),type:'repeater',dataset:rule.dataset,key:rule.key,
    x:first.x,y:first.y,w:first.w,h,rowHeight:first.h,rowGap:pitch-first.h,template,...(paged?{pageSize:rule.pageSize}:{}),
    ...(itemLoad.length?{on:{itemload:itemLoad}}:{})};
  return {node,members,rowForms,report:{id:node.id,type:'repeater',name:node.name,x:node.x,y:node.y,w:node.w,h:node.h,
    dataset:rule.dataset,rowCount:rows.length,visibleRowCount:members.length,...(paged?{pageSize:rule.pageSize}:{}),
    derivedFrom:{page:pageId,anchor:anchor.id,rows:rule.rows,
      rowHeight:node.rowHeight,rowGap:node.rowGap,leafMetrics,reason:rule.reason}}};
}

function autoNameInteractiveDesignNodes(result, nodes, ordinary) {
  const staticKinds = new Set(['box', 'card', 'label', 'paragraph', 'image', 'path', 'icon', 'divider', 'sparkline', 'badge']);
  const statefulKeys = ['styles', 'selected', 'disabled', 'checked', 'hidden', 'when', 'adaptive', 'tableColumns'];
  const referencedIds = new Set();
  const collectRefs = value => {
    if (Array.isArray(value)) { for (const entry of value) collectRefs(entry); return; }
    if (typeof value === 'string') {
      if (value.startsWith('=')) {
        for (const match of value.matchAll(/@([A-Za-z_][A-Za-z0-9_-]*)/g)) referencedIds.add(match[1]);
      }
      return;
    }
    if (!object(value)) return;
    for (const [k, v] of Object.entries(value)) {
      if (k === 'target' || k === 'widget') {
        if (typeof v === 'string' && v.trim()) referencedIds.add(v.trim().replace(/^@/, ''));
        else if (object(v) && typeof v.ref === 'string' && v.ref.trim()) referencedIds.add(v.ref.trim().replace(/^@/, ''));
      } else {
        collectRefs(v);
      }
    }
  };
  if (result.on) collectRefs(result.on);
  for (const node of nodes.values()) if (node.on) collectRefs(node.on);

  const usedNames = new Set();
  for (const node of nodes.values()) {
    if (typeof node.name === 'string' && node.name.trim()) usedNames.add(node.name.trim());
  }

  const cleanText = raw => String(raw ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  const isMeaningful = s => s && !/^[\s>›‹<>×÷·•|—–\-+….,:;!?/\\()[\]{}]+$/.test(s);
  const collectChildText = (node, out) => {
    if (out.length >= 2 || !node) return;
    if (['label', 'paragraph', 'button'].includes(node.type) && typeof node.text === 'string') {
      const t = cleanText(node.text);
      if (isMeaningful(t)) { out.push(t); return; }
    }
    for (const ch of node.children ?? []) {
      collectChildText(ch, out);
      if (out.length >= 2) break;
    }
  };
  const stripTechPrefix = id => String(id).replace(/^(?:bg-|grp-|btn-|txt-|img-|inp-|lbl-)+/, '') || String(id);
  const accessibleLabels = ordinary.accessibleLabels;

  for (const node of nodes.values()) {
    if (node.id === 'root' || node.name !== undefined) continue;
    const needsName = !staticKinds.has(node.type)
      || Boolean(node.on && Object.keys(node.on).length)
      || referencedIds.has(node.id)
      || node.visible === false
      || statefulKeys.some(k => Object.hasOwn(node, k));
    if (!needsName) continue;

    let candidate = '';
    const aria = cleanText(accessibleLabels?.get(node.id));
    if (aria) candidate = aria;
    else if (typeof node.text === 'string' && cleanText(node.text)) candidate = cleanText(node.text);
    else if (typeof node.placeholder === 'string' && cleanText(node.placeholder)) candidate = cleanText(node.placeholder);
    else if (node.type === 'box' && Array.isArray(node.children) && node.children.length) {
      const parts = [];
      collectChildText(node, parts);
      if (parts.length) candidate = parts.join(' ');
    }
    if (!candidate) candidate = cleanText(stripTechPrefix(node.id));
    candidate = candidate.slice(0, 32).trim();
    if (!candidate) candidate = stripTechPrefix(node.id).slice(0, 32);

    let unique = candidate;
    let seq = 2;
    while (usedNames.has(unique)) {
      const suffix = ` ${seq++}`;
      unique = candidate.slice(0, Math.max(1, 32 - suffix.length)).trim() + suffix;
    }
    node.name = goodWidgetName(unique, node.id);
    usedNames.add(node.name);
  }
}

function applyDesign(ordinary,manifest,page,projectNative,mapping=null) {
  const result=ordinary.spec.pages[0];
  result.id=page.id;
  result.name=goodName(page.name??ordinary.summary.title??page.id,page.id);
  result.domain=ordinary.spec.domain;
  result.anonymousStatic=true;
  // An HTML root is a page layout surface, not a business widget. Keep
  // existing container ownership if measured CSS has unsupported geometry.
  if(!ordinary.summary.warnings?.some(w=>/clip|mask|filter|blend|transform|scroll|overflow/i.test(w.feature??'')))result.canvasRoot=true;
  const nodes=new Map(), scopes=new Map();
  const index=(node,prefix=page.id)=>{
    need(!nodes.has(node.id),'Duplicate editable id: '+node.id,'E_DESIGN_ID');
    if(node.id!=='root') need(validId(node.id),'Invalid editable id: '+node.id,'E_DESIGN_ID');
    if(node.name!==undefined)node.name=goodWidgetName(node.name,node.id);
    nodes.set(node.id,node);scopes.set(node.id,prefix+'/'+node.id);
    for(const ch of node.children||[])index(ch,prefix);
    for(const st of node.states||[])if(st.root)index(st.root,prefix+'/'+node.id+'/'+st.id);
    if (node.template) index(node.template,prefix+'/'+node.id+'/item');
  };
  const deindex=n=>{nodes.delete(n.id);for(const ch of n.children||[])deindex(ch);};
  index(result.root);
  const projected=[],restoredCopy=[];
  for(const {id,autoIndex,paths} of manifest.islands){
    const node=nodes.get(autoIndex===undefined?id:ordinary.vectorIds.get(autoIndex));
    if(!node&&autoIndex!==undefined)continue; // Not visible in the editable DOM.
    need(node?.type==='box'&&paths.length>0,'Missing marked SVG: '+id,'E_DESIGN_VECTOR');
    Object.assign(node,{fill:'#00000000',layout:'stack',children:[]});
    for(const {child,points} of paths){
      need(validId(child.id)&&!nodes.has(child.id),'Each marked SVG path needs a unique editable ID: '+child.id,'E_DESIGN_VECTOR');
      node.children.push(child);index(child);projected.push({id:child.id,island:node.id,points,...(autoIndex!==undefined?{automatic:true}:{})});
    }
  }
  for(const {id,fragments} of manifest.copy){
    const node=nodes.get(id);
    need(validId(id)&&id.length<=46&&node&&['box','label','paragraph'].includes(node.type)&&fragments.length>0&&fragments.length<=24,
      'Positioned copy must be a known noninteractive HTML region: '+id);
    for(const ch of node.children||[])deindex(ch);
    const preserved=Object.fromEntries(Object.entries(node).filter(([k])=>['id','name','x','y','w','h','fill','stroke','strokeWidth','borderSides','shadow','radius'].includes(k)));
    for (const key of Object.keys(node)) delete node[key];
    Object.assign(node,preserved,{type:'box',layout:'stack',children:[]});
    for(const [i,f] of fragments.entries()){
      const childId=id+'_line_'+(i+1);
      need(!nodes.has(childId)&&f.text.length<=400,'Invalid positioned copy line: '+childId);
      const h=Math.max(f.h+2,f.fontSize+5);
      const leaf={id:childId,type:'label',text:f.text,x:round(f.x),y:round(f.y),
        w:round(Math.max(12,f.w+5)),h:round(h),lineHeight:round(h),fontSize:f.fontSize,color:f.color,
        fontWeight:f.fontWeight,fontFamily:f.fontFamily,letterSpacing:f.letterSpacing,wrap:false};
      node.children.push(leaf);index(leaf);restoredCopy.push(childId);
    }
  }
  let contract=mapping===null?{}:structuredClone(mapping);
  if(mapping===null&&manifest.contract!==null){
    need(Buffer.byteLength(manifest.contract)<=NATIVE_BYTES,'Native page contract exceeds 128 KiB');
    try {contract=JSON.parse(manifest.contract);}catch {fail('E_DESIGN_CONTRACT','rp-native-contract is not valid JSON');}
  }
  need(allKeys(contract,['click','on','slots','pageOn','names','repeaters','vectors','initial','styles',...(mapping!==null?['autoVectors','folder','alignment','nativeViewer']:[])]), 'Unknown native page contract key');
  for(const [key,table] of Object.entries(contract)) if(!['vectors','folder','alignment','autoVectors'].includes(key))need(object(table),'Native contract '+key+' must be an object');
  if(Object.hasOwn(contract,'alignment'))need(['left','center'].includes(contract.alignment),'Page alignment must be left or center');
  for(const key of ['folder','alignment','nativeViewer'])if(Object.hasOwn(contract,key))result[key]=contract[key];
  const slots=contract.slots??{};
  const hydration=new Map();
  const nativeSlots=[],nativeRowControls=[];
  const formLosses=new Set((ordinary.summary.warnings??[]).filter(w=>w.feature.startsWith('Native select cannot')
    || w.feature.startsWith('Native text field cannot')).map(w=>w.node));
  need(mapping!==null || Object.keys(slots).length===manifest.slots.length&&manifest.slots.every(id=>Object.hasOwn(slots,id)),
    'Every marked native slot must have exactly one definition');
  const externalFields=new Set(['src','url','href','asset','html','code','css','customFilter','backgroundImage','className']);
  const knownSlotTypes=SLOT_TYPES;
  const requiredTables=[];
  function checkSemantic(value,depth=0) {
    need(depth<=28,'Native contract too deeply nested');
    if(value===null||typeof value!=='object')return;
    for(const [key,v] of Object.entries(value)){
      need(!['__proto__','prototype','constructor'].includes(key),'Invalid native key: '+key);
      need(!externalFields.has(key),'External or executable field is not allowed in native design: '+key);
      if(key==='type') need(v!=='open-link'&&v!=='navigate-url'&&v!=='image','External actions/assets belong outside the static design contract');
      if(typeof v==='string'&&['fill','stroke','color','fontFamily','shadow','gradient','fills','shadows'].includes(key))
        need(!/[;{}\\]/.test(v)&&!/(?:url|image-set|cross-fade|element)\s*\(/i.test(v),'External or executable paint is not allowed: '+key);
      checkSemantic(v,depth+1);
    }
  }
  checkSemantic(contract);
  for(const [id,requested] of Object.entries(slots)){
    const def=structuredClone(requested);
    const placeholder=nodes.get(id);
    need(mapping===null||def?.type!=='repeater','Use measured repeater row promotion, not a hand-written slot, for a frozen design');
    need(validId(id)&&object(def)&&def.id===id&&knownSlotTypes.includes(def.type)&&placeholder&&(mapping!==null||placeholder.type==='box'),
      'Native slot needs a supported native node with the exact ID: '+id);
    if(def.type==='table'){
      need(ordinary.tableParts.get(id)==='table'&&allKeys(def,['type','id','name']),
        'Native table slots require a measured HTML table with its original cells: '+id,'E_DESIGN_SLOT_TYPE');
      if(def.name!==undefined)placeholder.name=goodName(def.name,id);
      requiredTables.push(id);
      continue;
    }
    if(def.type==='repeater'){
      const dataset=Object.hasOwn(projectNative.datasets??{},def.dataset??'')?projectNative.datasets[def.dataset]:null;
      const rows=Array.isArray(dataset)?dataset:dataset?.rows;
      need(rows&&validId(def.key)&&object(def.template)&&Number.isFinite(def.rowHeight)&&def.rowHeight>0
        && rows.every(r=>typeof r[def.key]==='string'&&r[def.key].length>0)&&new Set(rows.map(r=>r[def.key])).size===rows.length,
        'Repeater requires declared data with unique text keys, rowHeight and one editable template: '+id);
      const gap=def.rowGap??8;
      need(Number.isFinite(gap)&&gap>=0&&(def.pageSize===undefined||Number.isInteger(def.pageSize)&&def.pageSize>0),
        'Repeater rowGap must be nonnegative and pageSize must be a positive integer: '+id);
      const capacity=Math.max(0,Math.floor((placeholder.h+gap)/(def.rowHeight+gap)));
      need((def.pageSize??rows.length)<=capacity,
        'Repeater rows do not fit the visible slot; increase its height or declare a fitting pageSize: '+id,'E_DESIGN_SLOT_SIZE');
    }
    const {x,y,w,h,name}=placeholder;
    if(mapping!==null&&def.type==='dynamic-panel'){
      const initial=def.states?.[0];
      need(allKeys(initial,['id','name'])&&validId(initial.id)&&Array.isArray(def.states)&&def.states.length>1
        &&(def.activeState===undefined||def.activeState===initial.id),
        'A promoted panel takes its first state directly from the original HTML region; declare only first id/name.',
        'E_DESIGN_PANEL_INITIAL');
      const rootId=id.slice(0,42)+'_initial_'+hash(id+':'+initial.id).slice(0,5);
      initial.root={...structuredClone(placeholder),id:rootId,x:0,y:0,w,h};
      initial.name=goodName(initial.name,initial.id);
    }else if(mapping!==null){
      need(def.type===placeholder.type,'A generic painted region cannot be relabeled as a different native form/table type. Use the corresponding HTML control or the full native workflow.','E_DESIGN_SLOT_TYPE');
    }
    for(const child of placeholder.children??[])deindex(child);
    need(!['x','y','w','h'].some(k=>Object.hasOwn(def,k)),'Native slot dimensions come from HTML: '+id);
    for(const key of Object.keys(placeholder))delete placeholder[key];
    Object.assign(placeholder,structuredClone(def),{x,y,w,h});
    if(name&&!placeholder.name)placeholder.name=name;
    nodes.delete(id);index(placeholder);
    nativeSlots.push({id,type:def.type,name:placeholder.name||id,x,y,w,h,...(def.dataset?{dataset:def.dataset,
      rowCount:(projectNative.datasets[def.dataset].rows??projectNative.datasets[def.dataset]).length}:{})});
  }
  for(const [id,name] of Object.entries(contract.names??{})){
    need(validId(id)&&nodes.has(id),'Unknown measured node to name: '+id);
    nodes.get(id).name=goodWidgetName(name,id);
  }
  for(const [anchorId,rule] of Object.entries(contract.repeaters??{})){
    const anchor=nodes.get(anchorId);
    const promoted=liftMeasuredRepeater(anchor,rule,projectNative,nodes,page.id,formLosses);
    for(const member of promoted.members)deindex(member);
    const idx=anchor.children.indexOf(promoted.members[0]);
    anchor.children.splice(idx,promoted.members.length,promoted.node);
    index(promoted.node);
    nativeSlots.push(promoted.report);
    nativeRowControls.push(...promoted.rowForms);
    if(promoted.node.on?.itemload)hydration.set(promoted.node.id,promoted.node.on.itemload);
  }
  for (const [id,list] of Object.entries(contract.click??{})){
    const node=nodes.get(id);
    need(validId(id)&&(node?.type==='button'||mapping!==null&&node?.type==='box'&&node.children?.length)
      && Array.isArray(list)&&list.length>0,'click requires a measured button or container and nonempty actions: '+id);
    need(!node.on?.click,'Duplicate click declaration: '+id);
    node.on={...node.on,click:structuredClone(list)};
  }
  for (const [id,events] of Object.entries(contract.on??{})){
    need(validId(id)&&nodes.has(id)&&object(events)&&Object.keys(events).length>0,'Event source not in the editable scene: '+id);
    const node=nodes.get(id);
    const incoming=structuredClone(events);
    const normalize=e=>['itemload','itemLoad','item-load','OnItemLoad'].includes(e)?'itemload':e;
    const keys=Object.keys(incoming).map(normalize);
    need(keys.length===new Set(keys).size,'Duplicate event declaration: '+id);
    for(const [name,value] of Object.entries(incoming)) {
      const key=normalize(name);
      if(key==='itemload'&&hydration.has(id)) {
        const authored=Array.isArray(value)?value:[value];
        // Hydrate every row before evaluating any authored condition. Only a
        // leading, named unconditional case is guaranteed to run on every row.
        const first=authored[0], leading=first?.cases;
        const unconditional=Array.isArray(leading)&&leading.length===1&&leading[0];
        if(unconditional&&typeof unconditional.label==='string'&&!Object.hasOwn(unconditional,'when')
           &&!Object.hasOwn(unconditional,'else')&&Array.isArray(unconditional.actions)&&unconditional.actions.length){
          unconditional.actions=[...hydration.get(id),...unconditional.actions];
          node.on.itemload=authored;
        }else node.on.itemload=[...hydration.get(id),...authored];
        hydration.delete(id);
      }else {
        need(!Object.hasOwn(node.on??{},key),'Duplicate event declaration: '+id);
        node.on={...node.on,[key]:value};
      }
    }
  }
  // Measuring a dialog often requires displaying it on the frozen design surface.
  // Author *runtime* initial visibility independently, without inventing OnLoad.
  for(const [id,state] of Object.entries(contract.initial??{})){
    need(validId(id)&&nodes.has(id)&&allKeys(state,['visible','disabled'])&&Object.keys(state).length>0&&Object.values(state).every(v=>typeof v==='boolean'),
      'initial accepts only boolean visible/disabled on a measured native node: '+id);
    Object.assign(nodes.get(id),state);
  }
  if (contract.pageOn)result.on=structuredClone(contract.pageOn);
  // A blank leaf that is explicitly written as text is a real text host.
  // Never drop children or infer purpose from the id/name alone.
  const recognizeTextHost=spec=>{
    if(Array.isArray(spec)){for(const entry of spec)recognizeTextHost(entry);return;}
    if(!object(spec))return;
    if(spec.type==='set-text'){
      const id=typeof spec.target==='string'?spec.target:spec.target?.ref;
      const n=nodes.get(id);
      if(n?.type==='box'&&!n.children?.length&&!n.text&&!n.src){
        n.type='label';n.text='';delete n.children;delete n.layout;
      }
    }
    for(const k of ['actions','then','else','cases'])if(spec[k])recognizeTextHost(spec[k]);
  };
  for(const n of [result,...nodes.values()])for(const e of Object.values(n.on??{}))recognizeTextHost(e);
  const stateKinds=new Set(['button','label','paragraph','badge','input','textarea','checkbox','radio','combobox','listbox']);
  const stateKeys=['fill','stroke','color','fontFamily','fontSize','fontWeight','radius','strokeWidth','opacity'];
  need(contract.styles===undefined||object(contract.styles),'styles must map editable node IDs to state paints');
  for(const [id,styles] of Object.entries(contract.styles??{})){
    const node=nodes.get(id);
    need(validId(id)&&node&&stateKinds.has(node.type)&&allKeys(styles,['hover','selected','disabled','focused'])&&Object.keys(styles).length>0,
      'styles requires a supported editable control or text node: '+id,'E_DESIGN_STATE_STYLE');
    for(const [state,paint] of Object.entries(styles)){
      need(allKeys(paint,stateKeys)&&Object.keys(paint).length>0&&Object.entries(paint).every(([k,v])=>
        ['fill','stroke','color','fontFamily'].includes(k)?typeof v==='string'&&!/[;{}\\]/.test(v)&&!/(?:url|image-set|cross-fade|element)\s*\(/i.test(v):Number.isFinite(v)&&v>=0),
        'Invalid state paint for '+id+'/'+state,'E_DESIGN_STATE_STYLE');
      node.styles={...(node.styles??{}),[state]:{...(node.styles?.[state]??{}),...structuredClone(paint)}};
    }
  }
  const tables=promoteHtmlTables(result.root,ordinary.tableParts,[result.on,...Array.from(nodes.values(),n=>n.on)]);
  for(const id of requiredTables)need(tables.some(t=>t.id===id),
    'A native table requires a contiguous rectangular text grid without merged cells or row actions: '+id,'E_DESIGN_REQUIRED_NATIVE');
  nativeSlots.push(...tables);
  if(mapping!==null){
    const authoredBounds=measureRecord(ordinary).data;
    // The browser has already identified ordinary native form controls.
    // Repeater/template control ownership remains in the dedicated row report.
    const known=new Set([...nativeSlots,...nativeRowControls].map(s=>s.id));
    for(const n of nodes.values()) {
      if(known.has(n.id)||formLosses.has(n.id)||scopes.get(n.id)!==page.id+'/'+n.id)continue;
      if(!['input','textarea','checkbox','radio','combobox','listbox'].includes(n.type))continue;
      nativeSlots.push({id:n.id,name:n.name??n.id,type:n.type==='input'&&n.multiline?'textarea':n.type});
    }
    for(const slot of nativeSlots){
      const bounds=authoredBounds.find(record=>record.id===slot.id);
      if(bounds)slot.expectedBounds={x:bounds.x,y:bounds.y,w:bounds.w,h:bounds.h};
    }
  }
  const declaredEvents=[], nativeActions=[];
  const checkActionList=(list,depth=0)=>{
    need(Array.isArray(list)&&list.length&&depth<=16,'An event must use explicit, bounded JSON action objects');
    for(const item of list){
      need(object(item),'Native design does not accept executable code or inline action shorthand');
      if(item.type)nativeActions.push(item);
      if(item.actions)checkActionList(item.actions,depth+1);
      if(item.cases)checkActionList(item.cases,depth+1);
      for(const branch of [item.then,item.else]){
        if(Array.isArray(branch))checkActionList(branch,depth+1);
        else if(object(branch))checkActionList([branch],depth+1);
        else need(typeof branch!=='string','Action branches must use explicit JSON');
      }
    }
  };
  for(const node of [...nodes.values(),{id:page.id,on:result.on,pageLevel:true}]){
    for(const [event,actions] of Object.entries(node.on??{})){
      const list=Array.isArray(actions)?actions:actions?.cases;
      checkActionList(list);
      // Give unpainted containers their measured hit extent, including gaps
      // between icon and text. The interaction stays on the group alone.
      if(mapping!==null&&node.type==='box'&&node.children?.length&&['click','OnClick'].includes(event))
        node.fill??='#00000000';
      declaredEvents.push({id:node.id,name:node.name??node.id,type:node.type,event,...(node.pageLevel?{pageLevel:true}:{scope:scopes.get(node.id)})});
    }
  }
  // A proved source paint is normalized to transparent, not a new RP/1
  // clipping feature. Its logical box remains addressable and a later
  // explicit Studio fill edit creates a real native paint shape again.
  const clippedPaintAliases=[];
  const fixedActions=new Set(['set-variable','set-text','set-value','set-check','set-option','set-selected','disable','enable','hide','show','focus',
    'data-update','data-add','data-delete','data-filter','data-clear-filter','data-sort','data-clear-sort']);
  const mentioned=(value,id)=>{
    if(typeof value==='string')return value.includes(id);
    if(value&&typeof value==='object')return Object.entries(value).some(([k,v])=>k===id||mentioned(v,id));
    return false;
  };
  const actionContracts=[contract.click,contract.on,contract.pageOn,contract.initial,contract.styles,contract.names,contract.slots,
    ...Object.values(contract.repeaters??{})];
  const plainBox=n=>n?.type==='box'&&!n.name&&!n.on&&!n.styles&&!n.tableColumns&&n.visible!==false&&n.opacity===undefined&&n.rotation===undefined&&
    !n.shadow&&!n.gradient&&!n.fills&&!n.shadows&&Array.isArray(n.children)&&n.children.length;
  const descendants=n=>[n,...(n.children??[]).flatMap(descendants)];
  for(const proof of manifest.clippedPaint??[]){
    if(!nativeActions.every(a=>fixedActions.has(a.type)))break;
    const child=nodes.get(proof.child),owner=nodes.get(proof.owner);
    if(!plainBox(child)||!plainBox(owner)||!owner.children.includes(child)||scopes.get(proof.child)!==page.id+'/'+proof.child||
      scopes.get(proof.owner)!==page.id+'/'+proof.owner||actionContracts.some(v=>mentioned(v,proof.child)||mentioned(v,proof.owner))||
      !/^#[0-9a-f]{6}$/i.test(child.fill??'')||child.fill.toUpperCase()!==owner.fill?.toUpperCase()||
      child.radius||child.stroke&&child.strokeWidth||
      [child.w,child.h,owner.w,owner.h,child.x,child.y].join(',')!==
        [proof.rect.w,proof.rect.h,proof.ownerRect.w,proof.ownerRect.h,proof.rect.x-proof.ownerRect.x,proof.rect.y-proof.ownerRect.y].join(','))continue;
    const earlier=owner.children.slice(0,owner.children.indexOf(child));
    if(earlier.length!==proof.preceding.length||earlier.some((n,i)=>n.id!==proof.preceding[i]))continue;
    const precedingNodes=earlier.flatMap(descendants);
    if(precedingNodes.some(n=>['dynamic-panel','repeater'].includes(n.type)||n.shadow||n.rotation||
      Object.values(n.styles??{}).some(style=>Object.keys(style).some(key=>!['fill','stroke','color','opacity'].includes(key)))||
      nativeActions.some(a=>['set-text','set-value','set-option'].includes(a.type)&&mentioned(a,n.id))))continue;
    const color=child.fill;
    // A transparent explicit fill survives Studio normalization; omission
    // may inherit defaults. The authored background is retained in evidence.
    child.fill='#00000000';
    clippedPaintAliases.push({...proof,fill:color,childScope:scopes.get(proof.child),ownerScope:scopes.get(proof.owner),
      normalForm:'transparent-clipped-paint'});
  }
  autoNameInteractiveDesignNodes(result, nodes, ordinary);
  for (const ev of declaredEvents) {
    if (!ev.pageLevel && nodes.has(ev.id)) ev.name = nodes.get(ev.id).name ?? ev.id;
  }
  // Surviving static copy can be checked by exact source-map scope. Promoted
  // repeater fields are checked against the dataset and item template instead.
  const copy=[];
  for(const id of new Set(ordinary.textRuns?.map(run=>run.nodeId))){
    const node=nodes.get(id);
    if(typeof node?.text==='string'&&scopes.get(id)===page.id+'/'+id)
      copy.push({scope:scopes.get(id),text:node.text});
  }
  return {page:result,copy,report:{id:page.id,pageName:result.name,...ordinary.summary,projected,restoredCopy,nativeSlots,nativeRowControls,declaredEvents,clippedPaintAliases,clippedPaintProbe:manifest.clippedPaintProbe,
    scriptsIgnored:manifest.ignoredScripts,editability:'native shapes, text and supported explicit native widgets; bitmap assets stay separate'}};
}

function parseDesignInput(design,cwd) {
  need(allKeys(design,[...safeKeys,'pages','native']),'Use design:{html or source,viewport} or design:{pages:[...]}');
  const {pages:nested,native:projectNative={},...single}=design;
  need(nested===undefined || (Array.isArray(nested)&&nested.length>=1&&nested.length<=MAX_DESIGN_PAGES
    && Object.keys(single).every(k=>k==='name')),`Use up to ${MAX_DESIGN_PAGES} pages or a single HTML source, not both`);
  let sourceBytes=0;
  const descriptors=(nested??[single]).map((raw,i)=>{
    const input=pageInput(raw,cwd);
    sourceBytes+=Buffer.byteLength(input.html);
    need(sourceBytes<16*1024*1024,'The frozen HTML package exceeds 16 MiB','E_DESIGN_SIZE');
    const id=raw.id??(nested?null:'page_1');
    need(validId(id),'Stable page ID required: '+(id??i),'E_DESIGN_ID');
    return {...input,id,name:raw.name};
  });
  need(new Set(descriptors.map(p=>p.id)).size===descriptors.length,'Design page IDs must be unique','E_DESIGN_ID');
  return {name:single.name,descriptors,projectNative};
}

function validateNativeContract(projectNative){
  need(allKeys(projectNative,['datasets','variables'])&&Buffer.byteLength(JSON.stringify(projectNative))<=NATIVE_BYTES,
    'Project native contract permits up to 128 KiB of inline datasets and variables');
  if (projectNative.datasets!==undefined){
    need(object(projectNative.datasets),'Native datasets must be an object');
    for(const [key,value] of Object.entries(projectNative.datasets)){
      const rows=Array.isArray(value)?value:value?.rows;
      need(validId(key) && (Array.isArray(value)||allKeys(value,['rows','columns','key','shared'])) && (value.shared===undefined||value.shared===true) && Array.isArray(rows)&&rows.length<=300
        && rows.every(row=>object(row)&&Object.keys(row).length<=40&&Object.entries(row).every(([k,v])=>validId(k)&&dataType(v))),
        'Dataset requires inline scalar rows, up to 300 × 40: '+key);
    }
  }
  if (projectNative.variables!==undefined){
    need(object(projectNative.variables)&&Object.entries(projectNative.variables).every(([key,entry])=>validId(key)&&
      (dataType(entry)||allKeys(entry,['type','value','default'])&&Object.values(entry).every(dataType))),
      'Native variables must be named RP/1 scalar declarations');
  }
}

export function isDesignFreeze(design) {
  return object(design)&&design.mode!=='inline-compat'&&design.draft===undefined;
}

const hash=value=>createHash('sha256').update(value).digest('hex');
const frozenKinds=['repeater','dynamic-panel','input','textarea','checkbox','radio','combobox','listbox','table','master','adaptive-view'];
const freezeSchemaVersion=1;

function measureRecord(ordinary){
  const data=[],tree=ordinary.spec.pages[0].root;
  const walk=(node,parentId,x,y)=>{
    x+=node.x??0;y+=node.y??0;
    data.push({id:node.id,parentId,x,y,w:node.w,h:node.h,type:node.type,
      ...(node.text?{text:String(node.text).slice(0,120)}:{})});
    for(const child of node.children??[])walk(child,node.id,x,y);
  };
  walk(tree,null,0,0);
  return {geometry:hash(JSON.stringify(data.map(({type,text,...geometry})=>geometry))),data};
}

function requiredNative(input){
  need(Array.isArray(input)&&input.length<=16,'requiredNative must be an array of named native requirements');
  return input.map(x=>typeof x==='string'?{type:x}:x).map(x=>{
    need(allKeys(x,['type','page','target'])&&frozenKinds.includes(x.type)
      &&(x.page===undefined||validId(x.page))&&(x.target===undefined||validId(x.target)),
      'requiredNative names a real native capability and optional stable page / target IDs');
    return {...x};
  });
}

function unopened(captured){
  need(captured.details.contract===null&&!captured.details.slots.length&&!captured.details.copy.length,
    'First freeze ordinary HTML. Put your native decisions into the separate mapping, not markup. Old annotated designs may explicitly use mode:inline-compat.',
    'E_DESIGN_EARLY_BINDING');
}

export async function freezeNativeDesign(design,{cwd,draftPrefix}={}){
  need(isDesignFreeze(design),'A fresh design draft requires ordinary HTML');
  const {requiredNative:hard=[],...input}=design;
  need(input.native===undefined,'Author ordinary HTML first; attach native datasets after freeze','E_DESIGN_EARLY_BINDING');
  const parsed=parseDesignInput(input,cwd);
  const required=requiredNative(hard);
  need(required.every(x=>!x.page||parsed.descriptors.some(p=>p.id===x.page)),'Required native page is not in the draft');
  const pages=[];
  for(const {id,html,vp,name} of parsed.descriptors){
    const captured=await captureDesign(html,vp,{late:true,autoVectors:true});
    unopened(captured);
    need(captured.details.islands.every(s=>s.autoIndex!==undefined),'Submit ordinary SVG first; select editable SVG islands after freeze','E_DESIGN_EARLY_BINDING');
    const ordinary=normalizeHtmlSnapshot(captured.snapshot,{vp,fitCanvas:'viewport',effectiveDomain:vp.width<=520?'mobile':'web',editableDesign:true});
    const measured=measureRecord(ordinary);
    const vectorCandidates=[...ordinary.vectorIds.values()];
    pages.push({id,name:name??captured.snapshot.title??id,html,viewport:vp,sourceSha256:hash(html),geometrySha256:measured.geometry,
      // Context is bounded; the full locator list remains in the immutable file.
      measured:measured.data,textRuns:captured.snapshot.textRuns,warnings:captured.snapshot.warnings,...(vectorCandidates.length?{vectorCandidates}:{})});
  }
  const value=JSON.stringify({version:freezeSchemaVersion,kind:'zee-rp-html-draft',name:parsed.name,requiredNative:required,pages});
  need(Buffer.byteLength(value)<16*1024*1024,'The frozen HTML package exceeds 16 MiB','E_DESIGN_SIZE');
  const sha256=hash(value);
  const path=draftPrefix+'.design-'+sha256.slice(0,16)+'.json';
  assertWritable(path);
  mkdirSync(dirname(path),{recursive:true});
  try{writeFileSync(path,value,{flag:'wx'});}catch(error){
    if(error.code!=='EEXIST'||hash(readFileSync(path))!==sha256)throw error;
  }
  const draft={path,sha256};
  const ready=describeNativeHtmlDesign({draft,cwd});
  return {ok:true,status:'awaiting-mapping',stage:'map-native',route:'html-native-design',draft,requiredNative:required,
    pages:pages.map(({id,name,viewport,sourceSha256,geometrySha256,measured,textRuns,warnings,vectorCandidates})=>({id,name,viewport,sourceSha256,geometrySha256,textRunCount:textRuns.length,
      ...(vectorCandidates?{vectorCandidates:vectorCandidates.slice(0,65)}:{}),
      measured:measured.slice(0,65),...(measured.length>65?{fullLocatorListInDraft:true}:{}),warnings})),
    next:{discover:{tool:'studio_describe',arguments:{topic:'html-design',draft}}, mappingContract:ready},
    supportingNote:'No .rp has been constructed. Original HTML and its anchor positions are frozen; bind intent, not visual resemblance.'};
}

export function readFrozenDesign(draft,cwd){
  need(allKeys(draft,['path','sha256'])&&typeof draft.path==='string'&&/^[a-f0-9]{64}$/.test(draft.sha256??''),
    'Supply draft:{path,sha256} from the freeze response','E_DESIGN_DRAFT');
  const path=resolve(resolveWorkDir(cwd),draft.path);
  assertNotProtected(path);
  const stat=statSync(path);
  need(stat.isFile()&&stat.size<16*1024*1024,'Frozen design exceeds the readable size limit','E_DESIGN_DRAFT');
  const bytes=readFileSync(path);
  need(hash(bytes)===draft.sha256,'Frozen design changed. Freeze a new revision instead of compiling stale mappings.','E_DESIGN_DRAFT_STALE');
  const value=JSON.parse(bytes.toString('utf8'));
  need(value.version===freezeSchemaVersion&&value.kind==='zee-rp-html-draft'&&Array.isArray(value.pages),'Unrecognized frozen design','E_DESIGN_DRAFT');
  return {draft:{path,sha256:draft.sha256},value};
}

export function saveDesignProvenance(directory,payload){
  if(!payload)return;
  const sourceDir=resolve(directory,'authored-html');
  mkdirSync(sourceDir,{recursive:true});
  for(const page of payload.frozen.pages)
    writeFileSync(resolve(sourceDir,page.id+'.html.txt'),page.html,{encoding:'utf8',flag:'wx'});
  const pages=payload.frozen.pages.map(({id,name,viewport,sourceSha256,geometrySha256})=>({id,name,viewport,sourceSha256,geometrySha256,
    source:'authored-html/'+id+'.html.txt'}));
  const map=JSON.stringify(payload.mapping,null,2)+'\n';
  const source={version:1,draftSha256:payload.draft.sha256,mappingSha256:hash(map),requiredNative:payload.frozen.requiredNative,pages};
  writeFileSync(resolve(directory,'frozen-design.json'),JSON.stringify(source,null,2)+'\n',{flag:'wx'});
  writeFileSync(resolve(directory,'native-mapping.json'),map,{flag:'wx'});
}

export function designProvenanceFiles(from,expected){
  if(!expected)return [];
  need(from,'Missing design project directory','E_DESIGN_PROVENANCE');
  const bounded=(name,limit)=>{
    const path=resolve(from,name);
    assertNotProtected(path);
    const stat=lstatSync(path,{throwIfNoEntry:false});
    need(stat?.isFile()&&stat.size<=limit,'Missing or untrusted design companion: '+name,'E_DESIGN_PROVENANCE');
    return readFileSync(path);
  };
  const header=bounded('frozen-design.json',64*1024);
  const manifest=JSON.parse(header.toString('utf8'));
  need(manifest.version===1&&manifest.draftSha256===expected&&Array.isArray(manifest.pages)&&manifest.pages.length>0&&manifest.pages.length<=MAX_DESIGN_PAGES,
    'Design companion does not match its source lineage','E_DESIGN_PROVENANCE');
  const map=bounded('native-mapping.json',NATIVE_BYTES*2);
  need(hash(map)===manifest.mappingSha256,'Native mapping companion changed','E_DESIGN_PROVENANCE');
  const files=[['frozen-design.json',header],['native-mapping.json',map]];
  need(lstatSync(resolve(from,'authored-html'),{throwIfNoEntry:false})?.isDirectory(),
    'Missing or untrusted design directory: authored-html','E_DESIGN_PROVENANCE');
  const seen=new Set();
  for(const {id,source,sourceSha256} of manifest.pages){
    need(validId(id)&&source==='authored-html/'+id+'.html.txt'&&!seen.has(id),'Invalid design companion path','E_DESIGN_PROVENANCE');
    seen.add(id);
    const bytes=bounded(source,HTML_BYTES);
    need(hash(bytes)===sourceSha256,'Frozen HTML companion changed: '+id,'E_DESIGN_PROVENANCE');
    files.push([source,bytes]);
  }
  return files;
}

export function copyDesignProvenance(from,to,expected){
  const files=designProvenanceFiles(from,expected);
  if(!files.length||!to||resolve(from)===resolve(to))return;
  for(const [relative,bytes] of files){
    const path=resolve(to,relative);
    assertWritable(path);
    mkdirSync(dirname(path),{recursive:true});
    try{writeFileSync(path,bytes,{flag:'wx'});}catch(error){
      if(error.code!=='EEXIST'||!lstatSync(path).isFile()||hash(readFileSync(path))!==hash(bytes))throw error;
    }
  }
}

export async function projectNativeDesign(design,{cwd,assetsDir,name,domain}={}) {
  let parsed,mapping=null,source=null;
  if(design?.draft!==undefined){
    need(allKeys(design,['draft','mapping'])&&allKeys(design.mapping,['native','pages','autoVectors'])
      &&(design.mapping.autoVectors===undefined||typeof design.mapping.autoVectors==='boolean')
      &&Buffer.byteLength(JSON.stringify(design.mapping))<=NATIVE_BYTES,'Post-HTML conversion needs the frozen draft and an explicit mapping object');
    const {draft,value}=readFrozenDesign(design.draft,cwd);
    parsed=parseDesignInput({name:value.name,pages:value.pages.map(({id,name,html,viewport})=>({id,name,html,viewport})),
      native:design.mapping.native},cwd);
    mapping=design.mapping.pages??{};
    need(object(mapping)&&Object.keys(mapping).every(id=>parsed.descriptors.some(p=>p.id===id)),
      'A mapping page must exist in the frozen HTML');
    source={draft,frozen:value,mapping:structuredClone(design.mapping)};
  }else{
    need(design?.mode==='inline-compat','Freeze the HTML before requesting native conversion','E_DESIGN_FREEZE_REQUIRED');
    const {mode,...input}=design;
    parsed=parseDesignInput(input,cwd);
  }
  const {descriptors,projectNative}=parsed;
  validateNativeContract(projectNative);
  const reports=[];
  let spec;
  const staticCopy=[];
  for (const {id,name:pageName,html,vp} of descriptors){
    const pageMap=mapping===null?null:(mapping[id]??{});
    const vectors=pageMap?.vectors??[];
    need(Array.isArray(vectors)&&vectors.length<=12&&vectors.every(validId)&&new Set(vectors).size===vectors.length,
      'Choose unique measured SVG IDs for post-HTML promotion');
    const autoVectors=pageMap?.autoVectors===undefined?(design.mapping?.autoVectors??false):pageMap.autoVectors;
    need(typeof autoVectors==='boolean','autoVectors must be boolean');
    const captured=await captureDesign(html,vp,{vectors,autoVectors,late:source!==null,paintProof:source!==null});
    if(source)unopened(captured);
    const effectiveDomain=domain??(vp.width<=520?'mobile':'web');
    const ordinary=normalizeHtmlSnapshot(captured.snapshot,{vp,domain,assetsDir,fitCanvas:'viewport',
      name:parsed.name??name,effectiveDomain,editableDesign:true});
    if(source){
      const sealed=source.frozen.pages.find(page=>page.id===id);
      need(sealed.sourceSha256===hash(html)&&sealed.geometrySha256===measureRecord(ordinary).geometry
        &&(!sealed.textRuns||JSON.stringify(sealed.textRuns)===JSON.stringify(ordinary.textRuns)),
        'Measured layout differs from the frozen original; re-freeze instead of silently binding elsewhere: '+id,'E_DESIGN_LAYOUT_DRIFT');
    }
    const paints=captured.snapshot.statePaint;
    if(paints){
      const apply=node=>{
        const sampled=Object.hasOwn(paints.samples,node.id)?paints.samples[node.id]:null;
        if(sampled){
          if(sampled.normal)for(const [key,value] of Object.entries(sampled.normal))if(value!==null&&value!==undefined){
            if(key==='opacity'&&['checkbox','radio','combobox','listbox'].includes(node.type)){
              if(value===1)delete node.opacity;
              else paints.warnings.push({node:node.id,feature:'Native option/check control cannot preserve non-default normal opacity'});
            }else node[key]=value;
          }
          if(Object.keys(sampled.styles).length)node.styles=sampled.styles;
        }
        for(const child of node.children??[])apply(child);
      };
      apply(ordinary.spec.pages[0].root);
      ordinary.summary.warnings.push(...paints.warnings);
    }
    const item=applyDesign(ordinary,captured.details,{id,name:pageName},projectNative,pageMap);
    if(!spec)spec={...ordinary.spec,...projectNative,authoringRoute:'html-native-design',pages:[]};
    need(!spec.pages.some(p=>p.name===item.page.name),'Native Axure page names must be distinct: '+item.page.name,'E_DESIGN_NAME');
    spec.pages.push(item.page);
    staticCopy.push(...item.copy);
    reports.push({...item.report,viewport:vp,requestsBlocked:captured.blocked,...(source?{textRunCount:ordinary.textRuns.length}:{})});
  }
  if(source){
    const owners=new Map();
    for(const p of reports)for(const repeater of p.nativeSlots.filter(slot=>slot.type==='repeater')){
      const prior=owners.get(repeater.dataset);
      if(prior)need(projectNative.datasets?.[repeater.dataset]?.shared===true&&prior.page===p.id,
        'Multiple repeaters must declare a shared dataset on one page or use different datasets: '+repeater.dataset,
        'E_DESIGN_REPEATER_DATASET_SCOPE');
      owners.set(repeater.dataset,{page:p.id});
    }
  }
  const hard=source?.frozen.requiredNative??[];
  for(const wanted of hard)need(reports.some(p=>(!wanted.page||p.id===wanted.page)&&
    [...p.nativeSlots,...p.nativeRowControls].some(w=>w.type===wanted.type&&(!wanted.target||w.id===wanted.target))),
    'Required native '+wanted.type+' is not in the mapping. Use a real supported binding or the full native route.', 'E_DESIGN_REQUIRED_NATIVE');
  if(source)spec.designLineage={draftSha256:source.draft.sha256,requiredNative:hard};
  return {spec,staticCopy,provenance:source,report:{route:'html-native-design',stage:source?'mapped':'inline-compat',requiredNative:hard,
    ...(source?{draftSha256:source.draft.sha256}:{}),pages:reports,compatibility:'browser-measured fixed viewport; user-visible behavior is the declaration, not HTML scripts'}};
}
