---
name: zee-rp
description: Reconstruct screenshots as editable Axure layouts, compile RP/1 specifications into native prototypes, and inspect or edit RP9/RP11 files using CLI or MCP.
---

# zee-rp（RP/1 零手算原型创作与原生编辑）

> **能力边界与入口路由表**：
> - **标准/高交互原生原型（表单、状态联动、有界拖拽/碰撞、手势轮播）** → 用 RP/1 `generate_prototype({ rp1: "...", output: "app.rp", verify: true, verifyEngine: "auto", virtualClock: true, includeStoryboard: true })`（**零 JSON 直传缩进源码 + 无需先调写文件工具 + 一步官方 HTML 或跨平台 `studio-html` Chrome 真机自验**） + `revise_prototype`。
> - **接管任意网页 / HTML / 存量 `.rp`** → 直接将本地 `.html` 或 `http(s)://` URL 传给 `studio_open_project({ projectDir, sourcePath: "page.html" })` 或 `generate_prototype({ source: "page.html", output: "app.rp" })`，内置无头 Chrome 自动抽取 DOM/样式/表单/图片为可编辑原型；收到存量 `.rp` 可直接传 `studio_open_project({ sourcePath: "legacy.rp" })` 导入画布，或用 `sync_prototype({ mode: "decompile", rp: "legacy.rp", outSource: "legacy.rp1", output: "legacy-editable.rp" })` 反编译为 `.rp1` + `.baseline.json`。
> - **自由画布设计探索、视觉自愈与像素级打磨** → 用 `studio_open_project({ projectDir, cwd, rp1? })` → `studio_stage` → `studio_command` → `studio_design(action:"fix_plan", apply:true, baseRevision)`（一步验证并原子落盘修复）/ `studio_design(action:"review")` → `studio_export({ format: "rp1" | "rp", verify: true })`（支持反向吐出干净 `.rp1` 源码或导出 `.rp` 并直接跑真机行为验证）。
> - **截图 1:1 转可编辑 `.rp` + `.rp1`** → `generate_from_image({ image, output, emitRp1: true, preview: true })`（`emitRp1` 同步保留可编辑 `.rp1`，`preview:true` 优先走无弹窗本机官方 HTML + 无头 Chrome 差分）。
> - **存量 `.rp` 直接补多组交互（需保留源工程外额外动作）** → 用 `axure_open` → `rp_command({ command: "add-interaction", params: { items: [...] } })`（自动读 `.baseline.json` 解析逻辑 ID）→ `axure_save({ as, cleanup: true })`。
> - **原生 .rp 基础设施（语义 Diff、损坏抢救、RP11→RP9 降级、.rplib 编译、离线检视与格式规范）** → 通过 `rp_command({ command: "diff-rp" | "repair-rp" | "downgrade-rp" | "build-library", params })` 或 CLI `zee-rp <cmd>` 调用；纯前端 4 模式零依赖工作台（支持浏览器内抢救/降级/`.rplib`）打开 [tools/rp-inspector/index.html](tools/rp-inspector/index.html)，底层结构参考 [rp-format-spec.md](docs/rp-format-spec.md)。
> - **省上下文启动**：`node bin/mcp.mjs --profile=core` 仅暴露 16 个核心闭环工具（工具 Schema token 降低约 80%）；`--profile=studio` 含 17 个画布与浏览器验收工具；`--profile=author` 含 26 个创作+画布工具；默认 `--profile=full` 暴露收敛后的全部 30 个工具。

完整 RP/1 原生编译器支持 `input`（单行 TextBox）、`textarea` / `input multiline=true`（原生多行 TextArea，不支持 `maxLength`）、`radio`、`checkbox`、`combobox`（别名 `select` / `droplist`）与 `listbox`；均支持勾选、互斥组、选项初值、原生取值和重置；完整 RP/1 还支持 `styles={"hover":{...},"selected":{...},"disabled":{...},"focused":{...}}` 写入原生状态样式。动作支持 `set-check`、普通元件 `set-selected`、下拉/列表 `set-option`（均支持 `"toggle"`），详情与完整四页例子见 [原生表单](references/native-forms.md)。

## MCP 创作与交付

**一句话从零设计，且目标是高完成度**：用[设计导演实验流程](docs/design-director.md)。先拆开任务事实和视觉创意，给不同构图公平竞争的机会；用户不必补写长简报。已有设计和复刻无需重选。

从空白做多步业务原型时，优先用 [RP/1 状态图绑定](examples/bound-flows/README.md) 把业务流程写一次，画面和交互分开。生成器负责原生状态、条件、跳页和可运行的验证路径。保持视觉自由；用另外写的真实任务和预期结果验收可用性。

**交付给人继续改的 Axure 工程**：默认给关键页面、输入框、动作触发元件写业务名；用 RP/1 JSON 的分支 `label` 写清条件和结果。优先使用原生控件、条件和动作，让维护者从发生交互的控件就能找到逻辑。验证时打开 .rp，看右侧交互，分别记录原生编辑器保存重开和官方预览结果。没有验证过人手改动的类型不要一并承诺。[最小完整示例](examples/handoff/README.md)。

用 `prototype_recipe` 找可执行的范例。同步生成时传 `includeImage:true`，可在 MCP 回包中直接检查页面总览。交付浏览器原型时沿 `nextActions` 调用 `export_prototype`，再用 `verify_prototype` 在零依赖无头 Chrome 中直接点击、滑动、拖动并断言状态与坐标（或打开官方播放器手工验证）。同步轮播指示器、有界滑块拼图吸附和手势范例可从 `carousel-slider-captcha` 或 `native-gestures` 起步。见 [MCP 工作流](references/mcp-prototype.md)。

## Studio 新作品：先设计，再看图改稿

新稿可用 `studio_stage({stage:"planning",intent,platform,target:{pageId},brief})` 一次取得版本绑定目标、适合任务的完整参考和下一步；局部改字使用 `stage:"edit"` 与版本绑定的明确目标。设计决定通过普通命令 `recordDesignDecision` 与改稿一起持久化，保留反馈来源及过期/冲突状态。详见 [阶段创作与设计决定](docs/studio-stages.md)。

自由画布的新阶段上下文提供[设计工艺与候选理由](docs/studio-craft.md)。[命名版本](docs/studio-versions.md)支持恢复前看差异与可撤销恢复；[长操作](docs/studio-operations.md)可在原候选/素材/导出入口传async/requestKey/baseRevision，断连后用studio_operations核对或取消。取消请求不等于已停，结果过期不提供当前稿提交建议。普通改属性不能修改id/type或内部源控制标记；创建节点仍需稳定ID（纯装饰 `divider`/`spacer` 可省略 `#id`）。

自由画布从 `studio_describe({topic:"workflow"})` 或 `{topic:"rp1"}` 开始，不必为画布创作通读下方完整原生 RP/1 参考。`studio_command` 接受 `rp1` 节点片段与 `sourceMode:"insert"|"update"`（支持可选内联 `vars:`/`tokens:` 头部、`panel` `tabs=[...]` 与 `:state`、`repeater` `:template` 与 `data=`、`parentId:"panelId:stateId"` 直接向指定面板状态写入、一等原生表单控件与全部内置宏），并支持批处理步引用：命令带顶层 `as:"名字"` 命名产出，后续命令任意字段写 `{"$ref":"名字"}` 引用（整批一个 undo 步）：插入子树或只更新显式字段（含 `:state`/`:template` 增量合并），保留未写出的内容与交互，复用同一版本、幂等和撤销事务。精确语法、支持范围和示例按需发现。

改稿前 `studio_inspect({view:"nodes"})` 默认给8项可操作节点：`target` 指出源节点/实例覆盖/宏参数，`layoutContext` 说明父布局与 padding；使用 `role/within/fields` 精确查询，`cursor` 绑定当前版本。命令字段用 `studio_describe({topic:"command",name:"editNodes"})` 查一个契约。学习、任务、图文及 mobile/web 题材可通过 `studio_stage({intent,platform,guideId?})` 取得原创配方；配方是创作材料，不是用户审美认可。回包未确认的写入不会自动重发，先读当前版本与实际内容。当前调用说明见 [AI与RP/1创作](docs/studio-ai-authoring.md)。
- 节点/字段/消费面与行模板边界：[节点能力说明](docs/studio-node-capabilities.md)。

自由构图探索可用 `studio_design({action:"explore",pageId,baseRevision,candidates,states})`：提交1–4套 AI 自写命令，在隔离工程中真实点击并返回最多3态联系图，实际看图后用选稿的 `applyWith` 提交。默认保留内容与交互、源稿不变；仅初始态做像素检查。`studio_stage` 的 `authoring` 返回节点、事件与验收签名。交互统一 `on.click`（兼容 onClick），隐藏父容器会隐藏后代；验收统一 `action/expect`，未知字段或零断言明确失败。完整可复制调用见 [自由构图与多状态预演](docs/studio-candidates-20261027.md)。

自由画布已支持关系与批量改稿：`studio_command` 的 `editNodes` 可按 role/type/文字/容器/ID 集合选择节点，执行 set、move、align、place、distribute；支持同事务 token 绑定和撤销。常规样式优先使用 token 与语义 role，重复内容优先考虑已有组件和动态状态。改稿前记录一次 `studio_design(action:"review")`，改稿后传 `compareWithReviewId` 可一次取得前后真实图片、变更图层和指标变化。编辑器顶栏也有「对照」入口。完整命令示例与边界见 [关系编辑与画面对照](docs/studio-editing-20261027.md)。

Studio 的完整用法见 [AI 创作流程](docs/studio-design-workflow.md)。2026-11-14 第二轮收敛后，MCP 默认 `--profile=full` 共 **30 个**工具：**13 个** `studio_*` 工具（`open_project`/`describe`/`command`/`inspect`/`screenshot`/`export`/`history`/`stage`/`design`/`scenario`/`media`/`merge`/`operations`）、**10 个** RP/1 创作/官方导出/Chrome 验收与统一诊断工具（`prototype_recipe`/`generate_prototype`/`revise_prototype`/`sync_prototype`/`diagnose_prototype`/`export_prototype`/`verify_prototype`/`preview_prototype`/`runtime_info`/`generate_from_image`）、**5 个**原生 `.rp` 会话与统一调度工具（`axure_open`/`axure_save`/`rp_inspect`/`rp_patch`/`rp_command`）以及 **2 个**队列与 GUI 往返工具（`gui_roundtrip`/`jobs`）。`studio_describe` 的 `workflow`/`rp1`/`node` 返回交互指南、四消费面（`canvas`/`runtime`/`native`/`full-rp1`）值域、可执行三词例子与验证剧本；条件与属性错误写前拒绝，场景回包包含分支实际值。原生出口支持 `shadow` 预设与 CSS 单边边框自动转换、普通文字跨页更新及输入框旋转加载动作。精确边界见 [AI 与 RP/1 创作](docs/studio-ai-authoring.md)。开始创作时先检查当前连接：若没有 `studio_open_project`，重新连接指向本安装目录 `bin/mcp.mjs` 的 MCP，或用 `node bin/axure.mjs studio start --project /abs/project --source /abs/source.json` 启动画布；旧连接里的旧工具列表不能代表已安装程序。

1. 打开工程，调用 `studio_stage` 选择 `editorial`、`task` 或 `learning`，明确每页的用户任务、必备内容、主操作和状态。栖羽仅是用户认可的摄影内容型参考；设备与学习应用尚无用户认可标杆。
2. 先确定构图、字号角色、素材与文字留白，再用基础节点自由构建。现有三种探索模板是可选示例；不要把换色、替换标题当成完成设计。系统内容不得编造为默认示例条目。
3. 摄影用 `studio_media` 保留原图、来源、焦点和裁切配方；返回的 `registerCommand` 与图片节点改动一起送入 `studio_command`，用当前 `baseRevision` 和唯一 `idempotencyKey`。先比较图框与原图比例；主体超出保护区时调整配方。
4. 每次关键改稿后调用 `studio_design({action:"review",pageId,baseRevision})`，**实际查看返回的图片**。随后用同一版本的 `reviewId` 提交具体 `observations`：涉及哪些节点、哪里有问题、怎样改。提交命令后重新截图。过期记录不能用于评价新版本。
5. `findings` 只是机器检查，`agent-reviewed` 只是模型看图记录；不得把它们称为审美通过或用户认可。空态、无图、长文本、列表数量与连续操作分别验收，不支持的情况明确说明。
6. 最后验证真实业务流并导出 `.rp`。分开报告浏览器、原生结构、Axure 加载/预览、GUI 手工编辑及用户视觉认可；不可用截图替代可编辑成品。

Studio 开发版本的验收层级、真实浏览器/Axure操作与字体边界见 [Studio 验收说明](docs/studio-acceptance.md)。12个语义模板与已配置操作脚本的真实场景分别计数；缺少操作或不支持的断言不能记为通过。

已有全局自定义样式可用 `rp_inspect({ view: "styles" })` 查询、`rp_patch({ op: "rename-style" })` 级联改名、`rp_patch({ op: "rebind-style" })` 批量绑定。全局定义先在 Axure UI 创建并保存，不直接注入新 `StyleSheet.CustomStyles`；详见 [样式工作流](references/custom-styles.md)。

> ⚡ **零跳读声明**：本文件已包含日常原型创作、单图视觉联审与增量改稿所需的**全部 RP/1 语法、宏属性表、完整范例与 MCP 调用模板**。日常从零做原型与改稿**只需读完本文件即可直接动手**，无需再翻阅 `references/` 子文档或 `scripts/` 源码！

## 一、标准极速闭环（零 JSON 直出 → 单图联审 → 增量改稿 / 逆向接管）

1. **生成与一键真机自验（零 JSON、无需先调写文件工具）**：直接内联传零 JSON 缩进式 `rp1` 文本（或从 `prototype_recipe` 选范例），调用 MCP `generate_prototype`：
   ```json
   {"rp1": "rp/1 target=9 name=\"示例\"\npage #home name=\"首页\" device=iphone-17\n  ...", "output": "app.rp", "strictAudit": true, "verify": true, "includeStoryboard": true}
   ```
   - 自动在当前工作目录（`cwd`/`projectDir`）写齐 `app.rp` + 同名 `app.rp1` 源码 + `app.rp.baseline.json`；内联含 `verify:` 块且传 `verify:true` 时一步完成本机官方 HTML 导出与无头 Chrome 点击/滑动/拖动/`virtualClock` 断言及关键帧拼图回看。
   - 默认 `autoHeal: false`；显式传 `true` 时尝试自愈并记录回退详情；可用 `diagnose_prototype({ rp1: "..." })` 只读预检语法/自适应问题。
2. **单图全景视觉联审（1 次看图审完全局）**：
   - 传 `includeImage:true` 或直接用 `read_file` 读取返回结果 `contactSheet`（`pages-sheet.png` 全页面横向拼图）与 `statesSheet`（`states-sheet.png` 全动态面板状态拼图）。
3. **接管存量外部 `.rp`（反编译闭环）**：
   - 收到不含源码/基线的存量 `.rp` 时，先调用 `sync_prototype({ mode: "decompile", rp: "legacy.rp", outSource: "legacy.rp1", output: "legacy-editable.rp" })` 一键还原出可读缩进 `.rp1` + 共同基线，再进入下方 `revise_prototype` 或导入 `studio_open_project`。
4. **增量改稿（属性修改 + 结构级增删节点 + 跨面板深层定位）**：调用 MCP `revise_prototype`（保留原文件，输出新文件名或设 `"output": "auto"` 自动递增 `-v2.rp`）：
   ```json
   {
     "source": "app.rp1",
     "rp": "app.rp",
     "output": "app-v2.rp",
     "operations": [
       {"target": "home/hero", "property": "title", "value": "全新主标题"},
       {"target": "home/nested_btn", "property": "text", "value": "面板内深层节点直改"},
       {"op": "add", "path": "after:home/hero", "value": "list-item #item_new [fillxhug] tag=\"新增\" tagTone=\"brand\" title=\"结构级插入项\" subtitle=\"直接传 .rp1 片段\" rightBadge=\"待办\" rightTone=\"warning\" goto=\"detail\""},
       {"op": "remove", "path": "home/old_id"},
       {"path": "/palette/brand", "value": "#2563EB"}
     ]
   }
   ```
   - `target` 支持 `<page>/<id>` 直接跨动态面板状态唯一定位深层子节点，也支持完整路径 `<page>/<panel>/<state>/<id>`。
   - `op: "add"` 的 `path` 支持 `"after:<page>/<sibling_id>"`、`"before:<page>/<sibling_id>"` 或容器 `"<page>/<container_id>"`，`value` 直接传 `.rp1` 文本片段。
   - 耗时较长时传 `async: true`，立即返回任务句柄，用 `jobs({ action: "get", id })` 取 `result`；生成与改稿均支持，改稿可同时传 `dryRun: true`。成功改稿的预览、编译结果与报告位于 `<output>.assets/`，临时 `.revision-*` 自动删除。
   - 会话工具 `rp_inspect` / `rp_patch` 的 `target` 接受 `rp_inspect({ view: "locate" })` 返回的 `{record,id,container}` 对象或该对象的 JSON 文本。`rp_inspect({ view: "interactions" })` 读取统一的 `items` 分页列表（页面事件、顶层/嵌套元件、母版）；`offset` 是跳过条数，`returned` 是本次条数，按 `nextOffset` 继续。`contained` 仅列嵌套元件，为空不代表无交互；可用 `widget: "page/id"` 缩小范围。

---

## 二、RP/1 语法与全组件/宏属性速查表（零算高 `[fillxhug]` + 零 JSON 事件/验收）

- **尺寸铁律**：纵向容器、卡片、多行文本、动态面板、中继器一律写 **`[fillxhug]`**（宽铺满、高按内容自动测量；`panel` 自动取最高 `:state` 高度），按钮/输入框写 **`[fillx44]`** 或 **`[120x44]`**。节点 ID 前的 `#` 可写可省略。
- **属性边界与零静默丢参约定**：`fontSize` 范围为 `(0,120]`（含字号简写与 spans），`letterSpacing` 非负；`after` 必须引用同容器中的另一个节点，不存在会报 `E_REFERENCE`。未知属性、未知宏插槽名（`slots`）、`progress-bar` 同时声明 `percent` 与 `value`、以及对非 `enum` 字段声明 `filters: "auto"` 均返回 `E_PROPERTY` 错误，任何无法生效的声明或守卫（如 `wizard-card` 的 `nextWhen`）绝不静默丢弃。
- **设备画布**：页面声明 `device=iphone-17`（或顶层声明 `device="iphone-17"`）即可自动匹配 `402×874` 屏幕与 `442×914` 钛金属外壳，**推荐省略页面 `[WxH]`**。
- **合规设计令牌（`strictAudit: true` 零警告值）**：
  - 间距 `gap` / `padding`：`0, 4, 6, 8, 10, 12, 16, 20, 24, 28, 32, 40, 48`
  - 字号 `fontSize`：`11, 12, 13, 14, 15, 16, 18, 20, 22, 24, 28, 32, 36`
  - 圆角 `radius`：`0, 4, 6, 8, 10, 12, 14, 16, 20, 24, 28, 999`

| 类别 | 语法与全部核心属性（复制即用） |
| :--- | :--- |
| **顶层声明** | `rp/1 target=9 name="应用名" domain=mobile theme=mobile-hifi`<br>`palette:` 下缩进写 `$brand = "#10B981"`（内置令牌：`$bg, $surface, $surface-2, $border, $text, $muted, $brand, $brand-soft, $success, $warning, $error`）<br>`var done: number = 2` 或 `var note: text = "默认备注"` |
| **共享底栏** | 顶层写 `tab-bar:`，缩进写 `item home "首页"`（首参为目标 `page` 的 ID，次参为文案）。自动注入所有 `phone-shell` 页、高亮当前页并自动吸底固定（单页隐藏可在 `phone-shell` 加 `tabBar=false`）。 |
| **页面与外壳** | `page #home name="首页" device=iphone-17`<br>  `phone-shell #shell title="主标题" subtitle="副标题" gap=12 statusRight="5G 100%"` |
| **指标卡行 `stat-row`** | `stat-row #stats [fillxhug] gap=10 items=[{"label":"今日目标","value":"=var.done","sub":"已完成","color":"$brand"},{"label":"达标率","value":"85%","sub":"+5%","color":"$success"}]` |
| **列表项 `list-item`** | `list-item #row1 [fillxhug] tag="高频" tagTone="brand" title="主标题" subtitle="副标题说明" rightBadge="进行中" rightTone="success" goto="detail"`<br>（`tagTone` / `rightTone` 可选：`brand` \| `success` \| `warning` \| `error` \| `neutral`） |
| **内容卡 `card`** | **一行内联模式**：`card #hero [fillxhug] padding=16 gap=8 tag="置顶" tagTone="brand" title="卡片标题" subtitle="副标题" body="自动折行正文内容" rightBadge="必做" rightTone="warning" actionText="立即前往" goto="detail"`<br>**容器模式**：`card #box_card [fillxhug] padding=16 gap=10` 后缩进写任意子元件。 |
| **多态面板 `panel`** | `panel #view_panel [fillxhug] tabs=["清单视图","统计视图"]:` 后缩进写 `:state list` 与 `:state chart`。每个 `:state` 下**直接缩进写多个子元件**（无需包 `root` 容器）；`tabs=[...]` 自动在各态顶部生成对应高亮的分段切换栏。 |
| **进度条 `progress-bar`** | `progress-bar #prog [fillxhug] value={"variable":"done"} max=5 label="完成进度" showValue=true barHeight=8`（隐藏右侧数值设 `showValue=false`） |
| **基础元件** | - 单行/折行标签：`label #lbl [fillxhug] "静态文字或 '=表达式'" fontSize=14 fontWeight=600 color=$text`<br>- 多行正文：`paragraph #p [fillxhug] "长段落自动折行..." fontSize=14 lineHeight=22 color=$muted`<br>- 原生输入框/文本域：`input #inp [fillx44] value="初始文本" placeholder="请输入..."`；多行用 `textarea #notes [fillx96] value="" placeholder="多行说明"`（或 `input multiline=true`，不含 `maxLength`）<br>- 按钮：`button #btn [fillx44] "提交" variant=primary goto="detail"`（`variant` 可选：`primary`/`brand`、`secondary`、`outline`、`ghost`、`soft`、`danger`/`error`、`success`、`warning`；可直接加 `goto="页面ID"` 跳页）<br>- 布局盒：`box #row_box [fillxhug] layout=row gap=8 padding=12 radius=12 fill=$surface`（`layout` 可选 `column` \| `row` \| `grid`） |
| **零 JSON 事件、宏与 `verify:` 块** | 元件下缩进写 **`+onClick:` / `+onSwipeLeft:` / `+onDrag:` / `+onDragDrop:`**（同时兼容 `+onLoad:` / `+onStateChange:`；动作应挂在叶子控件或 `dynamic-panel` 上，不挂纯容器）：<br>- 改变量：`set $done = var.done + 1`<br>- 改文本：`set feedback = "已记：${@inp} (${text(var.done)})"`<br>- 切面板：`setPanelState view_panel to chart`（接受具体状态、`current`、`next` 和 `previous`；轮播支持 `next loop=true repeatInterval=3000 enterAnimation=slideLeft`）<br>- 跳页面 / 显隐：`goto detail`、`show tip`、`hide tip`<br>- 有界拖动：`move thumb drag-x within track` + `if @piece.x >= @target.x - 2`（**`@w.x` / `@w.y` 返回页面绝对坐标，非父容器相对坐标**）<br>- 命令式控制流：支持任意嵌套 `if / elif / else`（行尾可带或不带冒号 `:`）、同一事件内动作与条件**自由混排**、连续多条独立 `if`、分支内先改变量再嵌套 `if`，以及 `wait` 后接条件分支（4 档自动降级为原生 `IsNewIfGroup` / 分支锁 / 续体，零浪费且语义 100% 一致）<br>- 顶部内联行为断言块：`verify:` 下写 `click btn`、`fill inp "hi"`、`drag thumb dx=179 dy=0`、`swipe banner left distance=160 panelState=s2`、`advanceTime 3300`、`expect feedback text="..."`（搭配 `generate_prototype({ rp1, output, verify: true })`）。<br>**表达式速记**：读全局变量用 `var.变量名`，读同页输入框用 `@输入框ID`，模板插值用 `${...}`。 |

---

## 三、可直接复制改写的完整零 JSON 多页 `.rp1` 模板

```text
rp/1 target=9 name="极速原型模板" domain=mobile theme=mobile-hifi
palette:
  $brand = "#10B981"

var done: number = 2
var note: text = "晨间专注"

tab-bar:
  item home "今日"
  item detail "录入"

page #home name="今日总览" device=iphone-17
  phone-shell #shell title="今日计划" subtitle="零手算流式布局示范" gap=12
    stat-row #stats [fillxhug] gap=10 items=[{"label":"已完成","value":"=var.done","sub":"今日打卡","color":"$brand"},{"label":"专注主题","value":"=var.note","sub":"当前任务","color":"$success"}]
    progress-bar #prog [fillxhug] value={"variable":"done"} max=5 label="今日目标进度" showValue=true barHeight=8
    panel #main_panel [fillxhug] tabs=["待办清单","重点卡片"]:
      :state list
        list-item #item1 [fillxhug] tag="高频" tagTone="brand" title="核心概念主动回忆" subtitle="点击跳转录入页更新备注" rightBadge="进行中" rightTone="success" goto="detail"
        list-item #item2 [fillxhug] tag="复盘" tagTone="warning" title="错题归因整理" subtitle="整理今日 3 道易错题" rightBadge="待办" rightTone="neutral" goto="detail"
      :state focus
        card #focus_card [fillxhug] padding=16 gap=8 tag="必做" tagTone="brand" title="深度专注 25 分钟" subtitle="番茄工作法" body="关闭通知干扰，完成一次完整的高强度知识检索。" rightBadge="推荐" rightTone="success" actionText="去打卡" goto="detail"

page #detail name="打卡录入" device=iphone-17
  phone-shell #shell2 title="打卡与备注" subtitle="实时修改变量并跨页同步" gap=12
    card #form_card [fillxhug] padding=16 gap=12
      label #form_title [fillxhug] "更新当前专注主题" fontSize=16 fontWeight=600
      input #note_inp [fillx44] value="晚间复盘" placeholder="输入新的专注主题..."
      label #feedback [fillxhug] "='当前已打卡 ' + text(var.done) + ' 次，主题：' + var.note" fontSize=14 color=$muted
      button #save_btn [fillx44] "打卡 +1 并同步主题" variant=primary
        +onClick:
          set $done = var.done + 1
          set $note = @note_inp
          set feedback = "已更新！共 ${text(var.done)} 次，主题：${@note_inp}"

verify:
  click item1
  expect form_title text="更新当前专注主题"
  fill note_inp "冲刺复习"
  click save_btn
  expect feedback text="已更新！共 3 次，主题：冲刺复习"
```

---

## 四、其他场景与按需参考（日常 RP/1 创作无需查阅）

- **视觉细节**：单个 label 在 `align=center justify=center` 的 row/column 中默认居中（显式 align 优先）；`image.radius/opacity` 写入图片 Alpha。导航可用 `activeIndicator=underline|dot|none`、`activeVariant`、`justify`、`itemFlex`，或让 `phone-shell.tabBar` 接完整 box。`panel [fillxhug]` 取所有状态的最大高度；状态拼图标注 viewport/content 尺寸。RP/1 暂无 `fontFamily` 和独立 `previewInitial`；字体、位图光效、初始态和导航示例见 [视觉创作说明](references/visual-authoring.md)。

- **安全与证据原则**：切勿覆盖用户原始 `.rp`；默认允许任意本地工作目录自由读写（`AXURE_WRITE_ROOT` 仅作可选兜底，仅当显式设置 `AXURE_STRICT_WRITE_ROOT=1` 时启用严格目录白名单），红线受保护路径（`AXURE_PROTECTED_PATHS`）、系统受保护目录与技能源码目录始终禁止写入。汇报时区分结构校验、Axure 打开、离线预览、GUI 编辑与保存重开。
- **按需扩展文档（仅在对应特殊任务时读取）**：
  - 任意 HTML/URL 一键转可编辑 `.rp1` / Studio / `.rp`：`studio_open_project` / `generate_prototype` → [html-workflow.md](references/html-workflow.md)
  - 截图 1:1 转可编辑 `.rp` + `.rp1`：`generate_from_image({image, output, emitRp1, scale, replace, preview})` → [screenshot-workflow.md](references/screenshot-workflow.md)
  - 已有 `.rp` 检查/会话改名改字/三方同步：`rp_inspect` / `rp_patch` / `rp_command` / `sync_prototype` → [mcp-prototype.md](references/mcp-prototype.md)
  - 浏览器真实预览点击校验与深度诊断：`verify_prototype` / `diagnose_prototype` / `runtime_info` → [authoring-workflow.md](references/authoring-workflow.md)
  - 手机壳几何细节与最小示例 → [mobile-layout.md](references/mobile-layout.md)、[mobile-layout.rp1](examples/rp-language/mobile-layout.rp1)
  - 完整高阶语言手册（Repeater 增删改查/规则/母版）、能力表、HTML 重建与安装说明 → [rp-language.md](references/rp-language.md)、[capabilities.md](references/capabilities.md)、[html-workflow.md](references/html-workflow.md)、[README.zh-CN.md](README.zh-CN.md)

### 定位与能力查询

用 `pageId/nodeId` 指定源码元件，用原生 GUID 或 `{record,id}` 定位原生对象。外部 HTML 支持以 Axure DOM `data-label` 中的元件名称定位。完整术语和参数见 [MCP 原型指南](references/mcp-prototype.md) 和 [编译器版本词表](references/versioned-capabilities.md)。
