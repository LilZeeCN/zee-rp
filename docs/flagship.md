# 旗舰发布页

展示页、后台和移动 App 从同一个入口启动。已有 RP/1 可以直接传 `source`、`rp1` 或 `spec` 重建，已有剧本可以继续传 `director`。

## 从任务到成品

1. 调用 `generate_prototype({brief})` 获取同一份设计决策模板。给每个关键页说明首屏任务、信息密度和顺序、主操作及导航、图片或图表的职能。比较两种结构，再选择一种并明确首屏主角。
2. 填写受众、字体和色板，给实际需要视觉内容的页面指定素材槽。用 `generate_prototype({design})` 检查缺项。完整示例见 `examples/real-cases/decisions.mjs`。
3. 用 `generate_prototype({design, director, output, cwd})` 生成展示页。业务与移动端用 `{design, spec, output, cwd}`。展示剧本按任务选择 3–8 个章节。耗时素材处理可以用 `async:true` 后查询 `jobs`。对 RP/1 原生图片，素材槽提供元件 ID、照片路径和焦点。对展示剧本，素材槽通过 `directorShot` 指向章节镜头。
4. 用 `gui_roundtrip` 在 RP9 保存并重开，取 `outputSha256`。用相同 `expectedRpSha256` 导出这一份 .rp，然后在 `verify_prototype` 中一并传入 `rp`、`html`、`engine:"official"` 和 `expectedRpSha256`。回放前后都核对原生文件与官方 HTML 的哈希。新图表可在 RP/1 JSON 中使用 `bar-chart`，通过 `categories`、`series`、`unit` 和 `maximum` 生成共享尺度的原生动态面板。

新版实用页使用 `design.version: 2`。在 `spec.pages[].designRegions` 声明区域内容，在每套决策方案的 `regions` 提供区域顺序和矩形。编译器按选中的方案生成原生区域布局，再把元件上的 `$ui.palette.*`、`$ui.surface.*`、`$ui.density.*` 与 `$ui.typography.*` 解析为实际属性。页面决策可用 `actionWeights` 按按钮 ID 指定 `primary`、`secondary`、`plain` 等操作权重。可以用 `button.icon` 或 `{type:"icon", vector:true, icon:"search"}` 输出可编辑的原生矢量形状。官方预览支持用 `verticalCenter`、`inkGap`、`vectorRendered` 和 `assetLoaded` 检查实际渲染。

## 视觉基因

`theme` 可以是预设名：`cold-white`（冷白软件）、`deep-space`（深空科技）、`editorial`（高对比编辑）或 `warm-hardware`（旧剧本默认）。也可以用 `{preset, ...tokens}` 覆盖任意已声明的 token。`artDirection` 是 `theme` 的同义写法，两者只能选一个。

```json
{"preset":"cold-white","lightBackground":"#FFFFFF","lightText":"#17233B","accent":"#214DE8","navStyle":"text","buttonRadius":8,"heroSize":76,"heroTracking":-3.2}
```

| 用途 | 可覆盖 token |
| --- | --- |
| 浅色面 | `lightBackground`、`lightText`、`lightMuted`、`lightSurface`、`lightBorder` |
| 深色面 | `darkBackground`、`darkText`、`darkMuted`、`darkSurface`、`darkBorder` |
| 强调与按钮 | `accent`、`accentText`、`lightButton`、`buttonStyle: solid/outline/surface`、`buttonRadius` |
| 固定顶栏 | `navBackground`、`navText`、`navButton`、`navBorder`、`navStyle: text/outline/pill` |
| 尺度与排印 | `cardRadius`、`imageRadius`、`heroSize`、`headingSize`、`bodySize`、`tracking`、`heroTracking`；字体用剧本的 `displayFont` |
| 叠图标题 | `overlayStart`、`overlayEnd`、`overlayText`、`overlayMuted` |

常规颜色使用不透明 `#RRGGBB`；只有蒙版两端可以使用 `#RRGGBBAA`。完整默认值和数值范围见[视觉与槽位契约](../scripts/flagship-design.json)。

## 章节与构图

每个剧本可写 3–8 章；首章可以是 `hero`，也可以直接从 `statement`、`metrics` 或其他角色开始。每章写 `visualIntent`，滚动章节可选 `reveal: fade/rise`。内置角色与变体如下：

- `hero`：`split-left`、`split-right`、`centered`、`editorial`；支持浅色或深色首屏。
- `bento`：`left-large`、`right-large`、`two-wide`、`three-across`、`asymmetric`；`treatment: surface` 使用浅色排版卡片，`overlay` 才使用图片蒙版。
- `detail`：`imageSide: left/right`，`spacing: compact|standard|airy`。
- `statement` / `metrics`：排印宣言和指标墙，不要求图片。
- `showcase` / `tabs`：多工作流或多场景动态面板，使用 `options`，不绑定硬件配色器。
- `comparison` / `tiers`：方案对比卡，使用 `tiers`、`items`、`featured`。
- `configurator`：保留给确实需要产品视图切换的旧硬件故事。

每个素材填写唯一 `shot`、构图 `subject`、`ratio: [w,h]`、`safeSide`、归一化的 `focus: {x,y}` 和 `source`。以下是导演页 1000px 栏的默认槽位；也可从 `{brief}` 返回的 `choices` 读取各变体的数据。

| 槽位 | 比例和文字安全侧 |
| --- | --- |
| Hero 两种分栏 | `560:520`；左文 `left`、右文 `right`。完整主体等比进入独立原生 ImageBox。 |
| Hero 居中 | `944:416`，`none`；文字在舞台外。 |
| Hero 编辑风 | `1920:820`；默认 `center`，也可指定 `left/right/top/bottom/none`。全宽背景由 Axure 居中铺满，需检查 1024px 的取景。 |
| Bento | 比例随网格；`overlay` 留底部 `bottom`，`surface` 留图外标题区，影像用 `none`（也可不用影像）。 |
| Detail | 宽 472，高 402 / 502 / 558；留白宽度决定取景高度；安全侧在图的对边。 |
| Showcase / Tabs | `944:416`，`none`；按钮和说明均为原生元件。 |
| Configurator | `642:428`，`left`；视图仍在独立面板状态中。 |

`bounds: [left,top,right,bottom]` 可声明必须保留的主体边界；导演分栏 Hero 要用透明轮廓或显式边界。覆盖裁切使用安全侧和焦点计算取景，并拒绝无法容纳的边界。去重同时检查镜头 ID、来源和归一化图像，改名或转码的近同镜头也会被拦截。安全侧是构图指示，文字对比度还需看导出截图。

`source:{kind:"image",path:"shot.webp"}` 读取本地 PNG/JPEG/WebP。`source:{kind:"blender",path:"model.blend",scene:"Hero",fallback:"shot.webp"}` 按帧比例本地渲染，并可使用本地图备用。路径相对于剧本文件（内联时相对于 `cwd`）；`ZEE_BLENDER` 可指定 Blender 程序，`noCache:true` 跑冷生成。旧硬件流程仍可从 [FIELD/01 剧本](../examples/flagship-director/storyboard.json) 和 [场景脚本](../examples/flagship-director/model.py) 开始。

## 原生构图与验收

低层 RP/1 继续支持 `composition.layout: "flagship"`。章节背景全宽，内容在 1000px 居中栏内；固定导航始终使用不透明背景遮挡正文。动态面板、滚动入场、舞台切换和按钮路由均落成可编辑原生元件。也可直接在任意 RP/1 页面组合 `fullWidth`、`fixed`、状态 `backdrop`、`scroll-to`、`set-panel-state` 和页面 `reveal`；不需要套用旗舰构图。官方导出支持 `webFonts` 携带授权的本地字体。验收时必须把结构、浏览器加载、交互回放和 RP9 编辑器保存/重开分开记录；三档视口使用 1024、1440、1920px，并检查无横向裁切和固定顶栏防透字。

[RP/1 JSON Schema](../references/rp-language.schema.json)
