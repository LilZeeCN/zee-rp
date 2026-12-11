# 旗舰发布页

品牌官网、产品发布和偏展示的产品页先写导演剧本。数据录入、业务列表和后台继续使用业务 `composition`。既有 RP/1 或明确选择低层构图时，可直接传 `spec` 或 `source`。

## 两拍创作

1. 调用 `generate_prototype({brief})`。发布页返回 `needs-storyboard`，并先给出视觉基因和可替换的章节起点；业务需求返回 `needs-business-source`。创作 Agent 应先定 `theme`/`artDirection`，再按品牌和内容挑选 3–8 个章节，不要照抄起点。
2. 调用 `generate_prototype({director: "storyboard.json", output: "launch.rp", cwd})`。工具准备本地素材，编译可编辑 RP9，再返回素材账本和完整 RP/1 源码。长渲染可用 `async:true` 后查询 `jobs`。不带 `output` 时只校验剧本并返回每个镜头的帧尺寸和安全侧。用 `export_prototype` 生成 Axure 官方 HTML，再用 `verify_prototype` 和 `gui_roundtrip` 分别检查交互和编辑器往返。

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
