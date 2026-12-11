# 旗舰发布页

品牌官网、产品发布和偏展示的产品页先写导演剧本。数据录入、业务列表和后台继续使用业务 `composition`。已有 RP/1 或明确选择低层构图时，可直接传 `spec` 或 `source`。

## 两拍创作

1. 调用 `generate_prototype({brief: "想给新做的硬件做个产品页"})`。发布页返回 `needs-storyboard`、四章起步结构和各槽位的比例。业务需求返回 `needs-business-source`。创作 Agent 根据原话写产品文案、画面和节点，替换剧本里的示意内容。用 `generate_prototype({director: "storyboard.json", cwd})` 单独校验剧本。
2. 调用 `generate_prototype({director: "storyboard.json", output: "launch.rp", cwd})`。工具备齐素材，编译为可编辑 RP9，再返回素材账本和完整 RP/1 源码。长渲染可用 `async:true` 后查询 `jobs`。用 `export_prototype` 生成 Axure 官方 HTML，再用 `verify_prototype` 和 `gui_roundtrip` 分别检查交互和编辑器往返。

剧本要求 4–6 章、唯一首屏、至少两次明暗切换，含首屏、Bento、材质细节与配色。每章写 `visualIntent`；至少一章有 `reveal`（`fade` 或 `rise`）。导航和首屏按钮必须指向实际章节，配色提供 2–4 个不同的产品图，`titleLines` 控制标题与说明的间距。三个 Bento 槽位可选用原生几何形状组成的 `icon: "wave"`，也可使用已有的 RP/1 图标。可从 [FIELD/01 剧本](../examples/flagship-director/storyboard.json) 开始。用 [Blender 场景脚本](../examples/flagship-director/model.py) 本地构建同款硬件的七个视角：

```shell
blender -b --python-exit-code 1 --python examples/flagship-director/model.py -- /path/to/project/field01.blend
```

剧本和 `field01.blend` 放在同一目录。剧本用路径传入时，素材路径以剧本目录为准；内联剧本以 `cwd` 为准。

| 槽位 | `ratio` 推荐值 | `safeSide` | 入位 |
| --- | --- | --- | --- |
| Hero | `[560,520]` | `left` | 全图等比进入右侧原生 ImageBox，背景独立全宽 |
| Bento 大图 | `[576,484]` | `bottom` | 焦点引导填充裁切，底部为独立标题与说明 |
| Bento 上、下图 | `[352,234]` | `bottom` | 同上，各用独立镜头 |
| 材质 | `[472,502]` | `left` | 焦点引导填充裁切，文字在图外 |
| 每个配色 | `[642,428]` | `left` | 焦点引导填充裁切，每张图进入独立原生面板状态 |

每个影像槽位填写唯一 `shot`、构图 `subject`、归一化像素焦点 `focus:{x,y}` 和 `source`。`bounds:[left,top,right,bottom]` 可声明必须保留的主体边界；首屏透明图可直接测出边界，非透明图需要显式提供。声明不可达的边界会返回错误。重复镜头 ID、重复来源、改名或转码后的近同画面、空白与近纯色素材都会被拦截。

- `source:{kind:"blender",path:"field01.blend",scene:"Hero"}` 按槽位比例渲染指定场景。Blender 不需要网络或 Key，`ZEE_BLENDER` 可指定本机程序。缓存按场景文件内容和目标尺寸匹配，`noCache:true` 可进行冷生成。
- `source:{kind:"image",path:"my-shot.webp"}` 直接取用本地 PNG/JPEG/WebP，可接已经生成或拍摄的资产。Blender 槽位可声明 `fallback:"my-shot.webp"`，无缓存且渲染无法执行时使用；缺图会给出具体槽位错误。
- 图像提供者目前都在本机工作。新产品可以先准备 3D 场景或本地影像，再由剧本驱动供给与编译。MCP 不会擅自请求外部生图服务。

## 原生构图与导出

低层 RP/1 继续支持 `composition.layout: "flagship"`。既有 Hero 的 `image` 仍可作全宽背景；图像已按安全比例准备时，`imagePlacement: "product"` 用独立 ImageBox 保留主体。章节背景全宽，内容在 1000 px 居中栏内。固定导航由原生动态面板生成，使用不透明背景遮挡正文。

独立 RP/1 动态面板可声明 `fullWidth: true` 与 `fixed: {horizontal: "center", vertical: "top"}`，状态 `backdrop` 可包含 `fill` 和 `src`。全宽影响背景，子元件依然保留源稿尺寸。形状支持线性/径向渐变、多色停靠点、共享半径的逐角圆角，以及叠加外阴影和内阴影。滚动入场由原生页面事件触发，视口判断保留为 Axure 表达式。

`export_prototype` 的 `webFonts` 接收形如 `{family:"Inter",src:"InterVariable.woff2",weight:[100,900]}` 的条目，本地字体随官方 HTML 输出携带。正文可通过 `fontSize`、`fontWeight`、`letterSpacing` 和 `lineHeight` 调整。

[RP/1 JSON Schema](../references/rp-language.schema.json)
