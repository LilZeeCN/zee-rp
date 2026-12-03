# 从空白生成可接手的 Axure 页面

如果页面主要由标题、说明、资料、填写和按钮组成，先写业务，不写每个控件的坐标。用 `pages[].composition` 代替 `root`；页面可以与低层 `root` 页面混用。桌面宽、内容与操作都多时自动双栏，窄屏按输入顺序排。没有来自其他原型的页面。所有文字、输入、按钮、条件和跳转都是 Axure 原生对象。

## 一屏规格

```json
{
  "language":"rp/1",
  "name":"设备预约",
  "pages":[
    {"id":"home","name":"预约设备","canvas":[402,874],"composition":{
      "look":"paper","brand":"设备服务","title":"借一台投影仪",
      "blocks":[
        {"role":"lead","id":"summary","text":"提交后到设备处领取。"},
        {"role":"fact","id":"time","label":"领取时间","text":"今天 17:00 前"},
        {"role":"input","id":"phone","label":"手机号"},
        {"role":"feedback","id":"msg","text":""},
        {"role":"action","id":"submit","label":"提交借用","cases":[
          {"label":"手机号为空：提醒填写","when":"=@phone == \"\"","feedback":{"id":"msg","text":"请填写手机号"}},
          {"label":"已填写：查看领取地点","else":true,"goto":"done"}
        ]}
      ]
    }},
    {"id":"done","name":"预约完成","composition":{
      "look":"paper","brand":"设备服务","title":"预约成功",
      "blocks":[
        {"role":"section","id":"pick","label":"领取地点","text":"综合楼 101，携带校园卡。"},
        {"role":"action","id":"back","label":"返回","style":"secondary","goto":"home"}
      ]
    }}
  ]
}
```

`look` 选 `paper`（暖白、绿）、`night`（深底、亮绿）或 `clear`（浅底、蓝）。不指定画布时为 402×874。角色：`lead` 和 `note` 放 `text`；`fact` 与 `section` 放 `label,text`；`input` 放 `label` 和可选 `value`；`feedback` 放初始 `text`（可空）；介绍、说明与反馈可加 `name` 指定 Axure 看到的元件名，和当前文案独立。`action` 放 `label` 和 `goto`，或按优先顺序放带业务名字的 `cases`，一支可以改本页反馈、跳页或两者都做。用 `native` + `node` 插入标准 RP/1 控件（`node.id` 必须与块相同）。每个 `id` 稳定，浏览器验证用 `pageId/blockId`。

调用 `generate_prototype({spec,output,verify:true,verifyEngine:"official",verifySteps})`。不要把自动生成、按钮能点、或截图差不多当作交接通过。另写验收步骤，至少覆盖空值、错误、正确、返回等真实路径。组合页面默认 `nativeHandoff:"strict"`，在临时 .rp 写好后读回交互：实际元件无名、多分支只用编号、条件只能读公式、动作落入临时引用的常见问题会退回。如需修改模式，`nativeHandoff` 是工具参数，不写进 `spec` 或 `source.json`。一般 RP/1 可显式开启 `nativeHandoff:"report"` 或 `"strict"`，复杂公式需要保留时不应硬说已经达到直白可接手的门槛。

这道门不判断视觉好不好，也不证明所有 Axure 交互都和真人一致。实际结果仍须在编辑器选控件，核对右侧能看到触发、条件及原生动作。

## 同一类对象，各有自己的表单和回执

目录＋对象专属条件表单＋对象专属回执，可以先冻结一份[目录需求计划](../benchmarks/native-handoff/frozen-catalog-plan.json)，再直接编译：

```sh
node scripts/compile-catalog-intent.mjs plan.json output.rp
```

计划中的每条数据独立生成一个带本条预约码的表单和一份回执。改一行地点会反映到目录、表单和回执三处，点错、留空和大小写不符都不跳页。页面和元件由稳定 ID 定位，重新排序不换 ID，也不复制任何现有 Axure 页面。右侧保留具名用例、原生比较、设置文本和打开链接。宽画布的目录自动改成同列清单，窄画布使用分段布局；不临时给每页写坐标。

可以在普通 `composition` 页面单独用 `collection`（每条含 `id,label,subtitle,detail,link`）和 `status`（含 `text`）。目录页加 `layout:"catalog"`，回执页加 `layout:"receipt"`。需要排版审阅图片时设置 `ZEE_INTENT_SHEETS=1`。无图模式仍做最终原生交接检查，两种模式输出相同类型的 Axure 文件，独立视觉验收都应从成品出发。

当前计划入口只保证这条流程类别；含支付、库存扣减、跨用户后台和权限决策的产品不能直接套用。

## 审核、分诊与交接队列

给 `composition` 的 `decisionQueue` 块一组有业务状态的记录，而不是自己排卡片：

```json
{"role":"decisionQueue","id":"queue","items":[
  {"id":"lights","label":"舞台灯","detail":"今日 15:00 前答复","status":"ready","action":"开始审核","link":"review"},
  {"id":"tents","label":"帐篷","detail":"等待补交保管人姓名","status":"blocked"},
  {"id":"booth","label":"展位桌椅","detail":"已通知明早领取","status":"done"}
]}
```

手机先展示可办项，再展示卡住和已结束的项；版心至少 800px 时，将等待和办结放到旁边，以便同时看清工作和阻碍。可办项可选填 `deadline` 和 `priority:"urgent"`；显式紧急项先显示且按钮更突出，其余同组保持计划顺序，不从文案或日期猜紧急程度。可办项必须提供动作和页目标；其他项不可带假按钮。`labels` 可覆盖 `ready`、`blocked`、`done`、`empty`，无待办时也会用结构化空态明确说明。每个可办项都生成单独命名的原生 Axure 按钮与打开链接动作，验收定位符为 `pageId/queueId_record_itemId_action`。只处理这份计划的固定快照，不会自动更新业务状态、持久化或判断权限。

见[完整审核原型](../examples/composition/review-desk.json)：打开两条申请之一，回放通过、缺材料报错、退回和无待办四类结果。单一画布按宽度选择横排或竖排，这不是实时自适应视图。

在记录指向的审批页加 `{"role":"decisionContext","id":"contextCard","page":"home","queue":"queue","item":"lights"}`，会自动带上同一条申请的名称、时限和已知信息。换页不会丢掉决定所需的资料；改一处定稿就能刷新两处。引用串到其他申请会拒绝生成。生成后的文字仍是普通 Axure 文字，可人工改，不是运行时绑定。`action.style:"quiet"` 适合「返回」一类导航，让它不与提交或退回争抢。

没有可办项的快照可写 `handoff`，将「没有待办」与交班说明合成一个醒目的提示，再展示未解除的阻碍和已办记录，而不是留下一个大空列。有可办记录时不得写交班提示。

如果交班页要显示原队列剩余的等待项和已办项，用 `{"role":"decisionHandoff","id":"episodes","page":"home","queue":"episodes","text":"留给下一班跟进。"}` 引用原队列，而不是抄数据。它在生成时忽略可办项，保留等待和办结；两页同样的版心下，桌面依然在同一边显示这些记录。它描述的是交班预览，不会在运行时读写状态。

原队列可加 `"presentation":"bands"`：可办事项占前方整行，等待和办结放在下方的固定栏位。交班后整行换成简短的空态说明，后两组使用相同栏位，不会在任务数归零时挤到一侧。

### 决定在先，只收这一条路径需要的资料

`decisionOutcomes` 接收 2–4 个 `options`，每个有 `id,label,goto`。不需要额外资料时，按钮直接打开结果页；需要原因或编号时，加 `requireText`：

```json
{"role":"decisionOutcomes","id":"decision","options":[
  {"id":"approve","label":"通过申请","goto":"approved"},
  {"id":"sendback","label":"退回补材料","goto":"returned","requireText":{
    "page":"returnReason","title":"补充退回原因","label":"需要补充的材料",
    "hint":"写给申请人，说明缺哪些材料。","missing":"请先写明要补什么，再退回申请。",
    "submit":"确认退回申请","cancel":"取消，返回审核"
  }}
]}
```

默认第一个为主动作，也可显式设 `style:"primary"` 或 `"secondary"`；同组只允许一个主动作。请声明自己的结果页，生成的表单页 ID 要唯一。每个需填资料的动作有自己的原生页、输入框、具名校验与取消按钮。决策页如果有一份 `decisionContext`，自动带到表单；不同选择不会共用输入框，也不靠公式控制显示。该能力只检查是否为空，不写入业务数据库，不自动把输入传播到结果页，也不判断权限。参见[先选再填的审核工程](../examples/composition/review-decisions.json)。

`composition.navigation:{"id":"back","label":"返回审核队列","goto":"home"}` 把辅助导航固定在页首，不与页面的主要决定混排。窄屏放在标题上边，版心够宽时与品牌同排。新生成的补资料页也把取消入口放在该位置，且明确写出所需字段是必填。若需要一进去就能用键盘填写，可以在 `requireText` 里写 `"focusOnDesktop":true`。生成的宽屏页面用具名的原生载入动作聚焦输入，窄屏页面不强制聚焦。

字段需要写长说明时，在 `requireText` 或普通 `input` 块中写 `"multiline":true`，生成 Axure 原生多行框。[播客质检范例](../examples/composition/podcast-quality-desk.json) 用单行收时间点、用多行收有问题的字幕。

涉及取舍而资料需要一直可见时，用 `composition.layout:"decision"`。宽屏把操作放左侧、资料放在固定右栏；由该页生成的补资料页沿用这个布局。可以为每个选项写 `description`，在点之前说明后果、需要补什么或由谁处理。窄屏仍按原顺序纵排；所有说明和按钮都是独立可编辑的原生元件。

可办记录有时含片长、物料、参考编号等需要扫描的信息，在同一条记录下加 `facts:[{"id":"runtime","label":"成片时长","text":"28:40"}]`（最多四个）。队列显示精简标签和值，决策和补资料页引用同一记录，显示成对、可分别编辑的原生元件；改定稿一处即可更新各页面。不要在 `detail` 里再抄这些值。
