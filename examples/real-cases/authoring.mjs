export const type = (name, value) => ({type:name,value});
export const click = (target,rowIndex) => ({action:'click',target,...(rowIndex === undefined ? {} : {rowIndex})});
export const key = key => ({action:'press',key});
export const fill = (target,value) => ({action:'fill',target,value});
export const expect = (target,checks,rowIndex) => ({action:'expect',target,expect:checks,...(rowIndex === undefined ? {} : {rowIndex})});
export const text = (target,value,rowIndex) => expect(target,{text:value},rowIndex);
export const pageIs = page => ({action:'expect',expect:{page}});
export const act = (type,target,fields={}) => ({type,target,...fields});
export const set = (variable,value) => ({type:'set-variable',variable,value});
export const show = target => act('show',target);
export const hide = target => act('hide',target);
export const updateText = (target,text) => act('set-text',target,{text});
export const check = (target,checked) => act('set-check',target,{checked});
export const option = (target,value) => act('set-option',target,{value});
export const link = page => ({type:'link',page});
export const when = (condition,actions) => ({when:condition,actions});
export const fallback = (...actions) => ({else:true,actions});
export const event = actions => actions.some(a=>a.when||a.else) ? {cases:actions} : actions;
export const geo = (x,y,w,h) => ({x,y,w,h});
export const ink = name => '$ui.palette.'+name;
export const font = name => '$ui.typography.'+name;
export const size = name => '$ui.density.'+name;
export const radius = name => '$ui.surface.'+name;
export const label = (id,text,x,y,w,h,props={}) => ({
  type:'label',id,text,...geo(x,y,w,h),fontFamily:'$ui.font',fontSize:font('body'),color:ink('ink'),...props,
});
export const rect = (id,x,y,w,h,fill,props={}) => ({type:'box',id,layout:'stack',...geo(x,y,w,h),fill,children:[],...props});
export const icon = (id,glyph,x,y,edge,props={}) => ({
  type:'icon',id,icon:glyph,vector:true,...geo(x,y,edge,edge),color:ink('ink'),...props,
});
const weights = {
  primary:{fill:ink('accent'),color:ink('onAccent')},
  secondary:{fill:ink('surface'),stroke:ink('line'),color:ink('ink')},
  subtle:{fill:ink('tint'),color:ink('accent')},
  plain:{fill:'transparent',color:ink('accent')},
  muted:{fill:'transparent',color:ink('muted')},
  danger:{fill:'transparent',color:ink('danger')},
  destructive:{fill:ink('danger'),color:ink('onAccent')},
};
export function btn(id,text,x,y,w,h,actions,{tone='primary',...props}={}) {
  return {...label(id,text,x,y,w,h),type:'button',stroke:'transparent',radius:radius('control'),
    ...weights[tone],...(actions ? {on:{click:event(actions)}} : {}),...props};
}
export const input = (id,placeholder,x,y,w,h,props={}) => ({
  type:'input',id,placeholder,...geo(x,y,w,h),fill:ink('surface'),stroke:ink('line'),radius:radius('control'),
  fontSize:font('body'),fontFamily:'$ui.font',color:ink('ink'),textPaddingX:12,...props,
});
export const select = (id,options,x,y,w,h,props={}) => ({
  ...geo(x,y,w,h),id,type:'combobox',options,selectedIndex:0,fill:ink('surface'),stroke:ink('line'),
  radius:radius('control'),fontFamily:'$ui.font',fontSize:font('body'),color:ink('ink'),...props,
});
export const page = (id,name,w,h,designRegions,on) => ({id,name,canvas:{w,h},designRegions,...(on ? {on} : {})});
export const doc = (name,pages,props={}) => ({language:'rp/1',target:9,name,theme:'enterprise-light',domain:'web',pages,...props});
