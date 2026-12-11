import { act, btn, check, click, doc, event, expect, fallback, fill, geo, hide, input, label, option, page, rect, select, set, show, text, type, updateText, when } from './authoring.mjs';

const dark = '#183E3A', mint = '#EBF4F0', muted = '#51676A', line = '#E1E9E7', paper = '#F3F6F5', red = '#9C2D38';
const plain = { fill: '#F4F7F6', stroke: '#F4F7F6', color: dark };
const danger = { fill: '#A23740', stroke: '#A23740', color: '#FFFFFF' };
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

export function inventory({draft = false} = {}) {
  const row = rect('row',0,0,1088,62,'#FFFFFF',{children:[
    ctl('picked',22,17,29,rowPick), heading('product','=item.title',67,4,315,36,14,{wrap:true}),
    label('sku','=concat("SKU · ", item.id)',67,41,210,18,{fontSize:11,color:muted}),
    label('category','=item.category',410,14,180,34,{color:muted}),
    heading('quantity','=text(item.qty)',640,14,62,34,15),
    label('out','',702,19,56,24,{color:red,align:'center',fontSize:12,fontWeight:700}),
    btn('edit','编辑',830,13,77,36,[set('activeId','=item.id'),...openForm('edit','=item.title','=item.category','=text(item.qty)')],plain),
    btn('remove','删除',920,13,77,36,[set('activeId','=item.id'),updateText('confirmTitle','删除这件商品？'),updateText('confirmDetail','=concat("将从目录移除：", item.title)'),...modal('single')],{...plain,color:red}),
    rect('rowRule',0,61,1088,1,line),
  ]});
  delete row.x; delete row.y;
  const rep = {type:'repeater',id:'products',...geo(40,322,1088,372),rowHeight:62,dataset:'stock',key:'id',template:row,
    on:{ itemload:[check('picked', '=item.picked'),{cases:[when('=item.qty == 0',[updateText('out','缺货')]),fallback(updateText('out',''))]}] }};
  const p = page('inventory','商品管理',1168,800,[
    rect('top',0,0,1168,64,dark), label('brand','方仓  /  库存工作台',40,0,390,64,{color:'#FFFFFF',fontSize:20,fontWeight:700}),
    label('account','库存运营  ·  商品目录',899,0,229,64,{color:'#CFE2DA',align:'right'}),
    label('crumb','商品目录  /  日常运营',40,84,320,26,{fontSize:12,color:muted}),
    heading('title','商品管理',40,113,400,46,34),
    label('desc','录入和维护商品基础信息，按名称定位商品并核对库存。',40,164,650,26,{color:muted}),
    label('inventoryCount','=concat("目录商品  ", var.totalCount, " 件")',948,124,180,36,{align:'center',fill:mint,radius:18,color:dark,fontWeight:700}),
    rect('tableSurface',40,216,1088,481,'#FFFFFF',{radius:14}),
    input('search','请输入商品名称',56,233,273,42),
    btn('query','查询',339,233,76,42,[set('keyword','=trim(@search)'),...resetPicks,repo('filter',{where:visible,name:'name'}),banner('搜索条件已应用。')],plain),
    btn('create','＋  新建',872,233,105,42,openForm('new','','电子产品',''),{fill:dark,stroke:dark}),
    btn('bulk','批量删除',988,233,124,42,[updateText('confirmTitle','=concat("删除 ", var.selectedCount, " 件商品？")'),updateText('confirmDetail','仅移除本次勾选的商品。删除后无法恢复。'),...modal('bulk')],{...plain,color:red,disabled:true,styles:{disabled:{fill:'#EDF1EF',color:'#899694',stroke:'#E2E9E6'}}}),
    rect('header',40,281,1088,41,mint),
    ctl('all',62,288,28,headerPick), label('nameHeader','商品名称',107,282,270,40,{color:dark,fontWeight:700}),
    label('categoryHeader','分类',450,282,180,40,{color:dark,fontWeight:700}),
    label('qtyHeader','库存数量',680,282,140,40,{color:dark,fontWeight:700}),
    label('actionHeader','操作',870,282,130,40,{color:dark,fontWeight:700}),
    rep,
    {...heading('emptyTitle','没有符合条件的商品',390,402,388,42,20,{align:'center'}),when:'=var.visibleCount == 0'},
    {...label('emptyHint','试试更短的关键词，或清空搜索框后重新查询。',320,449,528,28,{align:'center',color:muted}),when:'=var.visibleCount == 0'},
    label('counts','=concat("显示 ", var.visibleCount, " 件  ·  已选 ", var.selectedCount, " 件")',40,712,360,32,{color:muted}),
    label('activity','',600,712,528,32,{color:dark,align:'right'}),
    { ...label('selectionSync','',0,0,1,1), hidden:true, on:{click:event(syncSelection)} },
    { ...btn('shade','',0,0,1168,800,modal(''),{fill:'#101F22',stroke:'#101F22',opacity:0.56,radius:0,z:20}),hidden:true },
    form(rect('sheet',364,158,440,472,'#FFFFFF',{ radius:18, z:21 })),
    form(heading('dialogTitle','新增商品',392,182,284,42,25,{z:22})),
    form(btn('close','×',739,183,37,37,modal(''),{...plain,z:22})),
    form(label('formSub','请填写基础信息，提交后立即更新目录。',392,230,380,28,{color:muted,z:22})),
    form(label('nameLabel','商品名称',392,273,385,24,{fontWeight:600,z:22})),
    form(input('productName','如：无线静音鼠标',392,302,384,40,{maxLength:48,z:22,styles:{focused:{stroke:dark}}})),
    form(label('catLabel','商品分类',392,355,184,24,{fontWeight:600,z:22})),
    form(select('productCategory',categories,392,384,384,40,{z:22,disabled:true,
      fill:'#F4F7F6',stroke:'#BDCDCA',radius:8,fontSize:14,color:dark,fontFamily:'PingFang SC',
      styles:{focused:{stroke:dark,strokeWidth:2},disabled:{fill:'#EDF1EF',color:'#899694'}}})),
    form(label('qtyLabel','库存数量',392,437,184,24,{fontWeight:600,z:22})),
    form(input('stockQty','请输入库存件数',392,466,384,40,{maxLength:8,z:22,styles:{focused:{stroke:dark}}})),
    form(label('formError','',392,510,384,25,{color:red,z:22,fontSize:13})),
    form(btn('cancel','取消',584,556,88,42,modal(''),{...plain,z:22})),
    form(btn('save','确定',682,556,94,42,save,{...({fill:dark,stroke:dark}),z:22})),
    form(rect('confirmCard',364,42,440,208,'#FFFFFF',{ radius:18,z:21 }),'bulk'),
    form(heading('confirmTitle',draft ? '确认删除' : '=concat("删除 ", var.selectedCount, " 件商品？")',392,61,384,42,24,{z:22}),'bulk'),
    form(label('confirmDetail',draft ? '此操作不可恢复。' : '仅移除本次勾选的商品。删除后无法恢复。',392,112,384,32,{color:muted,z:22}),'bulk'),
    form(btn('cancelBulk','保留商品',553,180,104,42,modal(''),{...plain,z:22}),'bulk'),
    form(btn('confirmBulk','确认删除',669,180,107,42,[
      when('=var.dialog == "single"',[repo('delete',{where:byRow}),...modal(''),banner('已删除一条商品记录。'),sync]),
      fallback(repo('delete',{where:selected}),check('all',false),setBatch(false),...modal(''),banner('已移除所选商品。')),
    ],{...danger,z:22}),'bulk'),
  ],paper);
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
