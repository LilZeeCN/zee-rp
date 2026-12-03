// Compile a frozen catalog / validated request / receipt plan into ordinary
// semantic RP/1. The intent and input rows are not Axure pages or a GUI macro.
const bad = (path, error) => {
  throw Object.assign(new Error(`${path}: ${error}`), {code:'E_CATALOG_INTENT', path});
};
const nonempty = (v,p) => {
  if (typeof v!=='string' || !v.trim() || v.length>2048 || /[\x00-\x08\x0b\x0c\x0e-\x1f]/u.test(v)) bad(p,'expected nonempty text');
  return v;
};
const key = (v,p) => {
  if (typeof v!=='string' || !/^[A-Za-z_][A-Za-z0-9_-]*$/.test(v)) bad(p,'expected a stable ID');
  return v;
};
const collect = (o,names,p) => {
  if (!o || typeof o!=='object' || Array.isArray(o)) bad(p,'required an object');
  return Object.fromEntries(names.map(n=>[n,nonempty(o[n],p+'/'+n)]));
};
const role = (id,kind,data) => ({id,role:kind,...data});
const section=(id,label,text)=>role(id,'section',{label,text});
const go=(id,label,goto,style='primary')=>role(id,'action',{label,goto,style});

export function catalogIntentToSpec(plan) {
  const title=nonempty(plan?.title,'/title');
  const canvas=plan.canvas;
  if (!Array.isArray(canvas) || canvas.length!==2 || !canvas.every(Number.isInteger)) bad('/canvas','expected [width,height]');
  const nav=plan.navigation;
  const screens=plan.screens;
  const catalog=collect(screens?.catalog,['id','title','body'],'/screens/catalog');
  const req=collect(screens?.request,['titlePrefix','idPrefix','codeId','feedbackId','submitId','backId','empty','wrong'],'/screens/request');
  const done=collect(screens?.receipt,['titlePrefix','idPrefix','status','resetId','resetText'],'/screens/receipt');
  const captions=collect(plan.copy,['codeLabel','feedbackName','submitText','returnText','visitHeading','careHeading'],'/copy');
  const catalogLabels = plan.copy.catalogLabels === undefined ? null : collect(plan.copy.catalogLabels,
    ['group','item','location','time','action','verb','compactAction'],'/copy/catalogLabels');
  const inputHint = plan.copy.inputHint === undefined ? '字母区分大小写，请按原样输入。'
    : nonempty(plan.copy.inputHint, '/copy/inputHint');
  const labels = screens?.request?.labels;
  if(!Array.isArray(labels) || labels.length!==3) bad('/screens/request/labels','give distinct names for empty, correct and invalid');
  labels.forEach((x,i)=>nonempty(x,`/screens/request/labels/${i}`));
  if (labels.length !== new Set(labels).size) bad('/screens/request/labels','names must be distinct');
  if (!nav || nav.initial!==catalog.id || nav.back!==catalog.id || nav.noHiddenDispatcher!==true ||
      JSON.stringify(nav.order)!=='["empty","correct","otherwise"]' || nav.codeMatch!=='exact case-sensitive equality') {
    bad('/navigation','requires catalog entry/return, a strict code check, and three declared native branches');
  }
  const interpolate=(pattern,id,p)=>{
    if (typeof pattern!=='string' || !pattern.includes('{id}') || pattern.replace('{id}','').includes('{id}')) bad(p,'use one {id}');
    return key(pattern.replace('{id}',id),p);
  };
  if (!Array.isArray(plan.devices) || plan.devices.length<1 || plan.devices.length>24)
    bad('/devices','expected 1–24 catalogue rows');
  key(catalog.id,'/screens/catalog/id');
  for (const id of ['codeId','feedbackId','submitId','backId']) key(req[id],`/screens/request/${id}`);
  key(done.resetId,'/screens/receipt/resetId');
  if (!plan.copy || typeof plan.copy.initialFeedback !== 'string') bad('/copy/initialFeedback','expected text (can be empty)');
  const ids = new Set([catalog.id]);
  const rowIds = new Set();
  const rows=plan.devices.map((row,index)=>{
    const p=`/devices/${index}`;
    const r=collect(row,['id','name','place','time','care','code'],p);
    key(r.id,p+'/id');
    if (rowIds.has(r.id)) bad(p+'/id','duplicate device ID');
    rowIds.add(r.id);
    if (!/^[A-Za-z][A-Za-z0-9-]{2,30}$/.test(r.code)) bad(p+'/code','use a non-numeric 3–31 character identifier');
    const item={...r, open:interpolate(nav.catalogOpener,r.id,'/navigation/catalogOpener'),
      request:interpolate(nav.request,r.id,'/navigation/request'),
      receipt:interpolate(nav.receipt,r.id,'/navigation/receipt')};
    if(item.request!==req.idPrefix+r.id || item.receipt!==done.idPrefix+r.id)
      bad(p,'screen IDs do not match declared routes');
    for(const id of [item.request,item.receipt]) {
      if(ids.has(id)) bad(p+'/id','page ID collision');
      ids.add(id);
    }
    return item;
  });
  const theme=plan.visual?.theme ?? 'paper';
  if (!['paper','night','clear'].includes(theme)) bad('/visual/theme','select a supported design system');
  const resultLayout=plan.visual?.receiptStyle ?? 'receipt';
  if (!['receipt','handoff'].includes(resultLayout)) bad('/visual/receiptStyle','use receipt for confirmation, handoff for a physical pickup or next-owner document');
  const page=(id,name,head,blocks,layout)=>({id,name,canvas,
    composition:{look:theme,brand:title,title:head,blocks,...(layout ? {layout}: {})}});
  // Role-based layouts are centrally styled and emitted as real native widgets.
  const index=[role('intro','lead',{text:catalog.body}),
    role('inventory','collection',{items:rows.map(r=>({id:r.open,label:r.name,subtitle:r.place,detail:r.time,link:r.request})),
      ...(catalogLabels ? {labels:catalogLabels} : {})})];
  const output=[page(catalog.id,catalog.title,catalog.title,index,'catalog')];
  for (const r of rows) {
    const essential = role('visit','summary',{label:captions.visitHeading,items:[
      {id:'place',label:catalogLabels?.location ?? '领取点',text:r.place},
      {id:'time',label:catalogLabels?.time ?? '可领取时段',text:r.time}
    ]});
    output.push(page(r.request,req.titlePrefix+r.name,req.titlePrefix+r.name,[
      essential,
      section('care',captions.careHeading,r.care),
      role(req.codeId,'input',{label:captions.codeLabel,hint:inputHint}),
      role(req.feedbackId,'feedback',{text:plan.copy.initialFeedback,name:captions.feedbackName}),
      role(req.submitId,'action',{label:captions.submitText,cases:[
        {label:labels[0],when:`=@${req.codeId} == ""`,feedback:{id:req.feedbackId,text:req.empty}},
        {label:labels[1],when:`=@${req.codeId} == ${JSON.stringify(r.code)}`,goto:r.receipt},
        {label:labels[2],else:true,feedback:{id:req.feedbackId,text:req.wrong}},
      ]}),
      go(req.backId,captions.returnText,catalog.id,'secondary'),
    ],'task'));
    output.push(page(r.receipt,done.titlePrefix+r.name,done.titlePrefix+r.name,[
      role('status','status',{text:done.status}),
      {...essential,size:'prominent'},
      section('care',captions.careHeading,r.care),
      go(done.resetId,done.resetText,catalog.id,'secondary'),
    ],resultLayout));
  }
  return {language:'rp/1',target:9,name:title,pages:output};
}
