import {act,btn,click,doc,event,expect,fill,icon,ink,label,link,page,pageIs,radius,rect,set,show,hide,text,type,when,fallback} from './authoring.mjs';

const appViewport={width:393,height:892,dpr:1};
const deskViewport={width:1240,height:860,dpr:1};
const H=852;
const panels = (id,x,y,w,h,states,props={}) => ({
  type:'dynamic-panel',id,x,y,w,h,...props,states:Object.entries(states).map(([state,children])=>({
    id:state,root:{type:'box',id:'content',layout:'stack',w,h,children},
  })),
});
const panelState=(id,state)=>act('set-panel-state',id,{state});
const open=(id,state)=>[panelState(id,state),show(id)];
const hideWhen=(node,condition)=>({...node,when:condition});
const title=(id,copy,x,y,w,h,size=28,m={})=>label(id,copy,x,y,w,h,{fontSize:size,fontWeight:700,...m});
const muted=(id,copy,x,y,w,h,props={})=>label(id,copy,x,y,w,h,{color:ink('muted'),...props});
const small=(id,copy,x,y,w,h,props={})=>muted(id,copy,x,y,w,h,{fontSize:11,...props});
const chip=(id,copy,x,y,w,h,props={})=>label(id,copy,x,y,w,h,{fill:ink('tint'),color:ink('accent'),
  radius:20,align:'center',fontSize:11,fontWeight:600,...props});
const cover=(id,x,y,w,h,r=16)=>({type:'image',id,src:'asset-slot',x,y,w,h,radius:r,fit:'stretch'});
const hit=(id,x,y,w,h,actions)=>btn(id,'',x,y,w,h,actions,{fill:ink('surface'),opacity:.01,radius:0});
const nativeDock={horizontal:'center',vertical:'bottom',marginY:0,keepInFront:true};

const events=[
  {id:'concert',title:'校园十佳歌手大赛',when:'周六 19:30',date:'12 月 12 日，周六 19:30',place:'大学生活动大礼堂',
    host:'校学生会文艺部',tag:'校园演出',status:'¥9.90 起',price:'¥9.90',action:'选择票种',
    description:'来自全校的十组歌手登上决赛舞台。带上朋友，提前 15 分钟到场，出示电子票入场。'},
  {id:'field',title:'秋日校园外拍',when:'周六 14:00',date:'12 月 19 日，周六 14:00',place:'图书馆北门',
    host:'校摄影社',tag:'社团活动',status:'候补开放',price:'免费',action:'加入候补',
    description:'摄影社将沿银杏步道记录校园秋景。带上相机或手机，集合时领取当天的拍摄路线。'},
  {id:'repair',title:'校园公益修复站',when:'周四 16:30',date:'12 月 17 日，周四 16:30',place:'学生活动中心',
    host:'青年志愿者协会',tag:'公益实践',status:'免费报名',price:'免费',action:'立即报名',
    description:'把需要小修的自行车带到工作台，志愿者会协助检查刹车、打气和更换配件。'},
];
const fields = ['title','date','place','host','tag','price','action','description'];
const gotoEvent = item => [set('activeEvent',item.id),...fields.map(field=>set('event'+field,item[field])),link('detail')];
const eventVars=Object.fromEntries(fields.map(field=>['event'+field,type('text',events[0][field])]));
const thumbnailNames=['photoThumb','repairThumb'];

function statusBar() {
  return [
    label('statusTime','9:41',23,5,72,26,{fontSize:13,fontWeight:700}),
    icon('signalIcon','signal',305,10,16),icon('wifiIcon','wifi',326,9,17),icon('batteryIcon','battery',347,8,21),
  ];
}

function homeHeader() {
  return [
    ...statusBar(),rect('brandTile',20,44,32,32,ink('accent'),{radius:10}),
    icon('campusLogo','grid',27,51,18,{color:ink('onAccent')}),
    title('brand','校聚',60,39,107,41,26),
    icon('schoolPin','pin',301,50,16,{color:ink('muted')}),
    muted('school','青禾大学',320,39,53,41,{fontSize:12,align:'right'}),
  ];
}

function tabs() {
  const items=[['home','发现','home'],['tickets','票券','ticket'],['messages','消息','message'],['profile','我的','user']];
  return [
    rect('homeDock',0,0,393,74,ink('surface')),
    rect('homeDockRule',0,0,393,1,ink('line')),
    rect('homeIndicator',131,67,131,4,ink('ink'),{radius:2}),
    ...items.flatMap(([id,name,glyph],i)=>{
      const x=9+i*95;
      const active=i===0;
      return [
        ...(active?[rect('tabSelected',x+21,7,50,25,ink('tint'),{radius:14})]:[]),
        icon('tabIcon_'+id,glyph,x+35,9,21,{color:ink(active?'accent':'muted')}),
        label('tabText_'+id,name,x,32,92,20,{fontSize:11,fontWeight:active?700:500,color:ink(active?'accent':'muted'),align:'center'}),
        hit('nav_'+id,x,4,92,54,active?[hide('homeSheet')]:open('homeSheet',id)),
      ];
    }),
  ];
}

function sheet(id,stateRows,closeId) {
  return panels(id,0,553,393,299,Object.fromEntries(Object.entries(stateRows).map(([state,rows])=>[
    state,[
      rect('surface',0,0,393,299,ink('surface'),{stroke:ink('line'),radius:radius('dialog')}),
      rect('handle',174,11,45,4,ink('line'),{radius:2}),
      btn(closeId,'',339,27,38,35,[hide(id)],{tone:'muted',icon:'close',iconSize:17}),
      ...rows,
    ],
  ])),{hidden:true,z:25,fixed:{...nativeDock}});
}

function filterBar() {
  const names=[['推荐','all'],['演出','concert'],['社团','field'],['公益','repair']];
  return [
    {type:'input',id:'keyword',placeholder:'搜索活动、社团或地点',x:0,y:0,w:353,h:46,fill:ink('surface'),
      stroke:ink('line'),radius:22,fontFamily:'$ui.font',fontSize:14,textPaddingX:41,color:ink('ink'),
      on:{change:[set('query','=trim(@keyword)')]}},
    icon('searchIcon','search',13,13,20,{color:ink('muted')}),
    ...names.flatMap(([name,value],i)=>{
      const x=i*89;
      const actions=[set('filter',value)];
      return [
        hideWhen(btn('filter'+i,name,x,58,78,33,actions,{tone:'muted'}),'=var.filter != "'+value+'"'),
        hideWhen(btn('filterActive'+i,name,x,58,78,33,actions,{tone:'subtle'}),'=var.filter == "'+value+'"'),
      ];
    }),
  ];
}

function featureCard() {
  return [
    cover('featurePhoto',0,0,353,215,18),
    rect('featureShade',0,109,353,106,undefined,{radius:18,gradient:{type:'linear',angle:180,stops:[
      {color:'#26182800',offset:0},{color:'#261828D9',offset:1},
    ]}}),
    label('featureTag','校园演出 · 本周精选',16,134,300,24,{color:ink('photoText'),fontSize:11,fontWeight:600}),
    title('featuredName','校园十佳歌手大赛',16,157,300,40,25,{color:ink('photoText')}),
    icon('featureOpen','chevron',317,168,20,{color:ink('photoText')}),
    hit('show',0,0,353,215,gotoEvent(events[0])),
  ].map(node=>hideWhen(node,'=(var.filter == "all" || var.filter == "concert") && contains("校园十佳歌手大赛大学生活动大礼堂校学生会", var.query)'));
}

function activityCard(item,index,y) {
  const id=item.id;
  const visibility='=(var.filter == "all" || var.filter == "'+id+'") && contains("'+item.title+item.place+item.host+'", var.query)';
  const rows=[
    rect(id+'Card',0,y,353,108,ink('surface'),{stroke:ink('line'),radius:radius('card')}),
    cover(thumbnailNames[index],9,y+9,96,90,11),
    title(id+'Name',item.title,117,y+8,224,29,16),
    icon(id+'TimeIcon','clock',117,y+41,13,{color:ink('muted')}),
    small(id+'Time',item.when,136,y+36,204,23),
    icon(id+'Pin','pin',117,y+69,13,{color:ink('muted')}),
    small(id+'Place',item.place,136,y+64,124,22),
    chip(id+'Status',item.status,264,y+65,76,24),
    hit(id+'Open',0,y,353,108,gotoEvent(item)),
  ];
  return rows.map(node=>hideWhen(node,visibility));
}

function mobilePages() {
  const discover=page('home','校聚 · 发现',393,H,{
    masthead:homeHeader(),filter:filterBar(),feature:featureCard(),
    feed:[title('feedTitle','近期活动',0,0,220,34,20),
      ...activityCard(events[1],0,43),...activityCard(events[2],1,162)],
    dock:[panels('homeTabs',0,0,393,74,{home:tabs()},{fixed:nativeDock})],
    overlay:[sheet('homeSheet',{
      tickets:[title('ticketsTitle','我的票券',24,37,287,44),muted('ticketStatus','=var.bookingStatus',24,100,340,44),
        btn('findEvent','返回发现',24,170,345,44,[hide('homeSheet')],{tone:'subtle'})],
      messages:[title('messagesTitle','活动消息',24,37,290,44),muted('messageStatus','近期活动的报名和入场通知会在这里更新。',24,100,344,44)],
      profile:[title('profileTitle','我的校聚',24,37,280,44),muted('profileCampus','青禾大学 · 学生身份',24,101,345,40),
        btn('adminEntry','运营端预览',24,172,345,44,[link('adminData')],{tone:'subtle'})],
    },'closeHomeSheet')],
  },{load:[set('filter','all'),set('query','')]});
  const detail=page('detail','校聚 · 活动详情',393,H,{
    masthead:[
      ...statusBar(),
      rect('detailBar',0,38,393,44,ink('background')),
      btn('back','',19,38,44,44,[link('home')],{tone:'muted',icon:'arrow-left',iconSize:22}),
      title('detailHeading','活动详情',68,38,257,44,17,{align:'center'}),
    ],
    hero:[
      hideWhen(cover('eventPhoto',0,0,353,182),'=var.activeEvent == "concert"'),
      hideWhen(cover('fieldPhoto',0,0,353,182),'=var.activeEvent == "field"'),
      hideWhen(cover('workshopPhoto',0,0,353,182),'=var.activeEvent == "repair"'),
    ],
    body:[
      chip('detailTag','=var.eventtag',0,0,88,24),
      title('eventTitle','=var.eventtitle',0,30,353,51,27),
      rect('factsSurface',0,96,353,154,ink('surface'),{stroke:ink('line'),radius:radius('card')}),
      ...[
        ['eventTime','clock','开始时间','=var.eventdate'],
        ['eventPlace','pin','活动地点','=var.eventplace'],
        ['eventHost','users','主办单位','=var.eventhost'],
      ].flatMap(([id,glyph,k,v],i)=>{
        const y=103+i*48;
        return [icon(id+'Icon',glyph,15,y+13,19,{color:ink('accent')}),
          small(id+'Label',k,46,y,81,44),label(id,v,128,y,213,44,{fontSize:13,fontWeight:600}),
          ...(i<2?[rect(id+'Rule',44,y+44,294,1,ink('line'))]:[])];
      }),
      title('about','关于活动',0,274,280,37,19),
      label('description','=var.eventdescription',0,320,353,70,{wrap:true,lineHeight:23,verticalAlignment:'top',color:ink('muted')}),
    ],
    dock:[panels('detailDock',0,0,393,74,{main:[
      rect('dockSurface',0,0,393,74,ink('surface')),
      rect('dockRule',0,0,393,1,ink('line')),
      ...[
        ['favorite','heart','收藏',[when('=var.favorite',[set('favorite',false)]),fallback(set('favorite',true))]],
        ['share','share','分享',open('detailSheet','share')],
      ].flatMap(([id,glyph,name,actions],i)=>[
        ...(i===0?[
          hideWhen(rect('favoriteSelectedSurface',23,4,34,29,ink('tint'),{radius:14}),'=var.favorite'),
          hideWhen(icon('favoriteSelectedIcon','heart',28,9,21,{color:ink('accent')}),'=var.favorite'),
          hideWhen(icon('favoriteIcon','heart',28,9,21,{color:ink('muted')}),'=!var.favorite'),
        ]:[icon(id+'Icon',glyph,28+i*55,9,21,{color:ink('muted')})]),
        label(id+'Label',name,13+i*55,33,51,20,{align:'center',fontSize:11,color:ink('ink')}),
        hit(id,13+i*55,3,51,51,actions),
      ]),
      btn('reserve','=var.eventaction',135,10,240,44,open('detailSheet','book')),
      rect('detailIndicator',131,67,131,4,ink('ink'),{radius:2}),
    ]},{fixed:nativeDock})],
    overlay:[sheet('detailSheet',{
      share:[title('shareTitle','分享活动',24,37,281,44),label('shareEvent','=var.eventtitle',24,91,344,43),
        btn('copyLink','保存分享信息',24,158,345,44,[panelState('detailSheet','shared')])],
      shared:[title('sharedTitle','已保存分享信息',24,37,290,44),muted('sharedCopy','=var.eventtitle',24,101,345,48)],
      book:[title('bookTitle','确认参加',24,37,285,44),label('bookEvent','=var.eventtitle',24,95,345,38),
        label('bookPrice','=var.eventprice',24,132,120,30,{color:ink('accent'),fontWeight:700}),
        btn('confirmBook','确认预约',24,179,345,44,[set('bookingStatus','=concat("已预约 · ", var.eventtitle)'),panelState('detailSheet','booked')])],
      booked:[title('bookedTitle','预约已确认',24,37,295,44),label('bookedEvent','=var.bookingStatus',24,104,345,45),
        btn('finishBook','返回活动',24,174,345,44,[hide('detailSheet')],{tone:'subtle'})],
    },'closeDetailSheet')],
  });
  return [discover,detail];
}

export const chartSeries={week:[16,23,29,38],month:[109,75,89,135]};
const chartWidth=880;
const maximum=150;
const metrics={
  week:['42','68%','1,846','+6 场','+4 个百分点','+216 人'],
  month:['169','63%','5,278','+21 场','+5 个百分点','+682 人'],
};
const switchPeriod=(id)=>[set('period',id),panelState('chart',id),
  ...metrics[id].map((value,i)=>set('metric'+i,value))];

function dashboard() {
  const nav=[['users','用户与组织','users','本期待复核身份 12 项'],
    ['events','活动审核','shield','有 7 场活动待审核'],['orders','订单与退款','ticket','有 3 条售后待处理'],
    ['data','数据看板','chart',''],['points','青春值','star','本期已有 32 笔积分兑换']];
  return page('adminData','校聚 · 活动数据看板',1240,820,{
    sidebar:[
      rect('sideSurface',0,0,220,820,ink('surface')),rect('sideRule',219,0,1,820,ink('line')),
      rect('sideBrandMark',21,19,36,36,ink('tint'),{radius:10}),icon('sideLogo','grid',29,27,20,{color:ink('accent')}),
      title('sideBrand','校聚运营台',66,14,142,46,18),
      small('navLabel','运营管理',21,106,150,28),
      ...nav.flatMap(([id,name,glyph,hint],i)=>{
        const y=148+i*54;
        const current=id==='data';
        return [
          ...(current?[rect('navActive',13,y,193,44,ink('tint'),{radius:9}),
            rect('navCurrentBar',13,y+12,3,20,ink('accent'),{radius:2})]:[]),
          icon(id+'NavIcon',glyph,26,y+12,20,{color:ink(current?'accent':'muted')}),
          label(id+'NavLabel',name,58,y,134,44,{color:ink(current?'accent':'ink'),fontWeight:current?700:400}),
          hit(id+'Nav',14,y,192,44,[set('opsHint',hint)]),
        ];
      }),
      icon('studentNavIcon','external',27,744,19,{color:ink('muted')}),
      label('studentNavText','学生端预览',57,731,130,45,{color:ink('muted')}),
      hit('studentNav',14,731,192,45,[link('home')]),
    ],
    masthead:[
      rect('adminTop',0,0,1020,64,ink('surface')),rect('adminTopRule',0,63,1020,1,ink('line')),
      muted('breadcrumbs','运营管理　/　数据看板',31,0,614,64),
      icon('adminUserIcon','user',839,22,20,{color:ink('muted')}),
      muted('operator','运营管理员',870,0,127,64,{align:'left'}),
    ],
    intro:[
      title('dashboardTitle','活动数据看板',0,0,580,49,32),
      muted('dashboardLead','比较发布、报名转化与活跃度的周期变化。',0,52,672,25),
      muted('opsHint','=var.opsHint',650,52,299,25,{align:'right',color:ink('accent')}),
    ],
    metrics:[
      ...['活动发布量（场）','报名转化率','活跃学生数（人）'].flatMap((caption,i)=>{
        const x=i*322;
        return [
          rect('metricCard'+i,x,0,306,146,ink('surface'),{stroke:ink('line'),radius:radius('card')}),
          icon('metricIcon'+i,['calendar','filter','users'][i],x+19,22,19,{color:ink('accent')}),
          muted('metricLabel'+i,caption,x+48,15,240,32,{fontSize:14,fontWeight:600}),
          title('metricValue'+i,'=var.metric'+i,x+19,56,225,46,35),
          icon('metricTrend'+i,'trend',x+19,112,15,{color:ink('success')}),
          label('metricDelta'+i,'=var.metric'+(i+3),x+41,106,124,26,{color:ink('success'),fontSize:12,fontWeight:600}),
          small('metricBasis'+i,'较前一周期',x+202,106,86,26,{align:'right'}),
        ];
      }),
    ],
    chartArea:[
      rect('chartSurface',0,0,950,403,ink('surface'),{stroke:ink('line'),radius:radius('card')}),
      title('chartTitle','分类活动热度',24,17,434,41,22),
      muted('chartCaption','按活动场次比较 · 单位：场',24,60,500,27,{fontSize:12}),
      rect('rangeRail',675,23,249,40,ink('subtle'),{radius:11}),
      hideWhen(rect('weekActive',679,27,119,32,ink('surface'),{stroke:ink('line'),radius:8}),'=var.period == "week"'),
      hideWhen(rect('monthActive',801,27,119,32,ink('surface'),{stroke:ink('line'),radius:8}),'=var.period == "month"'),
      btn('week','近 7 天',679,27,119,32,switchPeriod('week'),{tone:'muted',fontSize:12}),
      btn('month','近 30 天',801,27,119,32,switchPeriod('month'),{tone:'muted',fontSize:12}),
      {id:'chart',type:'bar-chart',x:25,y:107,w:chartWidth,h:248,maximum,unit:'场',ticks:5,
        categories:['音乐演出','社团聚会','公益志愿','学术讲座'],series:chartSeries,accent:ink('graph'),ink:ink('muted'),
        axisColor:ink('graphGrid')},
      small('chartFoot','分类场次使用相同的 0–150 场刻度。',24,367,555,24),
    ],
  },{load:[...switchPeriod('week'),set('opsHint','')]});
}

export function campus() {
  return doc('校聚 · 核心样板',[...mobilePages(),dashboard()],{variables:{
    ...eventVars,activeEvent:type('text','concert'),filter:type('text','all'),query:type('text',''),
    favorite:type('boolean',false),bookingStatus:type('text','暂无已预约活动'),period:type('text','week'),
    opsHint:type('text',''),...Object.fromEntries(metrics.week.map((value,i)=>['metric'+i,type('text',value)])),
  }});
}

const shot=(page,viewport,steps)=>({page,viewport,steps});
const visible=(id)=>expect(id,{visible:true});
const glyph=(id, minSize=12)=>expect(id,{vectorRendered:true,minWidth:minSize,minHeight:minSize});
const photo=(id)=>expect(id,{assetLoaded:true,minWidth:88,minHeight:80});
const center=(id,relative)=>expect(id,{verticalCenter:{relative,tolerance:3}});
const chartChecks=state=>chartSeries[state].flatMap((value,i)=>[
  text(state+'Value'+i,value+' 场'),
  expect(state+'Bar'+i,{domWidth:Math.round(value*(chartWidth-252)/maximum),visible:true}),
]);
const homeChecks=[photo('featurePhoto'),photo('photoThumb'),photo('repairThumb'),glyph('searchIcon'),
  ...['home','tickets','messages','profile'].map(id=>glyph('tabIcon_'+id,14)),
  ...['signalIcon','wifiIcon','batteryIcon'].map(id=>glyph(id,10))];
export const campusFlows={
  home:shot('home',appViewport,homeChecks),
  search:shot('home',appViewport,[fill('keyword','外拍'),visible('photoThumb'),expect('repairThumb',{visible:false}),fill('keyword',''),
    click('filter3'),visible('repairThumb'),expect('photoThumb',{visible:false}),click('filter0'),visible('photoThumb'),visible('repairThumb')]),
  detail:shot('home',appViewport,[click('show'),pageIs('detail'),photo('eventPhoto'),
    ...['back','eventTimeIcon','eventPlaceIcon','eventHostIcon','favoriteIcon','shareIcon'].map(id=>glyph(id)),
    center('detailHeading','detailBar'),expect('eventTitle',{textFits:true}),expect('description',{textFits:true}),visible('reserve')]),
  booking:shot('home',appViewport,[click('show'),click('favorite'),{action:'expect',expect:{variable:'favorite',equals:'true'}},
    click('share'),text('shareTitle','分享活动'),click('copyLink'),text('sharedTitle','已保存分享信息'),click('detail/detailSheet/shared/closeDetailSheet'),
    click('reserve'),text('bookTitle','确认参加'),text('bookPrice','¥9.90'),click('confirmBook'),text('bookedTitle','预约已确认'),
    click('finishBook'),click('back'),pageIs('home'),click('nav_tickets'),text('ticketStatus','已预约 · 校园十佳歌手大赛')]),
  related:shot('home',appViewport,[click('fieldOpen'),pageIs('detail'),photo('fieldPhoto'),text('eventTitle','秋日校园外拍'),text('reserve','加入候补'),click('back'),
    click('repairOpen'),pageIs('detail'),photo('workshopPhoto'),text('reserve','立即报名')]),
  week:shot('adminData',deskViewport,[center('breadcrumbs','adminTop'),center('operator','adminTop'),
    ...['usersNavIcon','eventsNavIcon','ordersNavIcon','dataNavIcon','pointsNavIcon'].map(id=>glyph(id,14)),
    visible('weekActive'),text('weekTick0','0'),text('weekTick5','150'),...chartChecks('week'),text('metricDelta0','+6 场')]),
  month:shot('adminData',deskViewport,[...chartChecks('week'),click('month'),visible('monthActive'),text('monthTick5','150'),
    ...chartChecks('month'),text('metricValue0','169'),text('metricDelta0','+21 场'),click('week'),...chartChecks('week'),
    click('month'),visible('monthActive'),...chartChecks('month')]),
};
