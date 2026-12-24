// Optional, ordered canvas readback. The regular RP summary remains unchanged.
import { createHash } from 'node:crypto';
import { field } from './parse-payload.mjs';

const get = (node, key) => field(node ?? {}, key);
const val = (node, key) => get(node, key)?.value;
const str = (node, key) => get(node, key)?.text;
const list = (node, key) => get(node, key)?.items ?? [];
const deref = (graph, node) => node?.tag === 3 ? graph.objects.get(node.value)?.body : node;
const argb = value => {
  if (!Number.isInteger(value)) return undefined;
  const hex = (value >>> 0).toString(16).padStart(8, '0').toUpperCase();
  return '#' + hex.slice(2) + (hex.slice(0, 2) === 'FF' ? '' : hex.slice(0, 2));
};
const textAlign = value => ({ 0:'left', 1:'center', 2:'right', 3:'justify' })[value];
const refs = (node, key) => list(node, key).map(ref => ref.value).filter(Number.isInteger);
const props = body => new Map(list(body, 'PropList').map(p => {
  const flags = val(p, 'DOAName') >>> 0;
  return [flags & 0x3fffffff, { flags, value: get(p, 'Value') }];
}));

export function diagramOrder(graph, owner) {
  const diagram = graph.objects.get(val(owner?.body, 'diagram')) ?? owner;
  return refs(diagram?.body, 'diagram-objects');
}

export function createRpLayoutReader(docGraph) {
  const doc = [...docGraph.objects.values()].find(o => o.className === 'Axure:DesignDocument');
  const sheet = docGraph.objects.get(val(doc?.body, 'StyleSheet'));
  const defaultStyle = docGraph.objects.get(val(sheet?.body, 'DefaultStyle'));
  const defaults = props(defaultStyle?.body);
  const pageSheet=docGraph.objects.get(val(doc?.body,'PageStyleSheet'));
  const defaultPageStyle=props(docGraph.objects.get(val(pageSheet?.body,'DefaultPageStyle'))?.body);
  function forPage(graph,page){
    const local=props(graph.objects.get(val(page?.body,'page-style'))?.body);
    const prop=id=>(local.get(id)?.flags&0x40000000 ? local.get(id) : defaultPageStyle.get(id)??local.get(id))?.value;
    const fill=prop(7), type=str(fill,'fill-type'), background=argb(val(fill,'fill-color'));
    const size=prop(105),width=val(size,'Width'),height=val(size,'Height');
    const w=Number.isFinite(width)&&width>0?width:0,h=Number.isFinite(height)&&height>0?height:0;
    return { ...(type==='solid'&&background ? {background} : !fill ? {background:'#FFFFFF'} : {backgroundUnsupported:true}),
      viewerDimensions:{w,h},viewerMode:h>0?'device':w>0?'web':'auto',
      ...(w>0?{w}:{}),...(h>0?{h}:{}),
      ...(prop(26)?.value===1?{alignment:'center'}:{alignment:'left'}) };
  }
  const guidOf = (graph, node) => node?.tag === 17 ? graph.roots.find(n => n.tag === 30)?.values[node.value-1] : null;
  const styleKey = (graph, body) => [guidOf(graph, get(body, 'LibraryId')),guidOf(graph, get(body, 'Id'))].join(':');
  const custom = new Map([val(sheet?.body, 'DefaultStyle'), ...refs(sheet?.body, 'CustomStyles')].flatMap(ref => {
    const body = docGraph.objects.get(ref)?.body;
    return body ? [[styleKey(docGraph, body), props(body)]] : [];
  }));
  const assets = Object.create(null);
  let assetBytes = 0;
  // Only passive PNG/JPEG bytes, never a path, SVG script or a remote URL.
  function register(value) {
    const stream = get(value, 'Stream');
    if (stream?.tag !== 4 || typeof stream.value !== 'string' || stream.value.length > 24*1024*1024) return null;
    const bytes = Buffer.from(stream.value, 'base64');
    const ext = bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')) ? 'png'
      : bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 ? 'jpg' : null;
    if (!ext) return null;
    const key = 'native-' + createHash('sha256').update(bytes).digest('hex') + '.' + ext;
    if (!Object.hasOwn(assets, key)) {
      if (assetBytes + bytes.length > 32*1024*1024) return null;
      assetBytes += bytes.length;
      assets[key] = bytes.toString('base64');
    }
    return key;
  }

  function forWidget(graph, widget) {
    const body = widget.body;
    const localStyle = graph.objects.get(val(body, 'MyStyle'))?.body;
    const local = props(localStyle);
    const link = local.get(0)?.value, linkId = guidOf(graph,link);
    const matches = linkId ? [...custom].filter(([key])=>key.endsWith(':'+linkId)) : [];
    const shared = linkId ? custom.get([guidOf(graph,get(localStyle,'LibraryId')),linkId].join(':'))
      ?? (matches.length===1 ? matches[0][1] : null) : null;
    const limits = new Set();
    if (link?.tag === 17 && !shared && !/^0{32}$/.test(guidOf(graph, link) ?? '')) limits.add('unresolved-custom-style');
    if (list(body, 'AdaptiveStyles').length) limits.add('adaptive-styles');
    const prop = n => {
      const own = local.get(n);
      // Geometry is object truth, even if authors left native style flags unchecked.
      return (own && (n === 101 || n === 105 || (own.flags & 0x40000000)) ? own : shared?.get(n) ?? own ?? defaults.get(n))?.value;
    };
    const number = n => { const v=prop(n)?.value; return Number.isFinite(v) ? v : undefined; };
    const paint = n => {
      const p=prop(n);
      const type=str(p,'fill-type'), color=argb(val(p,'fill-color'));
      if (type && type !== 'solid' && type !== 'none' && type !== 'noFill') limits.add('unsupported-paint');
      return color ?? (type === 'none' || type === 'noFill' ? '#00000000' : undefined);
    };
    const position=prop(101), size=prop(105), location=get(body,'location')?.values, dimensions=get(body,'size')?.values;
    // Missing dimensions on a group are intentional and reconstructed from members.
    const ownSize=local.has(105);
    const isGroup=widget.className.endsWith(':Layer') || get(body,'DiagramObjects')?.tag===2;
    const width=ownSize || !isGroup ? val(size,'Width') ?? dimensions?.[0] : undefined;
    const height=ownSize || !isGroup ? val(size,'Height') ?? dimensions?.[1] : undefined;
    const style = isGroup ? {} : {
      fill:paint(7), stroke:paint(8), color:paint(6),
      strokeWidth:number(15), radius:number(71), opacity:number(70), rotation:number(50),
      fontFamily:prop(1)?.text, fontSize:number(2) === undefined ? undefined : number(2)*4/3,
      fontWeight:number(1001), italic:number(1002) ? true : undefined,
      underline:prop(5)?.value === true || undefined, strikethrough:prop(95)?.value === true || undefined,
      textAlign:textAlign(number(9)), textVerticalAlign:({0:'top',1:'middle',2:'bottom'})[number(10)],
    };
    const table=widget.className.endsWith(':Table'), cell=widget.className.endsWith(':TableCell');
    const edges=['left','top','right','bottom'];
    let mask=number(80);
    if (cell && edges.every(edge=>Number.isFinite(val(body,edge+'-border-width')))) {
      const strokes=new Map();
      mask=0;
      for (const [index,edge] of edges.entries()) {
        const width=val(body,edge+'-border-width'), color=argb(val(body,edge+'-border-color'));
        if (width<=0) continue;
        mask |= 1 << index;
        strokes.set(width+':'+color,{strokeWidth:width,stroke:color});
      }
      if (strokes.size>1) limits.add('mixed-table-cell-borders');
      else Object.assign(style,strokes.values().next().value ?? {strokeWidth:0,stroke:'#00000000'});
    }
    if (mask !== undefined && mask !== 15 && style.strokeWidth > 0) {
      for (const [i,side] of ['borderLeft','borderTop','borderRight','borderBottom'].entries()) style[side]=Boolean(mask & (1<<i));
    }
    const [left,top,right,bottom]=[11,12,13,14].map(n=>number(n) ?? 0);
    if ((cell || widget.className.endsWith(':VectorShape')) && left>=0 && left===right && !top && !bottom)
      style.textPaddingX=left;
    else if (!table && !isGroup && [left,top,right,bottom].some(n=>Math.abs(n)>0.01)) limits.add('native-text-insets');
    const textBlock=deref(graph,get(body,'RichTextBlock') ?? get(body,'TextBlock'));
    const paragraphs=list(get(textBlock,'attributed-string'),'Paragraphs');
    const runs=paragraphs.map(p=>{
      if (val(get(p,'ListInfo'),'ListType') || (textAlign(val(p,'HorizontalAlignment')) ?? style.textAlign) !== (textAlign(val(paragraphs[0],'HorizontalAlignment')) ?? style.textAlign)) limits.add('native-paragraph-formatting');
      return list(p,'Inlines').flatMap(r=>{
        const t=str(r,'Text');
        if (str(r,'Type') !== 'Axure:AttributedString:AxRun' || get(r,'Hyperlink') || val(r,'Baseline') || (val(r,'Stretch') !== undefined && val(r,'Stretch') !== 5)) limits.add('unsupported-rich-run');
        if (t===undefined) return [];
        return [{
          text:t,fontFamily:str(r,'Family'),fontSize:Number.isFinite(val(r,'Size'))?val(r,'Size')*4/3:undefined,
          fontWeight:val(r,'Weight'),color:argb(val(r,'Color')),italic:Boolean(val(r,'Style')),
          underline:val(r,'Underline')===true,strikethrough:val(r,'Strikethrough')===true,
          letterSpacing:Number.isFinite(val(r,'CharacterSpacing'))?val(r,'CharacterSpacing'):undefined,
        }];
      });
    });
    if (paragraphs.length) style.textAlign=textAlign(val(paragraphs[0],'HorizontalAlignment')) ?? style.textAlign;
    const spans=runs.flatMap((p,i)=>i ? [{text:'\n'},...p] : p);
    if (spans.length===1) Object.assign(style,Object.fromEntries(Object.entries(spans[0]).filter(([key,value])=>key!=='text'&&value!==undefined)));
    if (widget.className.endsWith(':VectorShape') && (val(body,'Shape') || list(body,'ControlPoints').length)) limits.add('non-rectangular-native-vector');
    if (list(body,'Gradients').length || number(50) !== undefined && isGroup && number(50) !== 0) limits.add('unsupported-transform');
    const image=widget.className.endsWith(':ImageBox') ? register(prop(27) ?? get(body,'Image')) : null;
    if (widget.className.endsWith(':ImageBox') && !image) limits.add('image-bytes-unavailable');
    return {
      ...style,
      x:val(position,'X') ?? location?.[0], y:val(position,'Y') ?? location?.[1], w:width, h:height,
      visible:val(body,'VisibleFromSettings')!==false, locked:val(body,'IsLocked')===true, disabled:val(body,'Disabled')===true,
      isGroup, childIds:refs(body,'DiagramObjects'), limits:[...limits],
      ...(table ? {table:{rows:val(body,'rows'),columns:val(body,'columns'),cells:refs(body,'cells')}} : {}),
      ...(image ? { image } : {}),
      ...(paragraphs.length && spans.length ? { text:spans.map(s=>s.text).join(''),...(spans.length>1?{spans}:{}) } :
          typeof str(textBlock,'text')==='string'?{text:str(textBlock,'text')}:{}),
      ...(val(body,'Selected')===true?{selected:true}:{}),
      ...(str(body,'radio-group')?{group:str(body,'radio-group')}:{}),
      ...(widget.className.endsWith(':ComboBox') || widget.className.endsWith(':ListBox') ? {
        options:refs(body,'list-options').flatMap(id=>{
          const o=graph.objects.get(id)?.body;
          const text=str(o,'object'); return text===undefined ? []:[{text,selected:val(o,'selected')===true}];
        }), multiple:val(body,'multiple')===true,
      }:{}),
    };
  }
  return { assets, forWidget, forPage };
}
