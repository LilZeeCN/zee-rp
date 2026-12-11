# 旗舰发布页

用 `generate_prototype` 生成原生 RP9 页面。将发布页的 `composition.layout` 设为 `flagship`，提供 `brand`、`title` 和按阅读顺序排列的 `blocks`。各章节的标题、按钮、动态面板和样式可在 Axure 编辑器修改。

| 章节 | 源码字段 |
| --- | --- |
| `hero` | `image`、标题、说明与可选 `cta` |
| `bento` | `tiles` 中的三张图，依次为左侧大图、右上与右下。各卡片可声明 `focus: {x, y}` |
| `detail` | `image`、文案与 `tone: "dark"` 或 `"light"` |
| `configurator` | 两至四项 `options`，每项包含 `id`、`label`、`image` |

设定导航项 `{label, target}` 后，链接会滚动到对应章节 ID。内容栏最大宽度为 1000 px，章节背景随浏览器宽度延展。Hero 取原生背景图的居中覆盖。普通 `image` 使用 `fit: "cover"` 时，可通过归一化 `focus` 坐标控制裁切。原图会按目标比例裁入原生 ImageBox。

在独立 RP/1 结构中，动态面板可声明 `fullWidth: true` 与 `fixed: {horizontal: "center", vertical: "top"}`。面板状态的 `backdrop` 可包含 `fill` 和 `src`。全宽影响面板背景，子元件的尺寸按源稿保留。导航的半透明覆盖由原生面板填色实现。

形状的 `gradient` 可声明线性或径向、多色停靠点与偏移。逐角圆角用 `radius` 加 `corners` 指定，Axure RP9 在启用的角上使用同一个半径。形状可以同时使用内阴影和外阴影。不透明表面可以叠加外阴影，Axure 以独立形状保留这些阴影。进入视口动效用章节的 `reveal: "fade"` 或 `"rise"`，也可以用页面级 `reveal: [{target, effect, offset, duration}]`。滚动触发由原生页面事件执行，视口判断以 Axure 表达式保存。

`export_prototype` 接收 `webFonts` 数组。把 Axure 文本使用的字体族填入 `family`，把本地字体文件或 HTTPS 字体地址填入 `src`。可变字体可写 `weight: [100, 900]`。本地字体随官方 HTML 输出目录一起携带。排印可通过 RP/1 文本的 `fontSize`、`fontWeight`、`letterSpacing`、`lineHeight` 指定。

[RP/1 JSON Schema](../references/rp-language.schema.json)
