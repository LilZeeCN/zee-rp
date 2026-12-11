import { fileURLToPath } from 'node:url';

export const assetPath = name => fileURLToPath(new URL('./assets/' + name, import.meta.url));
const photo = (node, file, subject, x = .5, y = .5) => ({
  node, subject, source: { kind: 'image', path: assetPath(file) }, focus: { x, y }, safeSide: 'left',
});
const chapter = (node, directorShot, subject) => ({ node, directorShot, subject });
const selection = (surface, focal, medium, task, density, operation, visual, chosen, alternate, rationale, assets = []) => ({
  surface, focal, medium, firstScreen: task, informationOrder: density, primaryAction: operation, visualPurpose: visual,
  alternatives: [{ id: 'selected', ...chosen }, { id: 'alternate', ...alternate }], choice: 'selected', rationale, assets,
});
const option = (lead, order, action) => ({ lead, order, action });
const palette = (background, surface, ink, muted, accent) => ({ background, surface, ink, muted, accent, onAccent: '#FFFFFF' });
const design = (audience, rationale, colors, pages) => ({
  version: 1, audience, direction: { font: 'PingFang SC', rationale, palette: colors }, pages,
});

export const inventoryDesign = design('仓库与门店商品运营人员',
  '仓库每天重复录入和核对，用接近纸白的底色、深墨文字和细分隔，主操作用墨绿，红色专用于库存告警和删除。',
  palette('#F3F6F5','#FFFFFF','#172433','#51676A','#183E3A'), {
  inventory: selection('desktop','products','interface','定位商品并确认库存与可执行操作。','简短上下文 → 查询和新建 → 五列数据 → 结果和选中计数。',
    '新建在表顶右侧，编辑与删除在对应行，批删紧邻新建并依赖勾选。','表格本身是主角，图片会占用库存数据位置。',
    option('一屏优先展示可交互商品表','在表上方放查询和写操作，底部反馈','在表顶新建，行内编辑'),
    option('左列表右详情','先查找名称，再显示单件库存和历史','操作置于详情面板底部'),
    '运营人员需要跨行勾选和批量处理，表格让当前筛选结果和操作范围同时可见。'),
});

export const campusDesign = design('高校学生、活动组织者及运营管理员',
  '学生侧用校园实景和墨绿色组织发现、报名前后的状态；后台使用同一品牌色点亮关键控件，白面和中性色保留较高信息密度。',
  palette('#F6F7F1','#FFFFFF','#19252A','#526469','#214942'), {
  home: selection('mobile','featurePhoto','image','让学生知道本周最值得看的活动，并可直接搜索。','搜索和分类在上，精选活动封面、列表和主导航在下。',
    '精选活动直接进入详情，发现、票券、消息、我的保留在底栏。','现场照片预告活动气氛并形成首屏主区。',
    option('以校园演出封面为重心','搜索 → 分类 → 本周活动 → 其他推荐','演出详情就近，票券走底栏'),
    option('以垂直筛选结果为重心','兴趣问卷 → 时间地点筛选 → 列表','在顶部统一打开筛选页'),
    '学生在忙碌间隙能直接看活动，也保留有目标用户的搜索入口。',
    [photo('featurePhoto','concert.jpg','校园现场演出氛围参考',.53,.53)]),
  detail: selection('mobile','eventPhoto','image','让学生核对活动、场地和票种入口。','封面后紧跟主标题、时间、地点和主办方，下方说明及报名进度。',
    '底部进入票种，收藏分享为次级操作。','实景照片为预览提供形象，活动说明保留可选文本。',
    option('活动封面后跟清晰摘要','活动身份 → 场地 → 详情 → 购票','在页面底部锚定购票'),
    option('票价和日期先占首屏','票种 → 规则 → 主办方 → 图册','在顶部浮动区直接付款'),
    '活动类页面先辨认场景和主办方，再决定买票，可减少误选。',
    [photo('eventPhoto','concert.jpg','同一歌手大赛的详细头图',.52,.47)]),
  photo: selection('mobile','photographyPhoto','image','明确活动满员和可候补。','封面、时间场地、容量及候补解释依次出现。',
    '候补为底部主操作。','持相机的秋日场景说明活动类型。',
    option('摄影现场主图','活动特征 → 容量 → 候补','底部点击候补'),
    option('候补进度和规则卡片','容量 → 候补 → 活动内容','候补就在状态卡中'),
    '报名者需要先判定拍摄主题和集合点，容量提醒紧跟任务。',
    [photo('photographyPhoto','photography.jpg','秋日外拍示意',.55,.56)]),
  album: selection('mobile','memoriesPhoto','image','浏览两类活动的往届回顾。','演出回顾为首图，外拍回顾随后，分享沿用现有活动入口。',
    '回到活动或分享照片。','两张实景图提示活动类型并形成上下阅读节奏。',
    option('两组纵向摄影故事','演出图 → 秋日外拍图 → 可评价与分享','在内容下方分享'),
    option('按活动选项切换一张图','活动标签 → 单图 → 办理','顶部标签先切换体验'),
    '浏览者可以滑过两次活动的现场，不用先选择一个集合。',
    [photo('memoriesPhoto','concert.jpg','演出回顾',.60,.58), photo('photoMemoriesPhoto','photography.jpg','外拍回顾',.58,.48)]),
  adminData: selection('desktop','chart','chart','比较每类活动在不同周期的供给规模。','顶部指标提供总量、转化和活跃度，随后按相同单位比较分类场次。',
    '周月分段切换整张图，其余后台功能保留侧栏。','以零为基线统一显示场次，标注和柱形从同一组数值生成。',
    option('共享尺度的横向分类图','指标 → 分类比较 → 观察总结','图右上角切近 7 天或近 30 天'),
    option('每个分类使用独立统计卡','先按分类逐张读，再打开时段比较','每张卡单独切时间'),
    '统一尺度让 38 场与 109 场的差距直接可见，避免混淆单位。'),
});

export const showcaseDesign = design('关注建筑、展览与城市观察的参观者',
  '借用建筑刊物的黑白层级，正文用暖纸白和大留白，低饱和红只用于细节和信息指引。以摄影说明光线与空间关系。',
  palette('#F6F3ED','#FFFCF5','#24211E','#625D56','#8D4B42'), {
  launch: selection('showcase','entry','image','理解展览主题，并决定看展线索或查询参观方式。',
    '全幅透视摄影 → 一段展览主张 → 两个空间观察章节 → 参观信息。',
    '首屏进入展览介绍，顶栏设观察章节和参观信息锚点。','第一张照片建立空间纵深，后续用不同角度说明光与尺度。',
    option('全幅建筑照片与中央标题','先呈现场景，随后用文字和两张图拆解','首屏进入展览，顶栏跳转参观信息'),
    option('时刻表和地址的双栏介绍','先读地点和开放安排，再看作品缩略图','置顶地址与交通行动'),
    '展览以感知引起兴趣，信息优先的排版会提前消耗首屏注意力。',
    [chapter('entry','courtyard','建筑光影走廊'), chapter('threshold','stairs','台阶和竖直阴影'),
      chapter('depth','hall','静谧的混凝土内廊')]),
});
