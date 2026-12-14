import { assetPath } from './decisions.mjs';
import { click, expect } from './authoring.mjs';

const shot = (name, subject, path, ratio, safeSide, x, y) => ({
  shot:name, subject, ratio, safeSide, focus:{ x, y },
  source:{ kind:'image', path:assetPath(path) },
});
export const showcase = {
  version:1, brand:'间隙 / INTERVAL', title:'光在建筑里停留', displayFont:'PingFang SC',
  theme:{preset:'editorial', accent:'#8D4B42', lightBackground:'#F6F3ED', lightText:'#26211E', lightMuted:'#625D56',
    navBackground:'#F6F3ED', navText:'#26211E', navStyle:'text',
    heroSize:92, heroTracking:-3.2, buttonStyle:'solid', accentText:'#FFFFFF',
    darkText:'#FFFAED', darkMuted:'#EFE2CE'},
  navigation:[{label:'展览介绍',target:'statement'},{label:'空间观察',target:'threshold'},{label:'参观信息',target:'visit'}],
  chapters:[
    {id:'entry',role:'hero',variant:'editorial',tone:'dark',title:'光在建筑里停留',
      eyebrow:'间隙建筑影像展',body:'从一道斜光到一段回廊，沿三个建筑现场重新观察日常尺度。',
      visualIntent:'一张有明确消失点的建筑照片，把注意力引向光。',cta:{label:'进入展览',target:'statement'},
      asset:shot('courtyard','湖畔建筑的光影走廊','passage.jpg',[1920,820],'center',.51,.48)},
    {id:'statement',role:'statement',tone:'light',title:'有些空间，要用时间读。',
      body:'建筑摄影记录阴影的长度、墙面纹理和人在其中的行走。展览从一段走廊开始，接着看台阶怎样让人停留，再走进日光渐暗的内廊。',
      visualIntent:'留出一个只有短文字和留白的阅读停顿。'},
    {id:'threshold',role:'detail',tone:'light',imageSide:'left',spacing:'airy',title:'台阶上的下午',
      body:'同一级台阶在光里和影里呈现不同的尺度。沿反复出现的横线向上看，留意每道阴影的终点。',
      visualIntent:'用左侧近景展示台阶和竖直阴影。',asset:shot('stairs','塔林台阶','stair.jpg',[472,558],'right',.47,.54)},
    {id:'depth',role:'detail',tone:'light',imageSide:'right',spacing:'compact',title:'回廊的深处',
      body:'回廊里，窗洞把连续的行走切成几段。等待双眼适应室内亮度，墙面的明暗层次才慢慢浮现。',
      visualIntent:'图片移到右侧，用长透视和台阶章节形成对照。',asset:shot('hall','混凝土内廊','hall.jpg',[472,402],'left',.53,.49)},
    {id:'visit',role:'statement',tone:'light',title:'参观信息',
      body:'周三至周日 10:00–18:00，17:30 停止入场。现场自由参观，建议预留 45 分钟。地点与开放时间为原创展览原型的演示内容。',
      visualIntent:'最后集中回答开放时间、入场和参观时长。'},
  ],
};
export const showcaseViewport = {width:1000,height:820,dpr:1};
export const showcaseChecks = {
  page:'launch', viewport:showcaseViewport,
  steps:[expect('entry_title',{text:'光在建筑里停留',textFits:true}),expect('entry',{assetLoaded:true})],
};
export const showcaseFlow = {
  page:'launch', viewport:showcaseViewport,
  steps:[...showcaseChecks.steps,click('进入展览'),expect('statement_title',{text:'有些空间，要用时间读。',textFits:true,inViewport:true}),
    expect('statement_body',{textFits:true,inViewport:true}),
    click('空间观察'),expect('threshold_photo',{assetLoaded:true,inViewport:true}),
    expect('depth_photo',{assetLoaded:true}),click('launch/masthead/main/nav_link_2'),expect('visit_body',{textFits:true,inViewport:true})],
};
