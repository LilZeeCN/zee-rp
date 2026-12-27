<div align="center">

<img src="assets/readme/cover.svg" alt="zee-rp · Make room for ideas. AI-native canvas. Editable Axure output." width="100%">

# 给 AI 一张自由画布。<br>把设计带回 Axure。

**用 RP/1 写下设计，让 AI 起稿、你来精修，交付可继续编辑的 `.rp`。**

[开始使用](#quickstart)　·　[自由画布](#studio)　·　[RP/1](#rp1)　·　[在线工作台](https://lilzeecn.github.io/zee-rp/)　·　[Windows 反馈](#windows-feedback)　·　[English](README.en.md)

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red?style=flat-square&labelColor=202825)](LICENSE) [![Checks](https://img.shields.io/github/actions/workflow/status/LilZeeCN/zee-rp/test.yml?branch=main&style=flat-square&label=checks&labelColor=202825&color=637E51)](https://github.com/LilZeeCN/zee-rp/actions) [![Web Workbench](https://img.shields.io/badge/web_workbench-live-38BDF8?style=flat-square&labelColor=202825)](https://lilzeecn.github.io/zee-rp/)

</div>

<a id="film"></a>

<p align="center"><b>REVERSE</b>　·　zee-rp 宣传片　·　01:30　·　建议开启声音</p>

https://github.com/user-attachments/assets/91c9e342-c363-475c-888b-5cda767c337e

<br>

<img src="assets/readme/showcase.png" alt="栖羽 QIYU：由 zee-rp 生成的探索首页、鸟种详情和观鸟手记，完整案例共九页" width="100%">

<p align="center"><b>栖羽 / QIYU</b>　从探索、鸟种详情，到留下自己的观鸟手记。</p>
<p align="center"><sub>9 页原生原型示例 · 文字、按钮与输入保留为独立元件 · 识别与统计使用演示数据 · <a href="assets/readme/README.md">素材与案例说明</a></sub></p>

<br>

<a id="studio"></a>

## 01　在画布里，把设计推敲到位。

Studio 是一块 AI 和人都能编辑的自由画布。让 Agent 搭好第一版，再直接点选、改字、调整布局；也可以把局部交还 AI，继续探索另一种构图。

默认保留经典 DOM 画布。在顶部点击 **Rust V2（试用）** 或给同一本机 Studio URL 加上 `?renderer=rust`，即可试用 Rust/WASM 画布；可随时通过 **经典画布** 或 `?renderer=dom` 返回同一工程。V2 尚未完整支持富文本分段样式、多色渐变、部分对齐、矢量控制点及布尔编辑、版本管理界面；需要这些能力时请使用经典画布。可选 native headless 由锁定 Rust 源码构建，详见 [Rust 画布构建说明](studio-rs/README.md)。

在 Chrome 按 `C` 点选、框选或按 Shift 拖出箭头，写下意见。按 `⌘ Enter` 直接交给本机 Codex，也可以点「仅保存」交给原对话。对比候选后再采纳，一次撤销即可还原。[画布批注与 Codex 使用说明](docs/studio-annotations.md)

<img src="assets/readme/studio.png" alt="真实 Studio 界面：另一版栖羽设计、独立图层、文字选择框与可编辑的位置尺寸属性" width="100%">

**AI 起稿。** RP/1 或命令创作，按图层、语义和范围查询，局部改稿。<br>
**人来精修。** 双击改字、Shift 框选、Option / Alt 悬停测距，撤销重做。<br>
**一起验证。** 查看真实截图、运行交互场景，再交付原型。

<br>

<a id="rp1"></a>

## 02　设计意图，有自己的源码。

**RP/1** 把页面、布局、组件、变量和交互写在一起。AI 改动有明确目标，设计也能保留结构、版本和继续迭代的起点。

```text
rp/1 target=9 name="原型" domain=web
page #home
  button #continue "继续" goto="details"
page #details
  label #status "已进入详情"
```

从一个页面到完整流程，`revise_prototype` 继续改稿；已有原生修改也能在支持范围内合并回源码。

[RP/1 Schema](references/rp-language.schema.json)

<br>

## 03　交到 Axure，仍然握得住设计。

生成原生 **`.rp`**，在 Axure 中继续修改支持的文字、控件和布局。页面、变量、动态面板与跳转可以一起交付，源稿、预览和检查报告也一并保留。

| 从哪里继续 | 可以做什么 |
| :--- | :--- |
| **Studio** | 和 AI 共用设计文档、事务、原子 `fix_plan(apply:true)` 自愈与撤销历史 |
| **Axure** | 打开原生 `.rp`，或反编译已有 `.rp` 进 Studio，再 `studio_export(format:"rp1")` 导出源码 |
| **二进制工程链** | `diff-rp`（GUID 对齐对比）、`repair-rp`（损坏抢救）、`downgrade-rp`（RP11→RP9 降级）、`build-library`（`.rplib` 编译）、[在线工作台](https://lilzeecn.github.io/zee-rp/)（[离线单文件版](tools/rp-inspector/index.html)）、[格式不变量测试](test/rp-format-invariants-check.mjs) 与 `native-check --compile` |
| **浏览器** | 运行拖拽/滑动/定时切态预览；免装 Axure 即可用 `verify_prototype(engine:"studio-html")` 在 Chromium 验证离线行为 |
| **原创设计** | [先冻结自由 HTML 构图，再映射为可编辑 Axure](docs/html-native-design.md) 是新设计默认入口；数据、状态按需绑定真原生能力。已有工程保持原生局部编辑。 |
| **网页 / 截图** | 直接传本地 `.html` 或 `http(s)://` URL 给 `studio_open_project` / `generate_prototype`，一步提取排版与表单进画布 |

单独打开原生 `.rp` 时，Studio 按原生绘制顺序还原支持的控件、分组、坐标、样式以及内嵌 PNG/JPEG。原件不覆盖。复杂矢量、母版、中继器或无法读取的行为会在 `importCompatibility.nativeLayout` 中列出，不能当作无损往返；有原始 RP/1 或 Studio 工程包时优先继续使用源码。

离线验证会报告预览来源。原生文件修改后，使用当前 `.rp` 导入预览，不使用旧源码来证明改稿通过。离线预览不等于 Axure 官方预览，部分图片、原生控件或行为可能无法还原。

[函数真源](scripts/rplang/functions.json)　↗　[40 秒流程动画](https://github.com/LilZeeCN/zee-rp/releases/download/v0.2.1/zee-rp-zhixu-1080p60.mp4)

<br>

<a id="quickstart"></a>

## 开始使用

准备 **Node.js 20+** 和 **Python 3.10+**。空白工程和基础 RP/1 布局可直接离线生成。

安装或更新 MCP 推荐使用 **Node.js 22 或 24**（`@modelcontextprotocol/server` v2 要求 Node.js 20+）。仍使用 Node.js 18 的用户应先升级 Node.js，再更新本项目；否则请继续使用此前已支持 Node.js 18 的版本。

### 已有原型哪里不对？直接点给 AI 看

用 `zee-rp preview-issue record <文件.rp>` 打开本地 Axure 官方预览，录下点击路径、写一句问题，再复制给 AI。也能把同一段操作重放在改稿副本上。

要验证改动确实有效，可以用 `zee-rp preview-compare 原始.rp 录制.json 改稿.rp --checks 断言.json`。断言是 `expect` 步骤数组；`hitTarget` 检查官方预览中控件的点击位置有没有被挡住。只有同一操作下改前复现、改后通过指定断言，报告才标记为已验证。

官方复选框/单选框的 `nativeGeometry`（匹配 .rp 原生控件的宽高）、`domWidth/domHeight`（导出 DOM 外框，浏览器 CSS 像素）和 `renderedGlyph`（实际图标宽高，CSS 像素）可能不同。`hitProbe: "glyph-center"` 表示 `hitTarget` 检查图标中心，并不保证整个外框都能触发勾选。

旧工程打开正常、按 F5 却报错时，可先运行 `zee-rp repair-rp 旧工程.rp 修复副本.rp --json`。结构完整时，`preview-defaults` 表示只补齐了空的 HTML 预览配置，`unchanged` 表示原样复制。损坏文件走 `salvage` 重建，请检查丢弃清单。MCP 的 `axure_open` 会自动在工作副本补齐空配置，用 `axure_save` 另存到新路径后再用 Axure 预览。原文件保持不变。

### 一条命令安装（直接来自 GitHub）

```sh
npx -y github:LilZeeCN/zee-rp doctor                 # 不克隆仓库，先自检 Node / Python / Chrome / 模板
npm i -g github:LilZeeCN/zee-rp                      # 或安装命令行：之后直接用 zee-rp
zee-rp doctor                                        # 自检 Node / Python / Chrome / 模板就绪状态
```

要安装稳定版，可在 [最新 GitHub Release](https://github.com/LilZeeCN/zee-rp/releases/latest) 下载 `.tgz`，再用 `npm install -g` 安装该文件；同一页也提供离线 Inspector。上面的 GitHub 安装命令默认跟随 `main`。

Python 依赖只需装一次：`python3 -m pip install pillow numpy jsonschema`（截图重建另需 SciPy）。如需固定版本，从 [Releases](https://github.com/LilZeeCN/zee-rp/releases) 选择标签，替换 `github:LilZeeCN/zee-rp#<tag>` 中的 `<tag>`。升级后请重连 MCP，用 `runtime_info` 确认实际运行版本。

Linux 上生成含中文的原型需要系统安装真实 CJK 字体。Debian / Ubuntu 可运行 `sudo apt-get install fonts-noto-cjk`；缺字会有诊断，不会把方框当成文字。

### macOS

```sh
git clone https://github.com/LilZeeCN/zee-rp.git
cd zee-rp
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
npm ci
npm run doctor   # 3 秒自检 Node / Python / Chrome / 模板就绪状态
```

### Windows 支持

<a id="windows-feedback"></a>

> **在 Windows 上用 zee-rp？欢迎来报问题。** 安装卡住、MCP 连不上、Axure 打不开 `.rp`，或者偶尔出错，都可以在 [Windows 反馈征集帖](https://github.com/LilZeeCN/zee-rp/issues/8)留言。能稳定复现的问题，欢迎[单独开 Issue](https://github.com/LilZeeCN/zee-rp/issues/new)；有修复也欢迎[提 PR](https://github.com/LilZeeCN/zee-rp/pulls)，注明在哪个 Windows 环境验证过。
原生 `.rp` 的读取、写入和生成可以在 Windows 上运行（Node 20+ / Python 3.10+）。

用 Node.js 24 和 Python 3.12 可以复用桌面 CI 的环境。在 PowerShell 中安装。

```powershell
git clone https://github.com/LilZeeCN/zee-rp.git
cd zee-rp
py -3.12 -m venv .venv
$env:ZEE_PYTHON = (Resolve-Path .\.venv\Scripts\python.exe).Path
& $env:ZEE_PYTHON -m pip install pillow numpy jsonschema
npm.cmd ci
```

- 生成器可以直接合成 RP9 / RP11 空白工程。需要接入自备模板时，通过 `AXURE_BLANK_TEMPLATE_RP9` 或 `AXURE_BLANK_TEMPLATE_RP11` 指定。
- Axure 会在常见安装目录和盘符根目录的便携版中自动探测（`C:\AxureRP9.exe`、`D:\AxureRP9.exe`）；可用 `AXURE_APP_RP9` 覆盖，用 `AXURE_INSTALL_ROOT_RP9`（安装根目录）或 `AXURE_DEFAULT_SETTINGS_RP9`（直接路径）指向 `DefaultSettings`。
- 官方判据（`native-check`、`native-check --compile` 与 `export_prototype` 的官方 HTML 导出）在 Windows x64 上已验证于 Axure RP9 `9.0.0.3665`，与 macOS 共用同一份 C# 5 `Worker.cs`（在 Windows 上由自带的 .NET Framework x86 `csc.exe` 编译，不需要 .NET SDK）。校验同时绑定 `Client.dll` 与 `AxureRP9.exe` 的指纹；Windows 上支持该构建的 `probe`、`members`、`catalog`、`inspect`、`compare`、`export`（含自定义 `webFonts` 官方导出）与常驻 `daemon`，其它构建或 RP11 明确拒绝，仅内部调试命令 `create`/`pair` 暂未支持。`doctor --json` 的 `checks.axureHost.nativeReady`、`capabilities.officialAxureExport` 与 `runtime_info.host.officialHtml.platformSupported` 均以实际验证结果为准。
- 多路径环境变量在 Windows 上用 `;` 分隔（`AXURE_PROTECTED_PATHS`、`AXURE_WRITE_ROOT`）。
- RP/1 默认使用原生后端。用旧规格调用 `build-rp` 或 `generate` 时需传 `--backend native`。GUI 后端、macOS 菜单自动化与 `tools/rp9_place.py` 仅支持 macOS。`axvg paste` 会把负载写入 Windows 剪贴板，在 Axure 中按 Ctrl+V 粘贴。
- 截图重建需额外安装 SciPy。Windows 支持形状识别，文字需另行提供。OCR 使用 macOS 的 Apple Vision。
- Windows 和 macOS CI 都覆盖 RP/1 文件解析、编译和输出目录。验证完整的 MCP 生成，请运行 `npm.cmd run test:mcp-generate`。`test:backend` 还需要兼容的 `Training/RP9 Tour.rp`。生成空白动态面板时，如果内置教学工程没有 `Discount Panel`，会按工程顺序选取第一个无名面板的外壳。如果要从多个无名面板中复制已有状态内容，请通过 `AXURE_PANEL_TEMPLATE` 和 `AXURE_PANEL_TEMPLATE_NAME` 指定一个具名面板。

### 生成第一个 RP9 原型

直接运行生成命令，首次运行会按需合成空白工程。空白工程与基础 RP/1 布局可离线生成。需要克隆本机库元件或动态面板样本的构建仍需要对应的 Axure 资源。

内置合成工程包含 `Heading 1–6`、`Paragraph`、`Form Hint`、`Form Disabled`。在 Axure 的元件样式中即可选用。需要沿用某份工程的样式或 Word 规格文档配置时，通过 `AXURE_BLANK_TEMPLATE_RP9` 或 `AXURE_BLANK_TEMPLATE_RP11` 指定模板。

```sh
cat > my-source.rp1 <<'RP1'
rp/1 target=9 name="First prototype" domain=web
page #home
  label #status "Prototype"
RP1
node scripts/proto.mjs generate --spec my-source.rp1 --out-dir output/first --out-rp output/first.rp --backend native
```

用 Axure RP9 打开 `output/first.rp` 继续编辑。

### 发现并复用 Axure 元件库

```sh
zee-rp index-library /path/to/components.rplib
zee-rp index-library /path/to/components.rplib --folder 'Forms' --limit 10 --json
zee-rp clone-library-widget /path/to/components.rplib /path/to/project.rp /path/to/result.rp 'Button' 'Page 1' 'Primary action'
```

索引默认输出不超过 4 KB 的目录与数量摘要。用 `--folder` 按目录路径查找，用 `--limit` 限制列出的库项数量，用 `--json` 获取库项记录号、元件 ID、类名、尺寸和现有文字。需导出全库明细时，可单独传 `--json`。重名库项可用 `'#<record>'` 指定。库项里有多个元件时，用 `--source-widget '名称'` 或 `--source-widget '#<id>'` 选一个。整组内容或动态面板状态使用 `clone-library-page-content`。Agent 可通过 `rp_command` 调用相同命令。

<details>
<summary><b>连接你的 MCP 客户端</b> · 展开配置</summary>

不克隆仓库时，让 npx 直接从 GitHub 取包（`zee-rp-mcp` 与 `zee-rp mcp` 等价）：

```json
{
  "mcpServers": {
    "zee-rp": {
      "command": "npx",
      "args": ["-y", "github:LilZeeCN/zee-rp", "mcp"]
    }
  }
}
```

从源码运行时，将下面的绝对路径换成自己的安装目录和 Python 环境：

```json
{
  "mcpServers": {
    "zee-rp": {
      "command": "node",
      "args": ["/absolute/path/zee-rp/bin/mcp.mjs"],
      "env": {
        "ZEE_PYTHON": "/absolute/path/zee-rp/.venv/bin/python"
      }
    }
  }
}
```

上面是 macOS 路径示例。Windows 可用 `C:/work/zee-rp/bin/mcp.mjs`、`C:/work/zee-rp/.venv/Scripts/python.exe` 填写对应字段。Node 不在默认路径时，`command` 也使用绝对路径。安装更新后重新连接 MCP。

**同一会话按需调用 30 个工具**

默认 `author` 列出 18 个常用工具和 2 个入口。审图 `studio_design`、真实指针验收 `studio_scenario` 和原生检查 `rp_inspect` 可直接使用。其余 12 个工具可随时调用，无需切换档位或重启。客户端只需缓存首次 `tools/list` 的结果。

- `discover_tools({})` 返回 30 个工具的名称、用途和 `direct` 标识。用 `discover_tools({intent:"读取并修改已有 RP 的文字"})` 检索最多 3 个候选。
- `discover_tools({name:"rp_patch"})` 返回与 `full` 一致的公开参数定义和示例。直接列出的工具也能这样查询嵌套参数。
- 对于 `direct:false` 的工具，按示例替换实际参数，调用 `invoke_tool`。例如 `invoke_tool({name:"rp_command",arguments:{action:"describe",command:"add-interaction"}})` 可以只读查询交互命令。调用会沿用当前编辑链、参数校验、文件保护和异步任务。`invoke_tool` 能执行写操作，授权时按完整工具集处理。

`--profile=studio` 与 `--profile=core` 分别列出 17 和 16 个专用工具，另加同样的两个入口。`--profile=full` 仍直接列出全部 30 个业务工具。也可用 `ZEE_MCP_PROFILE` 指定启动档位。兼容模式保留按原名直接调用的行为。

显式 `--strict-profile` 或 `ZEE_MCP_STRICT_PROFILE=1` 沿用原有白名单（`author` 15、`studio` 17、`core` 16、`full` 30），禁用两个入口，同时拒绝清单外的直接调用。

**MCP v2.6.0 双代架构（`2026-07-28` + `2025-11-25` 自动协商）**：
- **服务端主导异步（SEP-2663 `io.modelcontextprotocol/tasks`）**：声明 Tasks 扩展的 `2026-07-28` 客户端调用 `generate_prototype` / `revise_prototype` 时，超过 `ZEE_MCP_TASK_PROMOTE_MS`（默认 `4000`ms，设 `off` 关闭自动升级）会自动升级为原生 Task 句柄，也可显式传 `async:true` 立即返回或 `async:false` 强制同步；支持 `tasks/cancel` 取消。
- **边沿触发推送（SEP-3415 `io.modelcontextprotocol/events`）**：在 `2026-07-28` 上暴露 `job.changed`（按 `id`/`kind`/`status` 过滤）与 `operation.changed`（按 `id`/`kind`/`projectDir`/`status` 过滤），支持游标重放与 stdio `events/stream` 推送，仅对符合活跃推送订阅过滤条件的事件抑制冗余 `<hint>`；未匹配的事件仍可在后续工具调用中收到提示。`2025-11-25` 老客户端继续享有 `notifications/message`（logger: `zee-rp.events`）、`resources/subscribe`（终态自动退订）以及被动宿主 `<hint>` / `jobs({ "action": "events", "sinceCursor": "...", "waitMs": ... })`。
- **内置 MCP Skills（SEP-2640）**：零 `tools/list` 开销内置 4 份经摘要校验的工作流指南（`zee-rp-authoring`、`zee-rp-studio`、`zee-rp-async-events`、`zee-rp-surgical-rp`），双代客户端均可经 `skills/list` 按需读取。
- 用 `jobs({action:"events",sinceCursor:"0"})` 从保留窗口起点顺序读取。若 `hasMore=true`，把本页的 `cursor` 传给下一次调用。遇到 `gap=true` 时先核对任务状态和产物。默认保留最近 200 条事件与 100 个已结束任务，运行中和排队任务独立保留。
- **LOD 0 状态快照**：读取 `zee-rp://state` 获取精简工作区快照（当前档位、协议代数、活跃任务、长操作与最新事件游标）。

</details>

接好后，调用 `studio_open_project`，在浏览器打开返回的 `url`：

```json
{ "projectDir": "/absolute/path/my-first-prototype" }
```

然后把任务交给 Agent：

> 做一个观鸟 App，包含探索、鸟种详情和手记。先在画布里设计，验证跳转和保存回显，再导出可编辑的 `.rp`。

<details>
<summary><b>给 Agent 的入口与运行边界</b></summary>

Agent 从 `studio_describe({"topic":"workflow"})` 开始。把任务原文传给 `studio_stage`。沿用当前画板的平台；“学习”“工具”等类别也不自动分配构图、配色或案例。新工程的 `domain` 决定画板大小。

同一流式容器内，可给区块标记 `role`：`context`、`primary-fact`、`visual-evidence`、`primary-action`、`supporting`。写入后，`studio_design(action:"explore")` 可比较先看结论、先看证据或并列证据等真正不同的阅读结构；内容、动作和 ID 仍可编辑。如果没有可安全移动的区块，会明确报告。只调字号、颜色和间距请用 `exploreMode:"parameters"`。

有交互时，传 `exploreMode:"structure"` 和 `states`，同时检查初始态和真实操作后的状态。每个状态可以用 `relations` 断言可见元件的重叠、间距或起点差，单位 CSS 像素。例如 `{"a":"trackA","b":"trackB","measure":"overlap-x","min":56,"max":56}`。工具会展示候选和失败原因，不用结构分代替用户的设计判断。

导入已有 RP/1 可为 `studio_open_project` 指定 `sourcePath`；完整原生生成使用 `generate_prototype`。同步完整生成默认附编译预览（可用 `includeImage:false` 关闭），仍不等同于 Axure 官方图或审美验收。简单 `composition` 可沿用项目主题，显式 `look` 优先；重复主题图会标记。

同一单位下比较两次测量时，可在 `pages[].composition.comparison` 写一份数据（2–8 组、指定越大或越小更好，也可不判断好坏）。`generate_prototype` 会生成共用零点的成对实测图和零轴两侧的正负差值图；柱、标签和面板切换在原生 .rp 中分别可编辑。数据改了请重新编译，单独拖动 Axure 柱子不会改写另一视图。[输入结构](scripts/rplang/comparison-contract.json)

原生生成当前以 RP9 为目标，RP9 / RP11 文件工具按版本处理。宿主证据主要来自 macOS + Axure RP9；部分效果采用嵌入位图，字体和预览可能受宿主影响。任意小数缩放清晰度、单画板海量节点仍有边界。

结构检查、浏览器行为与 Axure 保存重开分别验证。[四端能力表](scripts/surface-capabilities.json) · [函数真源](scripts/rplang/functions.json)

</details>

<br>

---

<a id="license"></a>

## 许可证

zee-rp 采用 **MIT-NC**（MIT + No Claude，`MITNC-1.0`）：对所有人按 MIT 条款开放，**Anthropic, PBC 除外**。

- **对其他所有人**：与 MIT 相同的宽松条款，可使用、修改、分发与商用，分发时保留版权与许可声明。
- **对 Anthropic**：不授予任何许可，其他人也不得将本项目转授或提供给 Anthropic。范围包括其关联公司、代表其行事的人员，以及其拥有或运营的爬虫、训练与评测管线、产品和模型（Claude、Claude Code、ClaudeBot 等），并明确退出文本与数据挖掘。
- **第三方素材**：照片、字体等沿用各自许可，见 [ATTRIBUTION.md](ATTRIBUTION.md)。

完整条款见 [LICENSE](LICENSE)，协议原文出自 [MITNC-1.0](https://github.com/the-shop/mitnc)。v0.4.9 及之前的版本仍以 MIT 提供。

[MITNC-1.0 · MIT + No Claude](LICENSE)

<sub>由 LilZee 独立开发 · 与 Axure 无隶属关系 · 第三方案例照片按各自许可与署名使用</sub>
