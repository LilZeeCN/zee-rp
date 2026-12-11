import { act, btn, check, click, doc, event, expect, fallback, fill, geo, input, label, option, page, rect, select, set, text, type, updateText, when, icon, ink, font, size, radius } from './authoring.mjs';

const plain = {tone:'plain'};
const danger = {tone:'danger'};
const ctl = (name, x, y, w, actions) => ({ type:'checkbox', id:name, text:'', ...geo(x,y,w,28), on:{click:event(actions)} });
const categories = ['电子产品','家居用品','食品','文具'];
const products = [
  ['1001','无线静音鼠标','电子产品',36], ['1002','便携蓝牙音箱','电子产品',0],
  ['1003','棉麻桌面收纳筐','家居用品',18], ['1004','燕麦坚果能量棒','食品',72],
  ['1005','再生纸方格线圈笔记本（日程规划与会议记录双面内页套装）','文具',24],
];
const repo = (action, more) => act('data-' + action, 'products', more);
const byRow = '=item.id == var.activeId';
const selected = '=item.picked';
const visible = '=contains(lower(item.title), lower(var.keyword))';
const changePick = (where, picked) => repo('update', { where, set:{picked} });
const banner = value => updateText('activity', value);
const formIds = ['sheet','dialogTitle','close','formSub','nameLabel','productName','catLabel','productCategory','qtyLabel','stockQty','formError','cancel','save'];
const confirmIds = ['confirmCard','confirmTitle','confirmDetail','cancelBulk','confirmBulk'];
const changeVisibility = (type,target) => act(type,target,{animation:'none',duration:0});
const modal = value => [
  set('dialog',value),
  act(['new','edit'].includes(value) ? 'enable' : 'disable','productCategory'),
  ...['shade',...formIds,...confirmIds].map(id=>changeVisibility(
    (id==='shade' ? value!=='' : ['bulk','single'].includes(value) ? confirmIds.includes(id) : value!=='' && formIds.includes(id)) ? 'show' : 'hide',id
  )),
];
const setBatch = enabled => act(enabled ? 'enable' : 'disable', 'bulk');
const resetPicks = [changePick(selected, false), check('all', false), setBatch(false)];
const rowPick = [
  when('=item.picked', [set('activeId','=item.id'), check('all',false), changePick(byRow,false)]),
  fallback(set('activeId','=item.id'), changePick(byRow,true)),
];
const syncSelection = [
  when('=var.selectedCount > 0', [setBatch(true), check('all','=var.selectedCount == var.visibleCount')]),
  fallback(setBatch(false), check('all',false)),
];
// Run this after each authored data mutation. Programmatic checks do not invoke OnClick.
const sync = act('raise-event','selectionSync',{ event:'click' });
rowPick[0].actions.push(sync);
rowPick[1].actions.push(sync);
const headerPick = [
  when('=var.visibleCount > 0 && var.selectedCount == var.visibleCount', [...resetPicks]),
  when('=var.visibleCount > 0', [changePick(visible, true), check('all',true), setBatch(true)]),
  fallback(check('all',false), setBatch(false)),
];
const product = setFields => ({
  id:'=text(var.nextId)', title:'=trim(@productName)', category:'=@productCategory',
  qty:'=number(@stockQty)', picked:false, ...setFields,
});
const {title, category, qty} = product();
const data = {title, category, qty};
const validQty = '=length(trim(@stockQty)) > 0 && number(@stockQty) >= 0 && number(@stockQty) <= 999999 && text(floor(number(@stockQty))) == trim(@stockQty)';
const validName = '=length(trim(@productName)) > 0';
const save = [
  when('=!(' + validName.slice(1) + ')',[updateText('formError','请输入商品名称。')]),
  when('=!(' + validQty.slice(1) + ')',[updateText('formError','库存须为 0–999999 的整数。')]),
  when('=var.dialog == "new"', [repo('add',{ rows:[product()] }), set('nextId','=var.nextId + 1'), ...modal(''), banner('已添加一条商品记录。'), sync]),
  fallback(repo('update',{ where:byRow,set:data }), ...modal(''), banner('商品信息已更新。'),sync),
];
const openForm = (mode, name, category, qty) => [
  updateText('dialogTitle',mode === 'new' ? '新增商品' : '编辑商品'), updateText('productName',name),
  option('productCategory',category), updateText('stockQty',qty), updateText('formError',''),
  ...modal(mode), act('focus','productName'),
];
const form = node => ({...node, hidden:true});
const heading = (id, title, x, y, w, h, fontSize, props = {}) => label(id,title,x,y,w,h,{fontSize,fontWeight:700,...props});

export function inventory() {
  const row = rect('row',0,0,1088,size('row'),ink('surface'),{children:[
    ctl('picked',20,29,24,rowPick),
    heading('product','=item.title',68,5,350,39,font('body'),{wrap:true,lineHeight:19,verticalAlignment:'bottom'}),
    label('sku','=concat("SKU · ", item.id)',68,46,350,18,{fontSize:font('caption'),color:ink('muted'),verticalAlignment:'top'}),
    label('category','=item.category',448,0,171,size('row'),{color:ink('muted')}),
    heading('quantity','=text(item.qty)',632,0,68,size('row'),16,{align:'right',styles:{selected:{color:ink('danger')}}}),
    label('outPill','',705,23,67,24,{fill:ink('surface'),radius:12,styles:{selected:{fill:ink('dangerTint')}}}),
    label('outDot','',713,32,6,6,{fill:ink('surface'),radius:3,styles:{selected:{fill:ink('danger')}}}),
    label('out','',724,23,47,24,{color:ink('danger'),fontSize:12,fontWeight:600}),
    btn('edit','编辑',850,15,64,40,[set('activeId','=item.id'),...openForm('edit','=item.title','=item.category','=text(item.qty)')],plain),
    btn('remove','删除',927,15,64,40,[set('activeId','=item.id'),updateText('confirmTitle','删除这件商品？'),
      updateText('confirmDetail','=concat("将从目录移除：", item.title)'),...modal('single')],danger),
    rect('rowRule',0,69,1088,1,ink('line')),
  ]});
  delete row.x;
  delete row.y;
  const rep = {type:'repeater',id:'products',...geo(0,103,1088,420),rowHeight:size('row'),dataset:'stock',key:'id',template:row,
    on:{itemload:[check('picked','=item.picked'),
      ...['quantity','outPill','outDot'].map(target=>act('set-selected',target,{selected:'=item.qty == 0'})),
      {cases:[
      when('=item.qty == 0',[updateText('out','缺货')]),
      fallback(updateText('out','')),
    ]}]}};
  const masthead = [
    rect('mastheadSurface',0,0,1168,64,ink('surface')),rect('mastheadRule',0,63,1168,1,ink('line')),
    rect('brandMark',40,15,34,34,ink('tint'),{radius:8}),icon('inventoryLogo','box',47,22,20,{color:ink('accent')}),
    heading('brand','方仓',85,0,59,64,20),rect('logoRule',163,23,1,18,ink('line')),
    label('crumb','库存　/　商品目录',182,0,270,64,{color:ink('muted')}),
    icon('accountIcon','user',1002,22,20,{color:ink('muted')}),
    label('account','库存运营',1030,0,98,64,{color:ink('muted')}),
  ];
  const overview = [
    heading('title','商品管理',0,0,470,47,font('title')),
    label('desc','录入、查询并维护商品库存。',0,47,600,28,{color:ink('muted')}),
    label('inventoryCount','=concat("目录商品  ", var.totalCount, " 件")',897,13,190,30,{align:'right',color:ink('muted')}),
  ];
  const catalog = [
    rect('tableSurface',0,0,1088,523,ink('surface'),{stroke:ink('line'),radius:radius('card')}),
    input('search','请输入商品名称',16,13,294,size('control'),{textPaddingX:38}),
    icon('inventorySearchIcon','search',25,21,22,{color:ink('muted')}),
    btn('query','查询',320,13,72,size('control'),[set('keyword','=trim(@search)'),...resetPicks,
      repo('filter',{where:visible,name:'name'}),banner('搜索条件已应用。')],{tone:'secondary'}),
    btn('create','新建商品',820,13,112,size('control'),openForm('new','','电子产品',''),{icon:'plus'}),
    btn('bulk','批量删除',944,13,127,size('control'),[updateText('confirmTitle','=concat("删除 ", var.selectedCount, " 件商品？")'),
      updateText('confirmDetail','仅移除本次勾选的商品。删除后无法恢复。'),...modal('bulk')],
      {tone:'secondary',color:ink('danger'),disabled:true,styles:{disabled:{fill:ink('subtle'),color:ink('faint'),stroke:ink('line')}}}),
    rect('header',0,62,1088,41,ink('subtle')),rect('headerRule',0,102,1088,1,ink('line')),
    ctl('all',20,77,24,headerPick),
    ...[['nameHeader','商品名称',68,350],['categoryHeader','分类',448,171],['qtyHeader','库存数量',662,130],
        ['actionHeader','操作',850,180]].map(([id,copy,x,w])=>label(id,copy,x,62,w,41,{color:ink('muted'),fontWeight:600})),
    rep,
    {...heading('emptyTitle','没有符合条件的商品',350,200,388,42,20,{align:'center'}),when:'=var.visibleCount == 0'},
    {...label('emptyHint','试试更短的关键词，或清空搜索框后重新查询。',280,247,528,28,{align:'center',color:ink('muted')}),when:'=var.visibleCount == 0'},
  ];
  const footer = [
    label('counts','=concat("显示 ", var.visibleCount, " 件  ·  已选 ", var.selectedCount, " 件")',0,0,500,34,{color:ink('muted')}),
    label('activity','',560,0,528,34,{color:ink('muted'),align:'right'}),
  ];
  const dialogs = [
    {...label('selectionSync','',0,0,1,1),hidden:true,on:{click:event(syncSelection)}},
    {...btn('shade','',0,0,1168,800,modal(''),{fill:ink('shade'),opacity:0.44,radius:0,z:20}),hidden:true},
    form(rect('sheet',359,148,450,450,ink('surface'),{radius:radius('dialog'),z:21})),
    form(heading('dialogTitle','新增商品',387,168,284,42,24,{z:22})),
    form(btn('close','关闭',730,173,50,32,modal(''),{tone:'muted',fontSize:12,z:22})),
    form(label('formSub','请填写基础信息，提交后立即更新目录。',387,218,391,26,{color:ink('muted'),z:22})),
    form(label('nameLabel','商品名称',387,258,390,24,{fontWeight:600,z:22})),
    form(input('productName','如：无线静音鼠标',387,286,394,40,{maxLength:48,z:22,styles:{focused:{stroke:ink('accent')}}})),
    form(label('catLabel','商品分类',387,338,184,24,{fontWeight:600,z:22})),
    form(select('productCategory',categories,387,366,394,40,{z:22,disabled:true,
      styles:{focused:{stroke:ink('accent'),strokeWidth:2},disabled:{fill:ink('subtle'),color:ink('faint')}}})),
    form(label('qtyLabel','库存数量',387,418,184,24,{fontWeight:600,z:22})),
    form(input('stockQty','请输入库存件数',387,445,394,40,{maxLength:8,z:22,styles:{focused:{stroke:ink('accent')}}})),
    form(label('formError','',387,491,394,25,{color:ink('danger'),z:22,fontSize:13})),
    form(btn('cancel','取消',587,537,88,42,modal(''),{tone:'secondary',z:22})),
    form(btn('save','确定',686,537,95,42,save,{z:22})),
    form(rect('confirmCard',359,43,450,208,ink('surface'),{radius:radius('dialog'),z:21})),
    form(heading('confirmTitle','=concat("删除 ", var.selectedCount, " 件商品？")',387,60,394,42,24,{z:22})),
    form(label('confirmDetail','仅移除本次勾选的商品。删除后无法恢复。',387,111,394,40,{color:ink('muted'),z:22,wrap:true})),
    form(btn('cancelBulk','保留商品',551,184,110,42,modal(''),{tone:'secondary',z:22})),
    form(btn('confirmBulk','确认删除',673,184,108,42,[
      when('=var.dialog == "single"',[repo('delete',{where:byRow}),...modal(''),banner('已删除一条商品记录。'),sync]),
      fallback(repo('delete',{where:selected}),check('all',false),setBatch(false),...modal(''),banner('已移除所选商品。')),
    ],{tone:'destructive',z:22})),
  ];
  const p = page('inventory','方仓 · 商品管理',1168,800,{masthead,overview,catalog,footer,dialogs});
  return doc('方仓 · 商品管理', [p],{
    models:{Product:{id:'text',title:'text',category:'text',qty:'number',picked:'boolean'}},
    datasets:{stock:{model:'Product',rows:products.map(([id,title,category,qty])=>({id,title,category,qty,picked:false}))}},
    variables:{ activeId:type('text',''),keyword:type('text',''),nextId:type('number',1006),dialog:type('text','') },
    computed:{
      totalCount:{op:'count',dataset:'stock',scope:'dataset'},
      visibleCount:{op:'count',repeater:'products',scope:'visible'},
      selectedCount:{op:'count',dataset:'stock',scope:'dataset',where:selected},
    },
  });
}

export const inventoryViewport = {width:1168,height:800,dpr:1};
export const inventoryAudit = {
  page:'inventory',viewport:inventoryViewport,
  steps:[click('picked',0),click('picked',2),click('bulk')],
  checks:[text('confirmTitle','删除 2 件商品？'),expect('cancelBulk',{visible:true})],
};

export const inventoryFlows = {
  crud:[
    text('product','无线静音鼠标',0),text('quantity','0',1),text('out','缺货',1),
    expect('bulk',{enabled:false}),click('create'),fill('productName','白桃乌龙茶'),
    fill('productCategory','食品'),fill('stockQty','-2'),click('save'),text('formError','库存须为 0–999999 的整数。'),
    fill('stockQty','abc'),click('save'),text('formError','库存须为 0–999999 的整数。'),
    fill('stockQty','9'),click('save'),text('product','白桃乌龙茶',5),text('category','食品',5),
    click('edit',5),expect('productName',{value:'白桃乌龙茶'}),expect('productCategory',{value:'食品'}),expect('stockQty',{value:'9'}),
    fill('productName','焙火乌龙茶'),fill('productCategory','家居用品'),fill('stockQty','0'),click('save'),
    text('product','焙火乌龙茶',5),text('category','家居用品',5),text('quantity','0',5),
    click('edit',5),fill('productName','不会保存'),click('cancel'),text('product','焙火乌龙茶',5),
    click('create'),click('close'),expect('productName',{visible:false}),click('remove',5),text('confirmTitle','删除这件商品？'),click('cancelBulk'),text('product','焙火乌龙茶',5),click('remove',5),click('confirmBulk'),text('inventoryCount','目录商品  5 件'),
  ],
  select:[
    expect('all',{checked:false}), click('picked',0),expect('picked',{checked:true},0),expect('bulk',{enabled:true}),
    click('picked',0),expect('bulk',{enabled:false}),click('all'),expect('all',{checked:true}),expect('picked',{checked:true},4),
    click('picked',1),expect('all',{checked:false}),click('all'),expect('picked',{checked:true},1),
    click('all'),expect('picked',{checked:false},1),expect('bulk',{enabled:false}),
    fill('search','无线'),click('query'),text('product','无线静音鼠标',0),text('counts','显示 1 件  ·  已选 0 件'),
    click('all'),expect('all',{checked:true}),click('bulk'),text('confirmTitle','删除 1 件商品？'),click('cancelBulk'),
    click('bulk'),click('confirmBulk'),text('emptyTitle','没有符合条件的商品'),
    fill('search',''),click('query'),text('counts','显示 4 件  ·  已选 0 件'),text('product','便携蓝牙音箱',0),
    click('picked',0),click('picked',2),click('bulk'),text('confirmTitle','删除 2 件商品？'),click('confirmBulk'),
    text('counts','显示 2 件  ·  已选 0 件'),expect('bulk',{enabled:false}),
  ],
};
