import { act, btn, click, doc, event, expect, fallback, fill, input, label, link, option, page, pageIs, rect, select, set, text, type, updateText, when } from './authoring.mjs';
import { fileURLToPath } from 'node:url';

const W=393,H=852, PW=1240,PH=820;
const ink='#19252A', muted='#526469', teal='#214942', mist='#E9F0E9', paper='#F6F7F1', white='#FFFFFF', line='#DCE5DE', sun='#EDE6A9', rust='#8F3D37', blue='#304C7D';
const qrPath=fileURLToPath(new URL('./assets/demo-pass.png',import.meta.url));
const plain={fill:'#F4F6F2',stroke:'#F4F6F2',color:teal};
const quiet={fill:mist,stroke:mist,color:teal};
const warn={fill:'#F9ECE8',stroke:'#EDD7D3',color:rust};
const brass={fill:sun,stroke:sun,color:ink};
const heading=(id,copy,x,y,w,h,size=27,m={})=>label(id,copy,x,y,w,h,{color:ink,fontSize:size,fontWeight:700,...m});
const sub=(id,copy,x,y,w,h,m={})=>label(id,copy,x,y,w,h,{color:muted,fontSize:13,...m});
const caps=(id,copy,x,y,w,h,m={})=>label(id,copy,x,y,w,h,{color:teal,fontSize:11,fontWeight:700,letterSpacing:1,...m});
const card=(id,x,y,w,h,fill=white)=>rect(id,x,y,w,h,fill,{radius:16});
const rowLine=(id,x,y,w)=>rect(id,x,y,w,1,line);
const b=(id,copy,x,y,w,h,dest,p)=>btn(id,copy,x,y,w,h,typeof dest==='string'?[link(dest)]:dest,p);
const primary=(id,copy,dest,y=716,p)=>b(id,copy,22,y,349,50,dest,p);
const para=(id,copy,x,y,w,h,m={})=>({ ...sub(id,copy,x,y,w,h,{fontSize:14,...m}),type:'paragraph',lineHeight:24 });
const tag=(id,copy,x,y,w,props={})=>label(id,copy,x,y,w,25,{fill:mist,color:teal,align:'center',radius:12,fontSize:11,fontWeight:700,...props});
const onClick=(node,actions)=>({...node,on:{click:event(actions)}});
const showIf=(node,condition)=>({...node,when:condition});
const load=actions=>({load:event(actions)});
const seq=(pageId,...actions)=>[...actions,link(pageId)];
const navs=[['home','发现'],['tickets','票券'],['inbox','消息'],['profile','我的']];
const short=(id,current)=>id===current?brass:plain;
function mobile(id,title,kicker,body,{tab='',back='home',action,open}={}) {
  return page(id,title,W,H,[
    label('clock','9:41',24,10,50,27,{fontSize:13,fontWeight:700}),
    label('network','5G   100%',289,10,80,27,{fontSize:10,color:muted,align:'right'}),
    ...(id==='home'?[caps('masthead','校园活动 · CAMPUS LIFE',22,51,265,26)]:[
      b('back','‹',22,47,44,44,back,plain),caps('masthead',kicker,73,52,216,34),
    ]),
    ...(action?[b('headAction',action[0],281,47,90,44,action[1],quiet)]:[]),
    ...body,
    ...(tab?[rect('navRail',0,784,W,68,white,{stroke:line}),...navs.map(([dest,name],i)=>
      b('nav_'+dest,name,12+i*93,795,90,44,dest,short(dest,tab)))]:[]),
    rect('indicator',143,842,107,4,ink,{radius:2}),
  ],paper,open?load(open):undefined);
}
function title(head,note) {
  return [heading('title',head,22,104,349,45,30),sub('lead',note,22,156,349,25)];
}
function labelField(id,copy,y,ph,props) {
  return [caps(id+'Label',copy,24,y,345,22),input(id,ph,22,y+25,349,44,props)];
}
function selectField(id,copy,y,choices) {
  return [caps(id+'Label',copy,24,y,345,22),select(id,choices,22,y+25,349,44)];
}
function block(id,head,copy,y,{dest,action='查看',tone=white}={}) {
  return [
    card(id+'Card',22,y,349,78,tone),heading(id+'Title',head,37,y+9,dest?213:310,26,16),
    sub(id+'Copy',copy,37,y+42,dest?213:310,24,{fontSize:12}),
    ...(dest?[b(id,action,275,y+17,81,44,dest,quiet)]:[]),
  ];
}
function segments(id, labels, variable, y, x, width) {
  const stride=Math.floor((width+4)/labels.length);
  return labels.flatMap((name,index)=>{
    const key=id+index;
    const condition='var.'+variable+' == '+JSON.stringify(name);
    const button=b(key,name,x+index*stride,y,stride-4,44,[set(variable,name)],{...plain,fontSize:12});
    return [showIf(button,'=!('+condition+')'),
      showIf({...button,id:key+'Current',fill:mist,stroke:mist,fontWeight:700},'='+condition)];
  });
}

function cover(id,x,y,w,h,kind='show') {
  const photo=kind==='photo';
  return [
    {type:'image', id:id+'Photo', src:'asset-slot', x,y,w,h,fit:'stretch'},
    rect(id+'Shade',x,y,w,h,'#101815',{opacity:0.63}),
    caps(id+'Over',photo?'摄影社 · 本周活动':'校学生会 · 十佳歌手',x+16,y+14,w-32,22,{color:'#F1EAB5',fontSize:12}),
    heading(id+'Words',photo?'秋日外拍':'今晚，开麦',x+16,y+45,w-32,43,29,{color:white}),
    sub(id+'Caption',photo?'摄影社 × 图书馆北门':'十佳歌手决赛 · 大礼堂',x+16,y+h-36,w-32,23,{color:'#F1F4EA',fontSize:12}),
  ];
}
const vars={
  student:type('text','未提交'),org:type('text','未提交'),interests:type('text','尚未设置'),
  ticket:type('text','未购票'),passKind:type('text','早鸟票'),payWay:type('text','微信支付'),
  favorite:type('boolean',false), reviewed:type('boolean',false), rating:type('text','氛围很好'), organizerReview:type('boolean',false),
  points:type('number',120), orgPoints:type('number',0), credit:type('number',100), exchange:type('text','签到、评价与邀请都可获得青春值。'),
  photo:type('text','未创建'), photoTitle:type('text','秋日校园外拍'), slots:type('text','20'),
  activityCategory:type('text','社团'), activityDate:type('text','12 月 19 日 14:00'), activityPlace:type('text','图书馆北门'),
  activityCopy:type('text','沿银杏步道外拍，日落前回到图书馆分享照片。'),
  freeQuota:type('text','20'), earlyQuota:type('text','8'), regularQuota:type('text','12'), earlyPrice:type('text','9.90'), regularPrice:type('text','19.90'), ticketLimit:type('text','1'),
  queue:type('text','未加入'), free:type('text','未报名'), directMessage:type('text','你还没有发送消息'), query:type('text',''), filter:type('text','全部'),
  filterTime:type('text','不限时间'),filterCost:type('text','全部'),filterHot:type('boolean',false),
  adminUser:type('text','正常'), activityNotice:type('text','校园活动公告：请提前 15 分钟到场。'),
  awardRule:type('text','20'), validDays:type('text','90'), exchangeAdmin:type('text','待审核'),
};
const addPoints=(n,variable='points')=>set(variable,'=var.'+variable+' + '+n);
const settleStudent=when('=var.ticket == "待签到"',seq('scanDone',set('ticket','已签到'),set('points','=var.points + number(var.awardRule)'),addPoints(10,'orgPoints')));
const settlePhoto=when('=var.queue == "已递补"',seq('photoDone',set('queue','已签到'),set('points','=var.points + number(var.awardRule)'),addPoints(15,'orgPoints')));
const notEmpty=id=>'=length(trim(@'+id+')) > 0';

function mobilePages(draft) {
  return [
  mobile('home','校聚 · 发现','',[
    heading('title','校聚',22,82,156,57,43),
    sub('greeting','周末有约，校园见。',23,146,270,28),
    input('keyword','搜索活动、社团或地点',22,187,265,44),
    b('search','搜索',298,187,73,44,seq('search',set('query','=trim(@keyword)'),set('filter','全部'))),
    ...[['全部','全部'],['音乐','音乐'],['社团','社团'],['公益','公益']].map(([name,value],i)=>
       b('filter'+i,name,22+i*89,246,81,44,seq('search',set('query',''),set('filter',value)),i===0?quiet:plain)),
    ...cover('feature',22,300,349,148),
    b('show','校园十佳歌手大赛　›',22,467,349,47,'detail'),
    ...block('photo','秋日校园外拍','摄影社 · 图书馆北门 · 满员可候补',542,{dest:'photo',action:'候补'}),
    ...block('free','校园公益修复站','周四 16:30 · 学生活动中心 · 免费',632,{dest:'free',action:'报名'}),
    sub('interest','=concat("推荐偏好：", var.interests)',24,727,343,25),
  ],{tab:'home',action:['发布','organizer']}),
  mobile('search','搜索与筛选','发现 / 搜索',[
    ...title('找场活动','按时间、地点、价格和热度缩小范围。'),
    input('searchInput','活动、地点或组织',22,198,265,44,{value:'=var.query'}),
    b('run','应用',298,198,73,44,[set('query','=trim(@searchInput)')]),
    ...segments('category',['全部','音乐','社团','公益'],'filter',250,22,349),
    ...segments('time',['不限时间','本周','下周'],'filterTime',302,22,174),
    ...segments('cost',['全部','免费','付费'],'filterCost',302,203,168),
    select('place',['不限地点','大礼堂','图书馆北门','学生活动中心','校园体育场','教学楼报告厅','线上活动'],22,356,177,44,
      {fill:white,stroke:'#C8D5CC',fontSize:14,color:ink,styles:{focused:{stroke:teal,strokeWidth:2}}}),
    showIf(b('popular','热门',206,356,81,44,[set('filterHot',true)],plain),'=!var.filterHot'),
    showIf(b('popularCurrent','热门',206,356,81,44,[set('filterHot',false)],quiet),'=var.filterHot'),
    b('reset','重置',297,356,74,44,[updateText('searchInput',''),option('place','不限地点'),set('query',''),set('filter','全部'),
      set('filterTime','不限时间'),set('filterCost','全部'),set('filterHot',false)],plain),
    ...block('matchShow','校园十佳歌手大赛','周六 19:30 · 大礼堂 · ¥ 9.90 起',437,{dest:'detail',action:'详情'})
      .map(n=>showIf(n,'=(var.filter == "全部" || var.filter == "音乐") && contains("校园十佳歌手大赛大礼堂音乐", var.query) && (@place == "不限地点" || @place == "大礼堂") && var.filterCost != "免费" && var.filterTime != "下周"')),
    ...block('matchPhoto','秋日校园外拍','周六 14:00 · 图书馆北门 · 免费',528,{dest:'photo',action:'详情'})
      .map(n=>showIf(n,'=(var.filter == "全部" || var.filter == "社团") && contains("秋日校园外拍图书馆北门摄影社", var.query) && (@place == "不限地点" || @place == "图书馆北门") && var.filterCost != "付费" && var.filterTime != "本周"')),
    ...block('matchFree','校园公益修复站','周四 16:30 · 学生活动中心 · 免费',619,{dest:'free',action:'详情'})
      .map(n=>showIf(n,'=(var.filter == "全部" || var.filter == "公益") && contains("校园公益修复站学生活动中心公益", var.query) && !var.filterHot && (@place == "不限地点" || @place == "学生活动中心") && var.filterCost != "付费" && var.filterTime != "下周"')),
    sub('sortSummary','=concat(var.filter, " · ", var.filterTime, " · ", var.filterCost)',24,713,345,32),
  ]),
  mobile('detail','校园十佳歌手大赛','活动 / 演出',[
    ...cover('event',22,109,349,150),
    heading('title','校园十佳歌手大赛',22,276,349,49,29),
    tag('badge','校园文艺',22,336,76),tag('hot','本周热门',105,336,83),
    sub('timePlace','12 月 12 日 19:30　·　大学生活动大礼堂',22,378,349,28),
    sub('host','主办：校学生会文艺部　·　已认证组织',22,411,349,25),
    rowLine('line',22,451,349),
    heading('about','关于活动',22,461,150,28,17),
    para('description','从 60 位报名选手中选出的十组歌手登台。请提前 15 分钟到场，凭电子票入场。',22,501,349,60),
    sub('progress','已报名 146 / 200　·　往届好评：舞台有感染力',22,574,349,28),
    b('favorite','收藏',22,622,102,39,[when('=var.favorite',[set('favorite',false),set('favoriteCaption','还没有收藏的活动')]),fallback(set('favorite',true),set('favoriteCaption','已收藏：校园十佳歌手大赛'))],plain),
    b('share','分享',134,622,102,39,'share',plain),b('past','往届回顾',246,622,125,39,'album',plain),
    sub('favoriteNow','=var.favoriteCaption',22,673,349,27),
    primary('reserve','选择票种',[when('=var.ticket == "待签到" || var.ticket == "已签到"',[link('pass')]),when('=var.student != "已认证"',[link('signin')]),fallback(link('order'))]),
  ],{action:['咨询','message']}),
  mobile('signin','手机号登录','账号 / 登录',[
    ...title('用手机号登录','验证后可提交学生认证，解锁报名与发布。'),
    ...labelField('phone','手机号',207,'填写 11 位手机号',{maxLength:11}),
    ...labelField('otp','短信验证码',298,'演示验证码 246810',{maxLength:6}),
    b('sendCode','获取验证码',234,387,137,42,[updateText('signinInfo','演示验证码：246810')],quiet),
    sub('signinInfo','演示不会发送真实短信。',22,394,193,25),
    primary('signin','登录并继续',[when('=length(trim(@phone)) == 11 && @otp == "246810"',[link('student')]),fallback(updateText('signinInfo','请核对手机号和验证码。'))],461),
    b('wechat','微信快捷登录',22,543,169,44,'student',plain),b('qq','QQ 快捷登录',202,543,169,44,'student',plain),
  ],{back:'detail'}),
  mobile('student','学生身份认证','账号 / 认证',[
    ...title('验证学生身份','身份审核通过后可报名、购票或发布个人活动。'),
    ...labelField('studentName','姓名',206,'填写与学生证一致的姓名'),
    ...labelField('school','学校与学号',293,'如：青禾大学 / 20240231'),
    b('uploadStudent','添加学生证或学信网截图',22,388,349,48,[updateText('uploadState','已附上演示材料 · student-card.jpg')],plain),
    sub('uploadState','未添加材料',22,454,349,27),
    sub('studentState','=concat("审核状态：", var.student)',22,503,349,24),
    primary('submitStudent','提交学生认证',[when('=length(trim(@studentName)) > 0 && length(trim(@school)) > 0',[set('student','待审核'),updateText('studentState','审核状态：待审核')]),fallback(updateText('uploadState','请填写姓名与学校学号。'))],554),
    b('setInterests','设置兴趣标签',22,622,349,44,'interests',quiet),
  ],{back:'profile',action:['演示后台','admin']}),
  mobile('interests','设置兴趣标签','账号 / 兴趣',[
    ...title('你想参加什么？','所选主题用于活动推荐和报名消息。'),
    ...['音乐','体育','学术','公益','动漫'].map((name,i)=>({type:'checkbox',id:'interest'+i,text:name,x:26,y:211+58*i,w:310,h:42,fontSize:16})),
    sub('interestLabel','=concat("已保存：", var.interests)',22,534,349,33),
    primary('saveInterests','保存我的兴趣',[set('interests',''), ...['音乐','体育','学术','公益','动漫'].map((name,i)=>({cases:[when('=@interest'+i,[set('interests','=concat(var.interests, "'+name+' ")')])]})), {cases:[when('=length(var.interests) == 0',[set('interests','尚未设置')])]},link('home')],605),
  ],{back:'profile'}),
  mobile('order','确认票种','购票 / 选票',[
    ...title('选择一张票','十佳歌手大赛 · 每人限购 1 张。'),
    ...block('early','早鸟票','¥ 9.90　·　限前 30 名，余 8 张',207,{dest:[set('passKind','早鸟票'),set('passPrice','9.90')],action:'选择'}),
    ...block('regular','普通票','¥ 19.90　·　常规票，余 46 张',299,{dest:[set('passKind','普通票'),set('passPrice','19.90')],action:'选择'}),
    sub('picked','=concat("已选择：", var.passKind)',22,425,349,29),
    ...selectField('method','支付方式',481,['微信支付','支付宝']),
    sub('terms','开场前 24 小时可申请退回原支付渠道。',22,598,349,26),
    primary('orderNext','确认订单',seq('payment',set('payWay','=@method'))),
  ],{back:'detail'}),
  mobile('payment','收银台','购票 / 支付',[
    ...title('确认支付','这是课程原型的模拟付款。'),
    card('summary',22,211,349,205),
    caps('merchant','校聚票务  /  活动订单',40,228,307,28),
    heading('amount','=concat("¥ ", var.passPrice)',40,270,307,56,40),
    sub('methodSummary','=concat(var.payWay, " · ", var.passKind, " × 1")',40,345,307,29),
    para('refundCopy','支付完成后，电子票将保存到「票券」。请在现场向组织者出示二维码。',22,453,349,77),
    primary('pay','模拟支付',seq('pass',set('ticket','待签到')),592),
    b('leave','返回修改订单',22,656,349,44,'order',plain),
  ],{back:'order'}),
  mobile('pass','活动电子票','票券 / 入场凭证',[
    ...title('活动电子票','校园十佳歌手大赛 · 12 月 12 日 19:30'),
    card('ticketBody',22,206,349,409),
    caps('eventName','大礼堂  /  SHOW TICKET',39,228,310,25),
    heading('passType','=var.passKind',39,260,309,35,24),
    sub('ticketState','=concat("当前状态：", var.ticket)',39,301,312,28),
    rowLine('perforation',39,345,315),
    {type:'image',id:'qr',src:qrPath,x:120,y:365,w:153,h:153,fit:'stretch'},
    sub('code','票号 XJ-S01-008　·　演示票码',55,533,280,30,{align:'center'}),
    sub('where','请在入口打开这张票，由组织者核销。',39,576,318,27),
    primary('passAction','下一步：入场或评价',[
      when('=var.ticket == "已签到" || var.ticket == "已完成"',[link('review')]), fallback(link('entry')),
    ],draft?790:668),
    b('requestRefund','退票与取消报名',22,728,349,42,'refund',plain),
  ],{back:'tickets'}),
  mobile('entry','现场入场说明','票券 / 入场',[
    ...title('对准入口验票台','实际业务由组织者设备扫码，本原型通过角色切换演示。'),
    ...block('device','组织者核销台','票号 XJ-S01-008 · 现场签到',227,{dest:'scan',action:'切换'}),
    ...block('getPass','返回出示电子票','不需要重新支付或截图。',333,{dest:'pass',action:'出示'}),
  ],{back:'pass'}),
  mobile('tickets','我的票券','票券 / 报名记录',[
    ...title('我的票券','已支付、签到、取消或进入候补的活动。'),
    ...['全部','待开始','进行中','已结束','已取消'].map((name,index)=>b('ticketTab'+index,name,22+70*index,197,67,33,[set('ticketFilter',name)],index===0?quiet:plain)),
    ...block('myShow','校园十佳歌手大赛','=concat("12 月 12 日　·　", var.ticket)',253,{dest:[when('=var.ticket == "未购票"',[link('detail')]),fallback(link('pass'))],action:'查看'})
      .map(n=>showIf(n,'=var.ticketFilter == "全部" || (var.ticketFilter == "待开始" && var.ticket == "待签到") || (var.ticketFilter == "进行中" && var.ticket == "已签到") || (var.ticketFilter == "已结束" && var.ticket == "已完成") || (var.ticketFilter == "已取消" && (var.ticket == "已退款" || var.ticket == "退款中"))')),
    ...block('myPhoto','秋日校园外拍','=concat("摄影社　·　", var.queue)',350,{dest:'photo',action:'查看'}).map(n=>showIf(n,'=var.ticketFilter == "全部" || (var.ticketFilter == "进行中" && var.queue == "已签到") || (var.ticketFilter == "待开始" && var.queue == "已递补")')),
    ...block('myFree','校园公益修复站','=concat("学生活动中心　·　", var.free)',447,{dest:'free',action:'查看'}).map(n=>showIf(n,'=var.ticketFilter == "全部" || (var.ticketFilter == "待开始" && var.free == "已报名") || (var.ticketFilter == "已取消" && var.free == "已取消")')),
    sub('filterState','=concat("列表分类：", var.ticketFilter)',22,550,349,29),
  ],{tab:'tickets'}),
  mobile('refund','退票与取消报名','票券 / 售后',[
    ...title('申请退票','若离开场超过 24 小时，原路退款。'),
    ...selectField('reason','退票原因',225,['行程有变','时间调整','购票有误']),
    sub('refundStatus','=concat("订单状态：", var.ticket)',22,351,349,28),
    primary('refundSubmit','确认申请',[
      when('=var.ticket == "待签到"',seq('tickets',set('ticket','退款中'))),
      fallback(updateText('refundStatus','当前状态不可发起新的退票申请。')),
    ],446,warn),
  ],{back:'tickets'}),
  mobile('free','校园公益修复站','活动 / 公益',[
    ...title('校园公益修复站','志愿者协会 · 周四 16:30'),
    ...block('location','学生活动中心 103','可带小电器或闲置文具参加',222),
    para('aboutFree','维修志愿者现场帮忙排查小电器故障，文具修复区提供胶带、针线及基础工具。',22,333,349,76),
    heading('status','=concat("报名状态：", var.free)',22,468,349,34,18),
    primary('freeAction','免费报名 / 取消',[
      when('=var.free == "已报名"',[set('free','已取消')]),
      when('=var.student != "已认证"',[link('signin')]),fallback(set('free','已报名')),
    ],588),
  ]),
  mobile('photo','秋日校园外拍','活动 / 摄影',[
    ...cover('photography',22,112,349,151,'photo'),
    heading('title','=var.photoTitle',22,277,349,45,29),
    sub('place','=concat(var.activityDate, "　·　", var.activityPlace)',22,329,349,31),
    sub('capacity','=concat("活动名额 ", var.slots, " 人　·　已满")',22,365,349,30),
    para('intro','=var.activityCopy',22,418,349,56),
    sub('queueState','=concat("候补状态：", var.queue)',22,506,349,31),
    para('queueRule','按报名顺序递补，有空位会发通知。信用分低于 80 的用户将进入普通排队。',22,550,349,70),
    primary('joinQueue','加入候补 / 查通知',[
      when('=var.student != "已认证"',[link('signin')]),
      when('=var.queue == "未加入"',[set('queue','排队中')]),fallback(link('inbox')),
    ],681),
  ],{action:['找主办方','message']}),
  mobile('inbox','消息','消息 / 通知',[
    ...title('消息','报名、活动变更、候补和审核集中在这里。'),
    ...block('system','系统公告','=var.activityNotice',203,{dest:'notice',action:'查看'}),
    ...block('status','活动和退款','=concat("十佳歌手：", var.ticket)',292,{dest:'tickets',action:'票券'}),
    ...block('waitList','候补通知','=concat("秋日校园外拍：", var.queue)',381,{dest:'photo',action:'查看'}),
    ...block('cert','身份与活动审核','=concat("学生：", var.student, " / 组织：", var.org)',470,{dest:'organizer',action:'查看'}),
    ...block('dm','站内私信','校学生会文艺部  /  集合位置确认',559,{dest:'message',action:'打开'}),
  ],{tab:'inbox'}),
  mobile('notice','平台系统公告','消息 / 公告',[
    ...title('平台公告','校聚运营组 · 活动提醒'),
    para('body','=var.activityNotice',22,225,349,90),
    b('seeActivities','查看活动列表',22,375,349,47,'home',quiet),
  ],{back:'inbox'}),
  mobile('message','站内私信','消息 / 私信',[
    ...title('校学生会文艺部','活动咨询 · 在线'),
    ...block('received','文艺部 · 09:30','请从大礼堂东侧入口入场。',220),
    card('sentCard',53,335,318,84,mist),
    sub('sent','=var.directMessage',70,355,284,44),
    ...labelField('reply','回复',485,'如：请问可以提前入场吗？',{maxLength:26}),
    primary('send','发送消息',[when(notEmpty('reply'),[set('directMessage','=trim(@reply)'),updateText('reply','')]),fallback(updateText('sent','请输入消息后再发送。'))],605),
  ],{back:'inbox'}),
  mobile('profile','我的校聚','账号 / 个人中心',[
    ...title('我的校聚','林同学 · 软件工程 2024 级'),
    card('credit',22,200,349,100,teal),
    caps('creditTitle','信用分 / ATTENDANCE',39,212,305,24,{color:'#D9E5C4'}),
    heading('creditValue','=text(var.credit)',39,247,117,37,29,{color:white}),
    label('creditHint','低于 80 分转普通队列',154,252,187,31,{color:'#D9E5C4',fontSize:11,align:'right'}),
    ...block('student','学生认证','=var.student',320,{dest:'student',action:'管理'}),
    ...block('fav','我的收藏','=var.favoriteCaption',408,{dest:'detail',action:'查看'}),
    ...block('points','青春值','=concat(var.points, " 分可用")',496,{dest:'points',action:'兑换'}),
    ...block('interests','兴趣标签','=var.interests',584,{dest:'interests',action:'设置'}),
    b('organizer','进入组织者工作台',22,688,349,46,'organizer'),
  ],{tab:'profile',action:['后台','admin']}),
  mobile('share','分享活动','活动 / 分享',[
    ...title('把活动分享出去','校园十佳歌手大赛 · 大礼堂'),
    ...['微信','QQ','朋友圈'].map((name,i)=>b('share'+i,'分享到'+name,22,215+i*65,349,46,[updateText('sharing','已模拟分享到'+name+'。')],plain)),
    sub('sharing','请选择分享渠道。',22,442,349,31),
  ],{back:'detail'}),
  mobile('review','活动评价','活动 / 评价',[
    ...title('说说昨晚的演出','签到用户可以提交活动体验和标签。'),
    ...selectField('star','评分',212,['5 星','4 星','3 星','2 星','1 星']),
    ...selectField('ratingTag','体验标签',324,['氛围很好','动线清晰','签到很快','现场拥挤']),
    sub('reviewStatus','评价可获得 10 青春值',22,445,349,29),
    primary('submitReview','提交评价并看回顾',[
      when('=var.reviewed',[link('album')]),
      when('=var.ticket == "已签到"',seq('album',set('reviewed',true),set('rating','=concat(@star, " · ", @ratingTag)'),set('ticket','已完成'),addPoints(10))),
      fallback(updateText('reviewStatus','签到完成后才可评价。')),
    ],520),b('seeAlbum','先看活动回顾',22,598,349,45,'album',plain),
  ],{back:'pass'}),
  mobile('album','精彩回顾','活动 / 回顾',[
    ...title('精彩回顾相册','校聚为已结束活动汇总现场瞬间。'),
    ...cover('memories',22,206,349,140),
    ...cover('photoMemories',22,363,349,140,'photo'),
    sub('reviewEcho','=concat("参与者评价：", var.rating)',22,535,349,34),
    sub('orgEcho','=concat("组织者评价：", var.organizerTag)',22,575,349,33),
    primary('shareRecap','分享精彩回顾','share',658),
  ],{back:'detail'}),
  mobile('points','青春值','积分 / 青春值',[
    ...title('青春值','每一次到场与反馈，都算数。'),
    card('wallet',22,198,349,116,teal),
    caps('available','当前可用积分',39,213,315,25,{color:'#DBE5C7'}),
    heading('balance','=concat(var.points, " 分")',39,250,312,45,33,{color:white}),
    ...block('coupons','演出优惠券','60 分 · 仅限校内演出',333,{dest:[when('=var.points >= 60',[addPoints(-60),set('exchange','已兑换演出优惠券')]),fallback(set('exchange','青春值不足'))],action:'兑换'}),
    ...block('goods','校园帆布袋','120 分 · 限量周边',423,{dest:[when('=var.points >= 120',[addPoints(-120),set('exchange','已兑换校园帆布袋')]),fallback(set('exchange','青春值不足'))],action:'兑换'}),
    ...block('priority','优先抢票资格','90 分 · 信用分须达到 80',513,{dest:[when('=var.points >= 90 && var.credit >= 80',[addPoints(-90),set('exchange','已兑换优先抢票资格')]),fallback(set('exchange','青春值不足或信用分未达 80'))],action:'兑换'}),
    sub('redeemed','=var.exchange',22,610,349,29),
    b('history','积分明细',22,661,169,44,'pointsHistory',plain),
    b('invite','邀请好友',202,661,169,44,[when('=not(var.invited)',[set('invited',true),addPoints(5),set('exchange','演示好友已注册，青春值 +5')]),fallback(set('exchange','本次邀请奖励已领取'))],plain),
  ],{back:'profile'}),
  mobile('pointsHistory','青春值明细','积分 / 明细',[
    ...title('青春值明细','签到与评价奖励以实际操作为准。'),
    ...block('creditHistory','当前可用','=concat(var.points, " 分 · 有效期 ", var.validDays, " 天")',221),
    ...block('checkinHistory','现场签到','=concat("每次 +", var.awardRule, " 分")',310),
    ...block('reviewHistory','活动评价','=concat("大赛票状态：", var.ticket)',399),
  ],{back:'points'}),
  ];
}

function organizerPages() {
  const life = (to, notice) => [set('photo',to),set('activityNotice',notice)];
  const authorActions = [
    set('photoTitle','=trim(@eventTitle)'),set('activityCategory','=@eventType'),set('activityDate','=@date'),
    set('activityPlace','=@place'),set('slots','=@capacity'),set('activityCopy','=@copy'),
  ];
  return [
    mobile('organizer','组织者工作台','组织 / 工作台',[
      ...title('组织者工作台','青禾大学摄影社 · 活动运营'),
      ...block('apply','组织者认证','=concat("状态：", var.org)',200,{dest:'orgApply',action:'认证'}),
      ...block('manage','=var.photoTitle','=concat("活动状态：", var.photo)',289,{dest:'manage',action:'管理'}),
      ...block('scan','现场核销','核对票号、避免重复签到',378,{dest:'scan',action:'打开'}),
      ...block('results','活动运营复盘','=concat("组织青春值：", var.orgPoints, " 分")',467,{dest:'orgResults',action:'查看'}),
      ...block('points','双向评价','提交对参与者的到场反馈',556,{dest:'orgReview',action:'评价'}),
      primary('create','新建活动',[when('=var.org == "已认证" || var.student == "已认证"',[link('publish')]),fallback(link('orgApply'))],674),
    ],{back:'profile',action:['后台','admin']}),
    mobile('orgApply','组织资质认证','组织 / 认证',[
      ...title('申请组织认证','提交资料后，校聚平台会人工审核。'),
      ...labelField('name','组织名称',213,'如：青禾大学摄影社'),
      ...labelField('contact','组织负责人',303,'填写负责人姓名'),
      b('attachment','添加社团负责人证明',22,402,349,44,[updateText('attachmentState','已附演示材料 · photo-society.pdf')],plain),
      sub('attachmentState','请添加社团负责人证明。',22,461,349,31),
      sub('orgState','=concat("当前进度：", var.org)',22,515,349,25),
      primary('submitOrg','提交审核',[when('=length(trim(@name)) > 0 && length(trim(@contact)) > 0',[set('org','待审核')]),fallback(updateText('attachmentState','请填写组织名称和负责人。'))],575),
      b('admin','转到后台审核',22,648,349,44,'admin',quiet),
    ],{back:'organizer'}),
    mobile('publish','编辑活动信息','组织 / 发布 1 / 2',[
      ...title('填写活动基础信息','保存为草稿后，再配置票种和报名规则。'),
      ...labelField('eventTitle','活动标题',192,'最多 20 个字',{value:'=var.photoTitle',maxLength:20}),
      ...selectField('eventType','分类',269,['社团','讲座','比赛','演出','志愿','运动','聚会']),
      ...labelField('date','开始时间',346,'如 12 月 19 日 14:00',{value:'=var.activityDate',maxLength:20}),
      ...labelField('place','场地 / 校内 · 校外 · 线上',423,'如 图书馆北门',{value:'=var.activityPlace',maxLength:20}),
      ...labelField('capacity','人数上限',500,'如 20',{value:'=var.slots',maxLength:4}),
      ...labelField('copy','活动图文介绍',577,'添加活动简介',{value:'=var.activityCopy',maxLength:43}),
      b('cover','添加封面',22,655,110,39,[updateText('publishInfo','已添加摄影主题封面')],plain),
      sub('publishInfo','使用现有摄影主题封面',143,659,227,28,{fontSize:11}),
      primary('draft','保存草稿并配置票种',[
        when('=length(trim(@eventTitle)) > 0 && number(@capacity) > 0 && length(trim(@place)) > 0',
          seq('tiers',...authorActions,set('photo','草稿'))),
        fallback(updateText('publishInfo','请填写标题、地点和有效名额。')),
      ]),
    ],{back:'organizer'}),
    mobile('tiers','设置票种与限购','组织 / 发布 2 / 2',[
      ...title('设置票种与限购','免费、付费和审核报名均使用此配置。'),
      ...selectField('mode','报名方式',192,['免费报名','付费购票','报名需审核']),
      caps('freeLabel','免费票 · 数量',24,272,345,23),input('freeCap','数量',22,298,349,43,{value:'=var.freeQuota',maxLength:4}),
      caps('earlyLabel','早鸟票 · 数量 / 单价',24,350,345,23),input('earlyCap','数量',22,376,166,43,{value:'=var.earlyQuota',maxLength:4}),
      input('earlyCost','单价',202,376,169,43,{value:'=var.earlyPrice',maxLength:7}),
      caps('regLabel','普通票 · 数量 / 单价',24,428,345,23),input('regularCap','数量',22,454,166,43,{value:'=var.regularQuota',maxLength:4}),
      input('regularCost','单价',202,454,169,43,{value:'=var.regularPrice',maxLength:7}),
      ...labelField('limit','每个账号限购张数',507,'如 1',{value:'=var.ticketLimit',maxLength:2}),
      sub('ticketHint','提交后由校聚运营组审核，再开放报名。',22,609,349,24),
      primary('submitActivity','提交活动审核',[
        when('=number(@limit) >= 1 && number(@freeCap) >= 0 && number(@earlyCap) >= 0 && number(@regularCap) >= 0',
          seq('manage',set('freeQuota','=@freeCap'),set('earlyQuota','=@earlyCap'),set('regularQuota','=@regularCap'),set('earlyPrice','=@earlyCost'),set('regularPrice','=@regularCost'),set('ticketLimit','=@limit'),set('bookingMode','=@mode'),...life('待审核','摄影社已提交活动，等待平台审核。'))),
        fallback(updateText('ticketHint','请检查票种数量和限购张数。')),
      ],663),
    ],{back:'publish'}),
    mobile('manage','管理已发布活动','组织 / 活动管理',[
      ...title('活动管理','操作会同步到活动、消息和后台审核。'),
      ...block('post','=var.photoTitle','=concat("当前状态：", var.photo)',203,{dest:'photo',action:'预览'}),
      ...block('settings','查看草稿与票种','=concat(var.bookingMode, " · 每人限购 ", var.ticketLimit, " 张")',291,{dest:'publish',action:'编辑'}),
      ...block('waiting','候补席位管理','=concat("现有候补：", var.queue)',379,{dest:'queue',action:'管理'}),
      b('toggleListing','下架 / 恢复上架',22,484,349,44,[
        when('=var.photo == "已上架"',life('已下架','摄影社活动已暂时下架。')),
        when('=var.photo == "已下架"',life('已上架','摄影社活动已恢复上架。')),
        fallback(updateText('actionState','通过审核后才可下架或恢复。')),
      ],plain),
      b('requestCancel','取消活动',22,541,349,44,'cancelPhoto',warn),
      sub('actionState','=concat("通知：", var.activityNotice)',22,601,349,28,{fontSize:11}),
      b('toAudit','转到后台审核',22,655,349,42,'adminActivity',quiet),
    ],{back:'organizer'}),
    mobile('cancelPhoto','取消已发布活动','组织 / 取消',[
      ...title('取消这场活动？','参与者会收到活动取消与退款通知。'),
      para('cancelNote','已付款订单将进入批量退款审核；候补及免费报名将释放，不再发送递补通知。',22,218,349,77),
      primary('confirmCancel','确认取消并通知',seq('manage',...life('已取消','秋日校园外拍已取消；付费订单将统一原路退款。'),set('photoRefund','待批量退款'),set('queue','活动已取消')),440,warn),
      b('keep','返回，保留活动',22,518,349,44,'manage',plain),
    ],{back:'manage'}),
    mobile('queue','管理候补与缺额','组织 / 候补',[
      ...title('候补与缺额','当前活动满员；模拟释放一个名额发起递补。'),
      ...block('activity','=var.photoTitle','=concat(var.slots, " 个名额 · 候补状态：", var.queue)',205),
      ...block('person','林同学 · 候补用户','=concat("信用 ", var.credit, " 分")',299),
      primary('promote','释放名额并通知候补',[
        when('=var.queue == "排队中"',[set('queue','已递补'),set('activityNotice','你已递补秋日外拍。请准时到图书馆北门。')]),
        fallback(updateText('queueInfo','当前没有可递补的排队用户。')),
      ],405),
      sub('queueInfo','=concat("处理状态：", var.queue)',22,468,349,34),
      b('toScan','进入核销台',22,533,349,45,'scan',plain),
      b('noShow','记录无故缺席',22,597,349,45,[
        when('=var.queue == "已递补"',[set('queue','爽约'),set('credit','=max(0, var.credit - 25)')]),
        fallback(updateText('queueInfo','只可对已递补且未签到的用户记录缺席。')),
      ],warn),
    ],{back:'manage'}),
    mobile('scan','现场核销台','组织 / 核销',[
      ...title('现场核销台','输入票号或演示扫码，确认后即登记签到。'),
      ...selectField('scanEvent','选择核销场次',210,['十佳歌手大赛','秋日校园外拍']),
      ...labelField('scanCode','票号',312,'XJ-S01-008 / XJ-P02-020',{maxLength:15}),
      b('camera','模拟读取二维码',22,403,349,45,[
        when('=@scanEvent == "十佳歌手大赛"',[updateText('scanCode','XJ-S01-008')]),fallback(updateText('scanCode','XJ-P02-020')),
      ],plain),
      sub('scanMessage','请先选择活动，再读取或输入票号。',22,480,349,31),
      primary('settle','核验票号并签到',[
        {...settleStudent,when:'=@scanEvent == "十佳歌手大赛" && @scanCode == "XJ-S01-008" && var.ticket == "待签到"'},
        {...settlePhoto,when:'=@scanEvent == "秋日校园外拍" && @scanCode == "XJ-P02-020" && var.queue == "已递补"'},
        fallback(updateText('scanMessage','票号无效、未递补或已核销，请核对。')),
      ],543),
    ],{back:'organizer'}),
    mobile('scanDone','演出票核销成功','组织 / 核销结果',[
      ...title('演出票核销成功','票号 XJ-S01-008 · 不可重复签到'),
      ...block('result','林同学 · 已签到','=concat("本次青春值 +", var.awardRule, "；余额 ", var.points)',225,{tone:mist}),
      primary('backToStudent','回到学生票券','pass',395),
      b('nextScan','继续核销',22,467,349,44,'scan',plain),
    ],{back:'scan'}),
    mobile('photoDone','外拍票核销成功','组织 / 核销结果',[
      ...title('外拍核销成功','票号 XJ-P02-020 · 递补资格已核验'),
      ...block('result','林同学 · 已签到','=concat("个人 ", var.points, " 青春值；组织 ", var.orgPoints, " 青春值")',225,{tone:mist}),
      primary('recap','查看活动精彩回顾','album',395),
      b('orgEvaluate','组织者评价参与者',22,467,349,44,'orgReview',plain),
      b('seePoints','查看个人青春值',22,533,349,44,'points',plain),
    ],{back:'scan'}),
    mobile('orgResults','组织活动复盘','组织 / 数据',[
      ...title('活动运营复盘','了解票务、候补和参与表现。'),
      ...block('quota','秋日校园外拍','=concat(var.slots, " 个名额 · ", var.photo)',220),
      ...block('attendance','候补状态','=var.queue',310),
      ...block('reward','组织青春值','=concat(var.orgPoints, " 分")',400),
      primary('story','查看活动精彩回顾','album',558),
    ],{back:'organizer'}),
    mobile('orgReview','组织者评价','活动 / 双向评价',[
      ...title('评价活动参与者','可在活动回顾里查看两边反馈。'),
      ...selectField('attendeeTag','评价标签',218,['准时到场','积极参与','遵守现场秩序']),
      primary('submitOrgReview','提交参与者评价',[
        when('=var.ticket == "已签到" || var.ticket == "已完成" || var.queue == "已签到"',seq('album',set('organizerReview',true),set('organizerTag','=@attendeeTag'))),
        fallback(updateText('orgReviewHelp','仅可评价已签到的参与者。')),
      ],375),
      sub('orgReviewHelp','签到后可评价，未签到者可记录缺席。',22,448,349,29),
    ],{back:'organizer'}),
  ];
}

const adminLinks=[['admin','用户与组织'],['adminActivity','活动审核'],['adminOrders','订单与退款'],['adminData','数据看板'],['adminPoints','青春值']];
const admBtn=(id,copy,x,y,w,dest,props)=>b(id,copy,x,y,w,38,dest,props||plain);
function adminPage(id,name,lead,body) {
  return page(id,'后台 · '+name,PW,PH,[
    rect('sidebar',0,0,225,PH,teal),heading('brand','校聚',26,31,162,41,30,{color:white}),
    caps('adminWord','校园运营台 / CONSOLE',27,78,171,24,{color:'#C9DBBF',fontSize:10}),
    ...adminLinks.map(([to,txt],i)=>admBtn('nav_'+to,txt,21,147+i*59,183,to,to===id?brass:{fill:'#284E47',stroke:'#284E47',color:white})),
    admBtn('guide','结构与设计说明',21,702,183,'structure',{fill:'#284E47',stroke:'#284E47',color:white}),
    admBtn('mobile','返回学生端',21,756,183,'home',{fill:'#284E47',stroke:'#284E47',color:white}),
    rect('topBar',225,0,1015,60,white),sub('location','校聚运营台  /  '+name,252,0,518,60),
    sub('operator','演示环境  ·  运营管理员',907,0,302,60,{align:'right'}),
    heading('title',name,253,92,919,46,32),sub('lead',lead,254,149,950,31),
    ...body,
  ],'#F1F4F0');
}
function adminTable(id,heads,rows,headerY=212) {
  const cols=[274,568,816,992];
  return [
    card(id+'Shell',252,headerY,957,63+rows.length*70),
    rect(id+'Head',252,headerY,957,54,mist,{radius:8}),
    ...heads.map((copy,i)=>caps(id+'H'+i,copy,cols[i],headerY+10,i<2?210:160,35)),
    ...rows.flatMap(([key,main,extra,state,action,acts,secondary],i)=>{
      const y=headerY+58+i*70;
      return [
        heading(key+'Name',main,cols[0],y+1,270,30,16),
        sub(key+'Meta',extra,cols[0],y+34,270,22,{fontSize:11}),
        sub(key+'Type',secondary||'演示记录',cols[1],y+10,240,33),
        tag(key+'State',state,cols[2],y+13,124),
        admBtn(key,action,cols[3],y+8,187,acts),
        ...(i<rows.length-1?[rowLine(key+'Rule',263,y+63,933)]:[]),
      ];
    }),
  ];
}
const metric = (id,head,value,note,x)=>[
  card(id+'Card',x,209,292,126),caps(id+'Title',head,x+17,223,248,29),
  heading(id,value,x+17,255,250,43,32),sub(id+'Note',note,x+17,302,249,21,{fontSize:11}),
];

export const chartSeries = {week:[16,23,29,38], month:[109,75,89,135]};
const chartMaximum = 150;
const plotWidth = 510;
const chartCheck = state => chartSeries[state].flatMap((count, i) => [
  expect(state+'Bar'+i,{visible:true,domWidth:Math.round(count*plotWidth/chartMaximum),left:421}),
  text(state+'Value'+i,count+' 场'),
]);
export const chartFlow = [
  expect('weekActive',{visible:true}),...chartCheck('week'),
  click('month'),expect('monthActive',{visible:true}),...chartCheck('month'),
  click('week'),expect('weekActive',{visible:true}),...chartCheck('week'),
  click('month'),expect('monthActive',{visible:true}),...chartCheck('month'),
];

function desktopPages() {
  const run=(key,val)=>[set(key,val)];
  const approve=(key)=>[when('=var.'+key+' == "待审核"',run(key,'已认证')),fallback(updateText(key+'Hint','没有待审核申请。'))];
  const samples={
    week:{live:42,conversion:'68%',active:'1,846'},
    month:{live:169,conversion:'63%',active:'5,278'},
  };
  const stat=(state,title,a)=>[
    set('period',title),set('dashLive',a.live),set('dashConversion',a.conversion),set('dashActive',a.active),
    act('set-panel-state','chart',{state}),
  ];
  return [
    adminPage('admin','用户与组织审核','按身份查看学生证、组织资质及风控结果。',[
      ...adminTable('users',['申请名称','审核对象','状态','处理'],[
        ['studentApprove','林同学','身份申请 · 软件工程 2024 级','=var.student','通过学生审核',approve('student'),'学生实名认证'],
        ['orgApprove','青禾大学摄影社','组织申请 · 指导老师已签批','=var.org','通过组织审核',approve('org'),'校级学生社团'],
        ['ban','模拟违规用户','举报工单 XJ-U-013','=var.adminUser','封禁 / 解封',[
          when('=var.adminUser == "正常"',run('adminUser','已封禁')),fallback(set('adminUser','正常')),
        ],'校园访客'],
      ]),
      sub('studentHint','学生材料：student-card.jpg（演示）',256,513,451,32),
      sub('orgHint','组织材料：photo-society.pdf（演示）',728,513,451,32),
      admBtn('studentBack','返回学生购票',254,583,196,'detail',{fill:teal,stroke:teal,color:white}),
      admBtn('orgBack','回组织者发活动',469,583,196,'organizer'),
    ]),
    adminPage('adminActivity','活动审核','核对内容、票种及审批记录，再决定是否发放报名入口。',[
      ...adminTable('activities',['活动名称','提交类别','审核状态','处理'],[
        ['approveEvent','=var.photoTitle','摄影社 · 校园体验活动','=var.photo','通过并上架',[
          when('=var.photo == "待审核"',[set('photo','已上架'),set('activityNotice','秋日外拍审核通过，已开放报名。'),set('orgPoints','=var.orgPoints + 20')]),
          fallback(updateText('decision','当前活动没有待审稿件。')),
        ],'=var.activityCategory'],
        ['returnEvent','审核意见','问题：场地信息需要补充','=var.photo','退回修改',[
          when('=var.photo == "待审核"',[set('photo','需修改'),set('activityNotice','外拍活动已退回：请补充场地信息。')]),
          fallback(updateText('decision','没有可退回的待审稿件。')),
        ],'内容和场地核对'],
      ]),
      sub('decision','=concat("最后通知：", var.activityNotice)',253,461,955,34),
      admBtn('orgBack','返回活动管理',253,522,188,'manage'),
      admBtn('seePhoto','预览报名页',453,522,188,'photo'),
    ]),
    adminPage('adminOrders','订单与退款','查看付款、售后、活动取消批量退款和投诉的状态。',[
      ...adminTable('orders',['订单与工单','业务类型','状态','操作'],[
        ['approveRefund','XJ-S01-008 · 林同学','单张演出票','=var.ticket','核准退款',[
          when('=var.ticket == "退款中"',[set('ticket','已退款'),set('activityNotice','十佳歌手活动订单已原路退款。')]),
          fallback(updateText('refundNotice','这笔订单当前没有退款申请。')),
        ],'原支付渠道退回'],
        ['photoRefund','XJ-P02 · 摄影社','活动取消后的售后任务','=var.photoRefund','执行批量退款',[
          when('=var.photoRefund == "待批量退款"',[set('photoRefund','已批量退款'),set('activityNotice','外拍活动已批量原路退款。')]),
          fallback(updateText('refundNotice','当前没有待执行批量退款。')),
        ],'取消活动 / 批量'],
        ['complaint','XJ-C02 · 场地投诉','用户反馈集合地点不清楚','=var.complaint','标记处理完成',run('complaint','已处理'),'交易与用户投诉'],
      ]),
      sub('refundNotice','=concat("通知：", var.activityNotice)',253,518,944,35),
    ]),
    adminPage('adminData','活动数据看板','运营趋势和转化按当前时间范围汇总。课程演示数据。',[
      ...metric('live','活动发布量','=text(var.dashLive)','单位：场',252),
      ...metric('conversion','浏览到报名转化率','=var.dashConversion','报名人数 ÷ 活动详情去重人数',579),
      ...metric('active','活跃学生数','=var.dashActive','有访问、报名或签到的去重人数',907),
      card('chartShell',252,362,947,375),
      heading('chartTitle','分类活动热度',271,382,542,37,23),
      sub('scope','=concat(var.period, " · 活动场次 · 共用 0–150 场刻度")',272,432,536,24),
      showIf(admBtn('week','近 7 天',964,384,99,stat('week','近 7 天',samples.week)),'=var.period != "近 7 天"'),
      showIf(admBtn('weekActive','近 7 天',964,384,99,stat('week','近 7 天',samples.week),quiet),'=var.period == "近 7 天"'),
      showIf(admBtn('month','近 30 天',1073,384,104,stat('month','近 30 天',samples.month)),'=var.period != "近 30 天"'),
      showIf(admBtn('monthActive','近 30 天',1073,384,104,stat('month','近 30 天',samples.month),quiet),'=var.period == "近 30 天"'),
      {type:'bar-chart',id:'chart',x:273,y:478,w:762,h:216,maximum:chartMaximum,unit:'场',
        categories:['音乐演出','社团聚会','公益志愿','学术讲座'],series:chartSeries,accent:'#21836E',ink:muted},
      sub('trend','活跃趋势：本周工作日平稳，周六演出期间达到峰值。',272,701,896,27),
    ]),
    adminPage('adminPoints','青春值运营','审核兑换、查奖励记录，并配置积分生效规则。',[
      ...adminTable('exchanges',['兑换与奖励','规则对象','进度','操作'],[
        ['approveExchange','校园帆布袋 · 兑换工单','来自学生积分兑换','=var.exchangeAdmin','通过兑换审核',run('exchangeAdmin','已通过'),'兑换发放'],
        ['grantLog','签到奖励发放','最新可用余额','=concat(var.points, " 分")','查看发放记录','pointsHistory','学生签到与评价'],
      ]),
      caps('ruleLabel','现场签到奖励',255,473,229,27),input('rule','积分',255,509,220,42,{value:'=var.awardRule',maxLength:3}),
      caps('daysLabel','有效期（天）',503,473,220,27),input('days','天数',503,509,220,42,{value:'=var.validDays',maxLength:4}),
      admBtn('saveRule','保存青春值规则',751,511,208,[
        when('=number(@rule) > 0 && number(@days) > 0',[set('awardRule','=@rule'),set('validDays','=@days'),updateText('ruleStatus','规则已保存，适用于后续签到。')]),
        fallback(updateText('ruleStatus','请输入大于 0 的积分和有效期。')),
      ]),
      sub('ruleStatus','积分有效期从获得日起计算。',255,578,950,35),
    ]),
    adminPage('structure','产品结构图','校聚由学生端、组织者端和运营后台共享活动、报名与积分状态。',[
      ...[
        ['studentMap','01  学生端','发现与筛选 → 活动详情 → 免费报名或付费 → 电子票 → 签到 → 评价与回顾','消息 / 私信 / 青春值 / 信用分 / 收藏和分享','home'],
        ['organizerMap','02  组织者','认证 → 草稿与票种 → 提交活动 → 管理候补 → 扫码核销 → 运营复盘','活动编辑、上下架、取消与参与者评价','organizer'],
        ['adminMap','03  管理后台','身份及组织资质审核 → 活动审核 → 订单退款 → 数据看板 → 积分规则','审核结果同步到个人中心、组织者及消息入口','admin'],
      ].flatMap(([id,title,flow,notes,dest],i)=>{
        const y=215+i*137;
        return [card(id+'Card',252,y,957,112),heading(id+'Title',title,270,y+8,470,31,21),
          sub(id+'Flow',flow,270,y+43,740,28,{fontSize:14}),sub(id+'Notes',notes,270,y+76,739,22,{fontSize:12}),
          admBtn(id,'打开流程',1037,y+31,150,dest,quiet)];
      }),
      admBtn('design','设计规范',253,658,192,'design'),admBtn('global','全局交互说明',463,658,192,'global'),
    ]),
    adminPage('design','设计规范','移动端用柔和校园绿与暖黄；后台保留相同语义色，用白底表格提高扫描效率。',[
      ...[[teal,'深松绿 · 主操作 / 页面导航'],[sun,'麦穗黄 · 当前入口 / 强调'],[mist,'薄雾绿 · 状态与次级操作'],[rust,'砖红 · 风险和退款']].flatMap(([col,name],i)=>[
        rect('swatch'+i,255,207+i*86,103,58,col,{radius:10}),label('swatchName'+i,name,380,216+i*86,532,35,{fontSize:18}),
      ]),
      heading('typography','字体与图标',255,575,427,40,23),
      para('typeNotes','中文使用苹方；32–43 px 用于页标题，13–16 px 用于正文。移动端主按钮高 50 px，功能入口配文字；返回使用方向符号，票券上的二维码只用于演示核销。',255,638,935,74),
      admBtn('global','全局交互说明',1007,751,190,'global'),
    ]),
    adminPage('global','全局交互说明','演示设备共享一组沙盒变量，可以直接在同一预览会话切换三种角色。',[
      ...[
        ['导航与角色','学生端底部为发现、票券、消息、我的；组织与后台入口在个人中心。切换角色会保留当前活动、认证和票务状态。'],
        ['登录、审核与失败','手机号 + 演示验证码或快捷登录进入认证。待审核阶段不能报名；表单不完整、核销无效时留在当前页并显示原因。'],
        ['加载与防重复操作','正式系统应在短信、支付、审核与扫码期间显示加载和失败重试。演示为本机即时状态切换；已支付和已核销票号不可重复提交。'],
        ['提醒、取消和候补','活动取消会进入退款流程。候补按顺序递补并发通知；信用低于 80 进入普通队列，未到场可从组织者工作台记录。'],
      ].flatMap(([h,notes],i)=>[
        heading('rule'+i,h,255,220+i*131,946,36,20),
        para('ruleNote'+i,notes,255,267+i*131,940,65,{fontSize:15}),
      ]),
      admBtn('backStructure','返回产品结构图',1012,751,190,'structure'),
    ]),
  ];
}

const additionalVars = {
  favoriteCaption:type('text','还没有收藏的活动'),passPrice:type('text','9.90'),
  ticketFilter:type('text','全部'),invited:type('boolean',false),bookingMode:type('text','免费报名'),
  organizerTag:type('text','待提交'),photoRefund:type('text','无退款任务'),complaint:type('text','待处理'),
  period:type('text','近 7 天'),dashLive:type('number',42),dashConversion:type('text','68%'),dashActive:type('text','1,846'),
};

export function campus({draft=false}={}) {
  return doc('校聚 · 校园活动与参与',[
    ...mobilePages(draft),...organizerPages(),...desktopPages(),
  ],{ variables:{...vars,...additionalVars} });
}

export const mobileViewport={width:393,height:892,dpr:1};
export const desktopViewport={width:1240,height:860,dpr:1};
const profileFlow=[click('nav_profile'),click('student'),click('uploadStudent'),fill('studentName','林明'),fill('school','青禾大学 20240231'),click('submitStudent'),text('studentState','审核状态：待审核'),click('headAction'),click('studentApprove'),text('studentApproveState','已认证')];
const confirmTicket=[
  click('studentBack'),click('reserve'),click('early'),fill('method','支付宝'),click('orderNext'),
  text('amount','¥ 9.90'),text('methodSummary','支付宝 · 早鸟票 × 1'),click('pay'),
  text('ticketState','当前状态：待签到'),expect('qr',{visible:true}),
];
export const campusAudit={
  page:'home',viewport:mobileViewport,steps:[...profileFlow,...confirmTicket],
  checks:[expect('passAction',{bottom:718,tolerance:1,visible:true,hitTarget:true})],
};
const start=(steps,page='home',viewport=mobileViewport)=>({page,viewport,steps});
export const campusFlows={
  student:start([...profileFlow,...confirmTicket,
    click('passAction'),click('device'),click('camera'),expect('scanCode',{value:'XJ-S01-008'}),
    click('settle'),text('title','演出票核销成功'),click('nextScan'),click('camera'),click('settle'),
    text('scanMessage','票号无效、未递补或已核销，请核对。'),click('back'),click('back'),click('nav_tickets'),
    click('myShow'),text('ticketState','当前状态：已签到'),click('passAction'),fill('star','4 星'),fill('ratingTag','动线清晰'),
    click('submitReview'),text('reviewEcho','参与者评价：4 星 · 动线清晰'),click('shareRecap'),click('share2'),text('sharing','已模拟分享到朋友圈。'),
  ],'home',desktopViewport),
  organizer:start([...profileFlow,
    click('orgBack'),click('apply'),click('attachment'),fill('name','青禾大学摄影社'),fill('contact','陈同学'),
    click('submitOrg'),text('orgState','当前进度：待审核'),click('admin'),click('orgApprove'),text('orgApproveState','已认证'),
    click('orgBack'),click('create'),fill('eventTitle','秋日校园外拍'),fill('capacity','20'),click('cover'),click('draft'),
    fill('mode','免费报名'),fill('freeCap','20'),click('submitActivity'),text('postCopy','当前状态：待审核'),click('toAudit'),
    click('approveEvent'),text('approveEventState','已上架'),click('seePhoto'),click('joinQueue'),
    text('queueState','候补状态：排队中'),click('back'),click('headAction'),click('manage'),click('waiting'),click('promote'),
    text('queueInfo','处理状态：已递补'),click('toScan'),fill('scanEvent','秋日校园外拍'),click('camera'),
    expect('scanCode',{value:'XJ-P02-020'}),click('settle'),text('resultTitle','林同学 · 已签到'),
    text('resultCopy','个人 140 青春值；组织 35 青春值'),click('orgEvaluate'),fill('attendeeTag','积极参与'),
    click('submitOrgReview'),text('orgEcho','组织者评价：积极参与'),
  ],'home',desktopViewport),
  admin:start([
    click('ban'),text('banState','已封禁'),click('ban'),text('banState','正常'),
    click('nav_adminData'),text('live','42'),click('month'),text('live','169'),text('conversion','63%'),text('active','5,278'),
    ...chartCheck('month'),click('week'),text('live','42'),...chartCheck('week'),
    click('nav_adminOrders'),click('complaint'),text('complaintState','已处理'),click('nav_adminPoints'),
    fill('rule','30'),fill('days','180'),click('saveRule'),text('ruleStatus','规则已保存，适用于后续签到。'),
    click('approveExchange'),text('approveExchangeState','已通过'),click('guide'),text('title','产品结构图'),
    click('design'),text('title','设计规范'),click('global'),text('title','全局交互说明'),
  ],'admin',desktopViewport),
  search:start([fill('keyword','外拍'),click('search'),expect('matchShow',{visible:false}),
    text('matchPhotoTitle','秋日校园外拍'),fill('place','大礼堂'),click('run'),expect('matchPhoto',{visible:false}),
    click('reset'),expect('matchShow',{visible:true}),expect('matchPhoto',{visible:true}),
    click('category1'),expect('category1Current',{visible:true}),expect('matchPhoto',{visible:false}),
    click('cost1'),expect('matchShow',{visible:false}),click('reset'),expect('matchShow',{visible:true}),
    click('popular'),expect('popularCurrent',{visible:true}),expect('matchFree',{visible:false}),
    click('popularCurrent'),expect('matchFree',{visible:true}),
  ]),
  side:start([...profileFlow,click('mobile'),click('free'),click('freeAction'),text('status','报名状态：已报名'),
    click('freeAction'),text('status','报名状态：已取消'),click('back'),click('nav_inbox'),click('dm'),fill('reply','能提前入场吗？'),click('send'),
    text('sent','能提前入场吗？'),click('back'),click('nav_profile'),click('points'),click('coupons'),text('balance','60 分'),
    text('redeemed','已兑换演出优惠券'),click('invite'),text('balance','65 分'),click('invite'),text('balance','65 分'),
  ],'home',desktopViewport),
  refund:start([...profileFlow,...confirmTicket,click('requestRefund'),fill('reason','时间调整'),click('refundSubmit'),
    text('myShowCopy','12 月 12 日　·　退款中'),click('nav_profile'),click('headAction'),click('nav_adminOrders'),click('approveRefund'),text('approveRefundState','已退款'),
  ],'home',desktopViewport),
};
