const measures={
  'overlap-x':(a,b)=>Math.max(0,Math.min(a.x+a.w,b.x+b.w)-Math.max(a.x,b.x)),
  'overlap-y':(a,b)=>Math.max(0,Math.min(a.y+a.h,b.y+b.h)-Math.max(a.y,b.y)),
  'gap-x':(a,b)=>b.x-(a.x+a.w),
  'gap-y':(a,b)=>b.y-(a.y+a.h),
  'start-delta-x':(a,b)=>b.x-a.x,
  'start-delta-y':(a,b)=>b.y-a.y,
};
export function checkRenderRelations(relations, widgets=[]) {
  const find=id=>widgets.filter(w=>(w.scopedId===id || w.name===id) && w.visible && w.rect);
  return relations.map(r=>{
    const aa=find(r.a),bb=find(r.b),a=aa[0]?.rect,b=bb[0]?.rect;
    if(aa.length!==1||bb.length!==1) return {...r,passed:false,code:'E_RELATION_VISIBLE_REF',matches:[aa.length,bb.length]};
    const value=measures[r.measure](a,b);
    return {...r,observedPx:Number(value.toFixed(3)),passed:value>=(r.min??-Infinity)-0.5&&value<=(r.max??Infinity)+0.5};
  });
}
export function checkRelationDeclarations(relations) {
  if (!Array.isArray(relations) || relations.length>12 || relations.some(r=>
    !r || !Object.hasOwn(measures,r.measure) || typeof r.a!=='string'||typeof r.b!=='string'||!r.a||!r.b||r.a===r.b
    || !(Number.isFinite(r.min)||Number.isFinite(r.max))
    || r.min!==undefined&&!Number.isFinite(r.min) || r.max!==undefined&&!Number.isFinite(r.max)
    || r.min>r.max
  )) throw Object.assign(new Error('relations 需为不同可见控件之间至多 12 条有效 CSS 像素区间断言。'),{code:'E_RELATION_DECLARATION'});
}
