import { fileURLToPath } from 'node:url';

export const assetPath = name => fileURLToPath(new URL('./assets/'+name,import.meta.url));
const region=(id,x,y,w,h)=>({id,x,y,w,h});
const alt=(id,lead,order,action,regions)=>({id,lead,order,action,regions});
const intent=(surface,focal,medium,firstScreen,informationOrder,primaryAction,visualPurpose,alternatives,rationale,assets=[])=>({
  surface,focal,medium,firstScreen,informationOrder,primaryAction,visualPurpose,alternatives,choice:alternatives[0].id,rationale,assets,
});
const asset=(node,file,subject,x=.5,y=.5)=>({node,subject,source:{kind:'image',path:assetPath(file)},focus:{x,y},safeSide:'none'});
const dir=(rationale,palette,surface,density,typography)=>({font:'PingFang SC',rationale,palette,surface,density,typography});

export const inventoryDesign={
  version:2,audience:'在仓库核对实货、调整库存并批量维护目录的运营人员',
  direction:dir('冷白工作面、细中性线和克制的海军蓝。以扫描速度、库存语义和操作可回退性优先。',
    {background:'#F6F8FC',surface:'#FFFFFF',subtle:'#F6F8FB',ink:'#17253A',muted:'#526278',faint:'#778599',
      line:'#E1E6EF',accent:'#174D86',onAccent:'#FFFFFF',tint:'#EAF2FD',danger:'#B5313B',dangerTint:'#FDE9EB',shade:'#182235'},
    {control:8,card:12,dialog:16},{control:38,row:70,gap:12},{body:14,caption:11,title:32}),
  pages:{
    inventory:intent('desktop','products','interface','定位商品与当前库存。','白色表面优先呈现可扫读的五列清单。','表头新建与批删，行内轻操作。','表格和库存状态承担首屏重点。',[
      alt('report','目录上下文在上，工作表为首屏主区','顶栏、目录、查询和表体、反馈','操作在列表顶部和对应行',[
        region('masthead',0,0,1168,64),region('overview',40,83,1088,81),region('catalog',40,178,1088,523),
        region('footer',40,714,1088,36),region('dialogs',0,0,1168,800),
      ]),
      alt('tableFirst','打开后紧接顶栏进入工作表','顶栏、工作表、目录上下文、反馈','批量操作提前到首区',[
        region('masthead',0,0,1168,64),region('catalog',40,82,1088,523),region('overview',40,625,1088,81),
        region('footer',40,720,1088,36),region('dialogs',0,0,1168,800),
      ]),
    ],'日常维护需要先知道工作范围，保留简洁页名，再把工作面积交给表格。'),
  },
};

const campusColors={background:'#FCF9F6',surface:'#FFFFFF',subtle:'#F6F1EC',ink:'#241E29',muted:'#665D6D',faint:'#776D7E',
  line:'#EDE5E1',accent:'#B83C33',onAccent:'#FFFFFF',tint:'#FCEDE7',danger:'#AC3737',dangerTint:'#FBE8EA',
  shade:'#201825',success:'#167354',successTint:'#E5F5EE',coral:'#DE6756',graph:'#DE6756',graphGrid:'#EBE0DF',
  photoText:'#FFFFFF',photoShade:'#1E1522'};
const appFooter=region('dock',0,778,393,74);
const appHeader=region('masthead',0,0,393,96);
const discoverAssets=[
  asset('featurePhoto','concert.jpg','舞台现场轮廓',.53,.55),
  asset('photoThumb','photography.jpg','外拍相机和手部',.55,.56),
  asset('repairThumb','repair.jpg','公益自行车修理工位',.50,.54),
];
const detailAssets=[
  asset('eventPhoto','concert.jpg','演出舞台',.46,.55),
  asset('fieldPhoto','photography.jpg','相机和秋景',.55,.56),
  asset('workshopPhoto','repair.jpg','修车工作台',.47,.55),
];

export const campusDesign={
  version:2,audience:'校内学生、活动组织者和需要比较活动周期的运营人员',
  direction:dir('年轻的校园活动品牌，以珊瑚红和暖白建立识别。发现端让真实活动影像主导，运营端收敛色块并突出数据。',
    campusColors,{control:11,card:18,dialog:20},{control:44,row:104,gap:12},
    {body:14,caption:11,title:30,display:33,metric:35}),
  pages:{
    home:intent('mobile','featurePhoto','image','看看这周校园里有什么。','搜索与筛选之后先一场精选，再列可浏览的活动。','整张精选卡打开详情，底栏分发到其余入口。','活动实景照片和活动名共同构成识别入口。',[
      alt('featureFirst','照片优先','页眉、搜索、精选、活动清单、底栏','点击大图或缩略活动卡',[
        appHeader,region('filter',20,98,353,96),region('feature',20,203,353,215),
        region('feed',20,432,353,321),appFooter,region('overlay',0,0,393,852),
      ]),
      alt('allFirst','两条活动先出现','页眉、搜索、活动清单、精选、底栏','从常规列表选择，精选其次',[
        appHeader,region('filter',20,98,353,96),region('feed',20,197,353,321),
        region('feature',20,525,353,215),appFooter,region('overlay',0,0,393,852),
      ]),
    ],'发现页的首屏让用户先认出值得点开的内容，列表继续展示不同类别。',discoverAssets),
    detail:intent('mobile','eventPhoto','image','判断是否去活动、如何到场与报名。','活动身份、场次地址和主办方紧邻。','吸底栏提供收藏、分享和报名。','各活动照片各自展示内容与场景。',[
      alt('photoFirst','首屏先辨认活动场景','页眉、实景、标题及信息、底栏','购票在底栏',[
        appHeader,region('hero',20,96,353,182),region('body',20,292,353,468),appFooter,region('overlay',0,0,393,852),
      ]),
      alt('factsFirst','先读明确信息','页眉、标题与信息、实景、底栏','底栏保留报名',[
        appHeader,region('body',20,101,353,468),region('hero',20,570,353,182),
        appFooter,region('overlay',0,0,393,852),
      ]),
    ],'精准说明场地和时间，仍给用户检查实景、分享和收藏的空间。',detailAssets),
    adminData:intent('desktop','chart','chart','查看发布、转化和活跃的周期表现。','关键数值与基准之后是可比较的场次图。','周月分段切换，侧栏导航保留。','同一零基线和场次刻度，读标签也能看比例。',[
      alt('kpiFirst','先读运营摘要','顶栏、数据摘要、分类图与运维导航','从图表右上切周期',[
        region('sidebar',0,0,220,820),region('masthead',220,0,1020,64),region('intro',252,89,950,86),
        region('metrics',252,199,950,146),region('chartArea',252,370,950,403),
      ]),
      alt('chartFirst','先按类目找同比变化','顶栏、主图、数据摘要与运维导航','分类图前置，读图后对照总指标',[
        region('sidebar',0,0,220,820),region('masthead',220,0,1020,64),region('intro',252,89,950,86),
        region('chartArea',252,190,950,403),region('metrics',252,613,950,146),
      ]),
    ],'指标摘要建立周期语境，分类图随后支撑可比较的判断。'),
  },
};

const shot=(node,directorShot,subject)=>({node,directorShot,subject});
export const showcaseDesign={
  version:1,audience:'关注建筑影像和城市空间的展览访问者',
  direction:{font:'PingFang SC',rationale:'以暖纸白、砖红和全幅建筑照片形成展览节奏。',
    palette:{background:'#F6F3ED',surface:'#FFFCF5',ink:'#24211E',muted:'#625D56',accent:'#8D4B42',onAccent:'#FFFFFF'}},
  pages:{launch:intent('showcase','entry','image','知道展览主题并选择章节或参观信息。','光影摄影、展览主张、实拍章节与参观说明。',
    '完整图片后给出展览入口与锚点。','回廊照片引入光与尺度。',[
      alt('hero','全幅建筑实景','照片、展览说明、章节、参观信息','从首图打开介绍'),
      alt('schedule','先看时刻和地点','时刻表、地址、作品缩略图','置顶参观信息'),
    ],'摄影可以先建立对展览的直观理解。',[
      shot('entry','courtyard','建筑光影走廊'),shot('threshold','stairs','塔林台阶'),shot('depth','hall','混凝土内廊'),
    ])},
};

inventoryDesign.pages.inventory.actionWeights = {create:'primary',query:'secondary',save:'primary',cancel:'secondary'};
campusDesign.pages.detail.actionWeights = {reserve:'primary'};
