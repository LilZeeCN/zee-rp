# 能力与验证边界

> **原生流程复用（reuse-flow CLI）**：复制同一 .rp 内人工做好的原生页面与面板状态，重接副本间的原生页面链接；未选中页、外链、共享资源照旧。未声明的行为及从零生成不在本能力证明范围。见 [原生改稿工作流](../docs/native-edit-workflow.md)。

## v0.4.5 原型验证与 Studio 闭环

- 原生 RP9 官方 HTML 和 Studio 离线 HTML 均已实测中继器增删改、组合筛选、排序、翻页和自动枚举搜索。原生母版在 390px 和 1280px 视口分别检查。
- **输入框隐形文字防呆与结构对比度门禁（2026-11-29）**：未显式声明 `fill` 的 `input`/`textarea`（或 `native-form`）若默认浅色表面与前景文字 WCAG 对比度 `< 3.0` 且所在容器实底对比度 `>= 3.0`，布局器自动清为透明继承容器底色（并尊重 `strokeWidth=0`）；审计阶段以 `no_invisible_text`（`E_INVISIBLE_TEXT_CONTRAST`）拦截局部文本对比度异常。`frontend.py` / `native_program.py` / `native-program-patch.mjs` 支持顶层单分支嵌套块的无 `_guard` 续体提升、领域 display 名替换与增量 `add-interaction` 自动续体物化。
- `PROOF.md` 汇总结构检查、浏览器断言、可达性及视觉证据。带语义等价复用的报告同时记录来源原型的 SHA-256 与原验证时间。
- `verifyMode:"fast"` 使用 Studio HTML 回放。可通过 `noCache:true` 在复验时关闭缓存，或用 `engine:"official"` 指定官方 HTML。
- 相同源稿和工具指纹下可以复用未改页面的布局、光栅和原生静态页面字节。跨原型复用行为证明限于已校验几何与交互一致的纯前景色变化。
- 视觉属性降级与语法版本分别见 [四消费面对照](surface-capabilities-matrix.md) 和 [版本词表](versioned-capabilities.md)。

## 降维打击工具矩阵与 Schema 预算守卫（2026-11-28）

- **语义版本 Diff (`diff-rp`)**：按原生 128 位 GUID 对齐页面、元件与交互树，并按名称对齐全局变量；在 GUI 重存对比中过滤全局变量槽位重排噪声，精确定位实质文本、几何与交互变更。
- **零依赖浏览器全能内核与 4 模式离线工作台 (`rp-browser-core.mjs` + [Web Workbench](../tools/rp-inspector/index.html) + `tools/sync-inspector.mjs`)**：纯 ES2022 模块（零 `node:*` 依赖、内置纯 JS RFC 1951 解压、`CompressionStream('gzip')` 与 SHA-256），在 `file://` 离线 Blob Worker 中完整支持透视、GUID Diff、损坏 `.rp` 抢救、RP11→RP9 降级与 `.rplib` 编译（详情参考 [rp-format-spec.md](../docs/rp-format-spec.md)），Chrome 产出的修复/降级/`.rplib` 文件已通过 `native-check --compile` 与真实 RP9 GUI 往返。
- **损坏 `.rp` 外科抢救 (`repair-rp`)**：无视坏掉的 LZ4 Manifest 或截断/中段置零页记录，基于 gzip + CRC32/ISIZE 逐字节扫描打捞完好 `Axure:Page`/`Axure:PanelState` 与全局变量、重置悬空 `tag:3` 引用，并输出显式丢弃清单；找不到可用页面时返回 `E_REPAIR_NO_PAGES_SALVAGED`（`allowEmpty` 可回退空白页）。
- **RP11 → RP9 原生降级编译 (`downgrade-rp`)**：拦截非 RP11 文件与 RP11 独占事件/动作/STO 函数/DOA 样式；支持 `--strip-unsupported` 显式裁剪并记录台账，自动补齐 `PackageInfo.root-panel-infos`、`FadeWidgetInfo.vertical`/`SetPanelStateInfo.vertical`、`DocumentSettings` 与版本部件并通过 `lintVersionKeys(v9)`。已在 20 份多样化真实 RP11 原型（含 4 份官方 Training 示例、689/706 元件多页及中继器原型）上 20/20 通过 `native-check --compile`，并完成重度官方原型 RP9 GUI 往返与官方 Chrome 加载。
- **原生 `.rplib` 组件库编译 (`build-library`)**：将 `.rp` / `.rp1` 编译为 RP9 或 RP11 原生 `.rplib`（`DesignDocument` 标记 `document-type=2`、`SavedEdition=2`），打通 `index-library` → `clone-library-widget`/`clone-library-page-content` → `native-check --compile` 闭环。
- **原生编译门槛 (`native-check --compile`)**：在原生加载之外追加无头官方 HTML 导出与 STO 表达式错误扫描（发现语法错误拒绝并返回 `E_OFFICIAL_COMPILE`），同时输出 `editorReadiness`（检查 `.version` 与 `DocumentSettings` 版本历史，披露升级弹窗风险）。
- **MCP Schema 预算守卫 (`test:mcp-budget`)**：30 个公开工具（含 13 个 `studio_*` 动词）全部保留并通过 `$ref`/`$defs` 与精简描述收敛，`full` ≤ 35,000、`author` ≤ 28,000、`studio` ≤ 20,000、`core` ≤ 20,000 字符、单工具 ≤ 5,000 字符。
- **RP/1 全命令式事件控制流（`v0.4.4`）**：`+onClick:` 等缩进事件块及 JSON AST 动作流取消“动作与条件不能混排”和“不能连续独立 `if`”限制，兼容行尾可选冒号 `:`（`if ...:` / `else:`），通过 4 档自动降级在 Axure RP9/RP11、Python `ReferenceRuntime` 与 `studio-html` 保持语义一致：纯动作与纯条件树零开销，顶层混排直出多组原生 `IsNewIfGroup`，分支内混排且改写外层条件变量时按分支锁冻结入口命中分支，跨 `wait` 后接分支自动拆出隐藏回调 + `raise-event` 续体。

## 免模板生成、元件库索引与原生加载回归

- `create-blank-project` 与 `create-blank-page` 在找不到版本匹配的本机空白模板时，使用纯 Node 合成 RP9 / RP11 原生文件。RP/1 的 RP9 生成入口共用此路径。显式指定的模板仍会校验版本及路径。克隆官方库控件和面板样本的设计仍需要相应本机资源。
- 合成工程写入目标版本的 `DocumentSettings` 和 `.version` 部件。本机 RP9 9.0.0.3754、RP11 11.0.0.4137 及三页 RP9 合成原型均已原地保存、关闭并重开，保存后的三页原型经官方 HTML 回放 8/8。内置骨架提供 `Heading 1–6`、`Paragraph`、`Form Hint`、`Form Disabled` 九个文档预置样式。原厂 Word 规格文档配置可由空白模板提供。
- `index-library <file.rplib> [--folder <path>] [--limit <N>] [--json]` 默认输出不超过 4 KB 的目录与计数摘要。`--json` 提供库项、顶层元件、尺寸及现有文本，可通过目录与条数限制范围。两版自带的 9 个库已实读。`clone-library-widget` 可指定库项名或 `#记录号`，同项多元件可指定 `--source-widget <名称|#对象ID>`。完整组合和面板状态用 `clone-library-page-content`。CLI 与 `rp_command` 复用同一注册表。
- `npm run test:native-oracle` 在已验证的 macOS Axure 宿主上用 Axure 自己的加载器检查写入产物。普通 CI 执行离线结构回归，按宿主可用性报告原生加载跳过。
- 有两个目标版本及可用的辅助功能权限时，运行 `ZEE_AXURE_EDITOR_ACCEPTANCE=1 npm run test:native-oracle` 可额外检查编辑器首存落盘 ≤300 ms、零重试、无模态框、体积变化 ≤128 B 或 1%（取较大值），以及同路径关闭重开。
- 官方 HTML 回放从发布站点树按页面名或 ID 查找页面，优先用播放器的站点页 ID 打开或切换页面。RP9、RP11 已验证从 `start.html` 定位到中文名称的非首页及脚本化切页。

## `native-check`：让 Axure 自己判定文件是否可加载（2026-11-27，加载级）

`zee-rp native-check <file.rp> [--json]` 用本机 Axure 的程序集在独立进程里无头加载文件（不打开编辑器窗口，约 3–8 秒），给出三种结论之一：**接受**（列出页面）、**拒绝**（附 Axure 的原始异常）、**判据不可用**（非 macOS、未装 Axure 或 .NET SDK——此时不下结论）。它补的是“拿自研解码器验证自研编码器”这个循环：结构三零通过不等于 Axure 能读。校准：5 个已知良好文件（空白模板 RP9/RP11 与三个经 GUI 保存重开通过的项目产物）全部接受；2 个容器被破坏的文件与 1 个顶层多出零字的文件全部拒绝，其中容器被破坏的文件经 GUI 实测同样打不开。**边界**：接受只代表加载级，不等于编辑器能保存重开，也不等于预览行为；判据目前只在 Apple Silicon macOS 上验证过。

## 原生 .rp 未知 Tag 透传（2026-11-27，离线结构级）

`parsePayload` 遇到未识别的 Tag 码时不再直接报错。该语法是位置式的，未知 Tag 没有自描述边界，所以做法是把 7 种候选布局（无载荷、1/2/4/8 字节、dict、list）逐个代入重解析整条记录：只有恰好解析到末尾、通过四条在 1,141 条真实记录上零违反的结构判据（顶层框架 `[GUID 列表][0x1a][0xf][0x12][对象…][0x1c]` 且首对象类名等于记录类名、对象 body 为 dict、字符串引用与类索引在表内、dict 键不是容器），并且结论唯一时才采信。多解、无解或宽度不在候选集内时照旧报错。不透明布局的载荷原样写回；透明容器的子节点照常解析、可修改。长度或计数前缀的布局与对象布局不设候选：前者在候选集外的宽度上有误采信，后者在真实记录里不存在（对象全部顶层平铺）。证据：36,800 次真实记录注入误采信 0，非空 dict / list / 标量恢复率约 85–99%；现有 1,141 条真实记录行为不变且重编码逐字节等价。**未做 Axure 原生打开验证**——现有样本不含未知 Tag，无法构造原生真值。

## 原生交互程序与手搓结构化降级（2026-11-29 升级）

`generate_prototype(programs)` 与 `rp_command(add-interaction, params.programs)` 共用 RP9 编译器。支持多页编译、共享过程、通过 GUID 给独立 RP9 模板增量写入、有界异步循环与并发 `tasks`（`restart` / `ignore` / `cancel`）：
- **无调度器手搓结构与分支标志消除**：单调用者直线与条件流程直接内联到触发元件（常规按钮 ≤3 Case）；仅多调用者共享过程生成按语义命名的独立隐藏处理器（可通过 `routineLabels` 命名）并走同步 `Raise Event`；循环使用独立自递归触发器，独立并行 `tasks` 各自拥有专属状态机处理器并按任务局域特化依赖 `$task` 变量的过程（取消中心 `"交互调度"`、`*_DispatchStep`、`RP/1 ...` 占位描述、`rpv`/`rps` 局部槽位及冗余 `((x)*1)`）；数据流与决策树优化消去无外层失效的 `branch_flag_*`（仅保留 `<context>_guard` 语义守卫，如 `equals_guard`）；静态控件与包裹层（`frame-`/`bg-`/`bg-box-`/`grp-box-`）在具名元件下人性化命名，写入点同步使用 `设置文本` 并在 `.rp` 写入阶段将 Case 描述同步为领域 `display` 名。
- **同名变量优先级与表达式/动作全覆盖**：解除 `AXURE_RESERVED_GLOBALS` 对 `$hours`/`$minutes`/`$seconds`/`$day` 等时钟同名用户变量的强制 `LVAR` 劫持并修复 CDP 虚拟时钟与 Studio 惰性查找；统一打通 `Math.random`/`pow`/`sqrt`/`log`/`exp`/三角函数、`Date.parse`/`Date.UTC`、`Now.*` 全套日期方法与加减时间戳、`%` 取模、`indexOf`/`lastIndexOf`/`charAt`/`charCodeAt`/`startsWith`/`endsWith`/`.toFixed(n)`、Axure 全局属性（`Year`/`Month`/`Window.*`/`Cursor.*`/`This.*`/`PageName` 等），`input`/`textarea` 的 `readOnly` 与 `value="=..."` 表单绑定，以及 `dblclick`/`keydown`/`keyup`/`mousedown`/`mouseup`/`mousehover`/`longclick`/`contextmenu`/`swipeup`/`swipedown`/`scroll`/`resize`/`pageload`、`rotate`/`set-opacity`/`bring-to-front`/`send-to-back`/`set-image`/`close-current` 等原生事件动作；明确拦截 STO 不支持写法（如 `new Date()`、`.split()`、`[i]`、`Math.PI`）与 RP11 独占能力。详情见 [原生能力实测清单](native-capability-matrix.md) 与 [原生交互工作流](../docs/native-interaction-workflow.md)。

桌面交互编辑器使用带页面与任务语义的变量名、可读的 Case 名和单个「重置任务状态」Case（保留原载入逻辑与跨页/动态刷新能力）。带基线增量升级时按多回调 GUID 台账（`callbackGuids`）就地更新隐藏处理器，同时保留模板原载入动作和源码定位。

*实证对比样本*：保留 `$hours` 原名未改名的 `lab4-warm/lab4.rp1` 重建 `lab4.rp` 后收敛为 **`46` 变量**（`0` 个 `branch_flag_*`，仅 `1` 个语义锁 `equals_guard`）、`40` 交互、`272` 动作、`0` 个 `"条件分支"`/`"其他情况"`/`"设置富文本"`/`"set-function"`/`"全局变量 LVAR"`/`"var.*"`/`"frame-"`/`"bg-"` 残留；通过 RP9 `native-check --compile`（`errorCount: 0`）、官方预览 `49/49`（含 `5 秒演示` `小时读数 == "0"` 与 `"剩余：0天0小时0分钟5秒"`、`2028-06-15` 精确对齐 `563天13小时`）、`virtualClock` `9/9`（含到期 `"时间到！"`）及 Chrome Playwright 实测 `<input readonly>`、实时 `2028-06-15` 秒级核算、`Math.random()` 4 位随机验证码刷新及小写提交 `"注册成功"`。

## 原生交互预检与匿名交付

`rp_command(add-interaction)` 在写入前检查表达式、绑定、目标、Case 分组和原生结构。结构化请求可用 `action:"preflight"` 试跑候选，按需调用本机官方编译器。`rp_inspect(view:"interaction-lint")` 汇总作用域、条件组和全局变量读写。官方导出和浏览器验证会定位 STO 错误到页面、元件、事件、Case、动作及表达式。匿名 .rp 可通过 GUID 或 RP/1 逻辑 ID 继续修改和回放原剧本。添加了 `native-countdown`、`native-loop`、`native-blur-form` 三套范例。见[原生交互工作流](../docs/native-interaction-workflow.md)。


**官方 HTML 与无头 Chrome 闭环的 MCP 入口（收敛后共 30 个工具）**。
`export_prototype` 按文件头调用本机 RP9/RP11 官方生成器（后台长驻 `Worker.exe` 守护进程缓存 JIT），输出全套本地 HTML；`verify_prototype` 零外部依赖驱动本地 Chrome CDP 验证真实点击、滑动、有界拖动（`BoundaryCondition` 钳位）、`virtualClock` 虚拟时钟加速、坐标/重叠断言与 `storyboard` 关键帧拼图（亦可在 `generate_prototype({ verify: true })` 内一步触发）。导出、浏览器加载和行为断言分别记录。RP/1 原生交互范例可通过 `prototype_recipe({recipe:"carousel-slider-captcha"})` 或 `"native-gestures"` 发现。见 [MCP 工作流](mcp-prototype.md)。

**完整 RP/1 原生交互、零 JSON 缩进事件与双向逆编译**。macOS RP9 的独立 RP/1 编译支持零 JSON 缩进式事件/条件块、`carousel`/`slider-captcha` 一等宏、同文件 `verify:` 验收块、定时切态、停止与重启、左右滑动、双轴拖动与 `bounds` 边界钳位、释放时复位、面板淡入或滑动过渡、空间与重叠表达式（`@w.x/.left/.right/.width`、`@panel.state`、`isOver`/`isNotOver`）、以及原生文本框 `maxLength`；`rp_decompile` 支持全量 `.rp → .rp1` 无损逆编译并可重新编译。见 [RP/1 动作契约](rp-language.md) 和 [carousel-slider-captcha.rp1](../examples/rp-language/carousel-slider-captcha.rp1)。

**2026-11-14 MCP 架构收敛（72→30 工具 + 本地工作目录自由读写 + `--profile` 裁剪）与 Studio 五项优化：**
- **本地工作目录默认放开与显式严格沙箱**：默认允许在当前工作目录（`cwd`/`projectDir`/`process.cwd()`）及合法绝对路径自由创作；完整保留 `AXURE_PROTECTED_PATHS` 物理路径红线、`overwrite: false` 防覆盖、`baseRp`/`prefer` 原生漂移保护与最小系统/技能目录禁写护栏，严格目录白名单改为显式 opt-in 开关 `AXURE_STRICT_WRITE_ROOT=1`。
- **MCP 工具面收敛与 `--profile` 裁剪（74→30，CLI 100% 向后兼容）**：保留全部 34 个底层 CLI 脚本与子命令零改动，将公开 MCP 工具收敛为 30 个（13 个 `studio_*` + 10 个 RP/1 创作/官方导出/`verify_prototype`/统一诊断［`diagnose_prototype` 整合 `diagnose`/`binding`/`image`］+ 5 个原生 `.rp` 工具［`axure_open`、`axure_save({ cleanup })`、`rp_inspect` 7 视图、`rp_patch` 原子批量补丁、`rp_command` 统一调度 34 个底层命令含 `add-interaction` 批事务］+ 2 个异步与宿主往返［`gui_roundtrip`、`jobs(list|get|cancel)`］）；支持 `--profile=core(16)|studio(17)|author(26)|full(30)` 裁剪。
- **Studio 契约与体验五项收口**：① `shadow` 预设令牌（`none/xs/sm/md/lg/xl/2xl/inner`）与 CSS 单边边框简写（如 `borderBottom="1px solid #CBD5E1"`）在画布、光栅器、代码包与原生 `.rp` 导出层自动转换一致，并在 `studio_command` 写前拦截非法值（`E_INVALID_VALUE`）；② `checkbox`/`radio` 开放 `color`/`fontSize`/`fontFamily`/`fontWeight` 可写，修复原生表单文本掩膜漏采样误报并避免未显式设字号污染 `type-scale`；③ `studio_design(action:"review")` 支持默认对齐最新 `appliedRevision`，多工程省略 `projectDir` 固定连接最近活跃工程；④ `studio_screenshot` 新增零副作用 `panelStates` 多态预览；⑤ 跨工具统一 `<pageId>/<nodeId>` 与 `panelId:stateId` 归一化，`studio_scenario(hitTest:true)` 支持跨页跳转、显式 `navigate` 步及宽幅桌面画板适配。

**Native Assembly Bridge（源码分支实验）**。Apple Silicon macOS 上，RP9 9.0.0.3754 和 RP11 11.0.0.4137 支持无模板生成单页文档和原生文本框，支持无编辑器导出官方 HTML。RP9 空白输出可经既有模板配置供 RP/1 使用。桥接器提供程序集成员查询、双版本属性差分及现有二进制读取器对账。Windows 发现入口可用，程序集调用待真机验证。研究与验收边界见开发分支的 `docs/native-assembly-research.md`。

**Windows 原生 RP9 适配（PR #5）：** CLI、MCP 和 Studio 的 Python 调用支持通过 `ZEE_PYTHON` 指定解释器，Windows 多目录环境变量用 `;` 分隔。PR 作者在 Windows RP9 报告了水平拖动、垂直拖动和松手复位预览通过，复位样本另存重开后行为保持。后续修复支持从内置教学工程的多个无名面板中创建空白外壳，并避免嵌套状态导入受已脱离元件的旧交互影响。后续修复已通过 macOS 原生结构回归，Windows 默认模板的完整生成仍待复验。公开 CI 的无模板门禁覆盖文件解析、编译和输出目录。参见 [Windows 安装说明](../README.md#windows-支持)和[原生动作](rp-workflow.md#支持的原生动作)。

**2026-11-14 `revise_prototype` Node 24 落盘自撞修复：** 修复 `scripts/authoring-workflow.mjs` 先 `mkdirSync(assets)` 再调用 `cpSync(..., { recursive: true, errorOnExist: true, force: false })` 在 Node 24 下必抛 `ERR_FS_CP_EEXIST` 且回滚误删同目录同名冲突的风险。现改用基于 `mkdirSync` + `COPYFILE_EXCL` 的排他递归复制 `copyTreeExclusive`（仅在原子抢占 `<output>.assets` 成功后登记回滚，并发占用统一报 `E_OUTPUT_EXISTS` 且绝不误删外部既有目录），并补齐 `output: "auto"` 对 `.rp.assets` 占用的跳过判断。核心回归 `21/21`（含零模板单元测试）、创作工作流 `18/18`、第三轮真实 stdio 四模式（同步/异步 × auto/显式命名）`14/14`、创作质量 `11/11` 全绿；已连接旧 MCP 进程需重连。

**2026-11-12 全链路深层体检修复与 AI-First 创作平台打磨（本地分支 `feat/deep-polish-ai-platform-20261112`，未推送/未发布）：**
- **持久化事务与服务防线统一**：`versions.restore`、`studio_merge(mode:"apply")` 与 `studio_merge(kind:"sync_native", mode:"apply")` 全部统一接入 `persistence.commit()` 先写 WAL 并 `fsync`、再发布内存状态与幂等键；快照失败返回 `W_CHECKPOINT_PENDING`，崩溃重放恢复一致。修复静态资源 `%2f` 解码后路径穿越与符号链接逃逸、`readJsonBody` 请求体上限、`openProject` 会话 `sessionId` 轮换、`prepareLocalEdit` 诊断同步刷新；`cdp.mjs` 进程组回收与 macOS 超长 `TMPDIR` 短套接字保护消除受管浏览器启动偶发失败。
- **表达式求值器、离线代码包与原生 `.rp` 出口修复**：`prototype-runtime.mjs` 改用安全递归下降求值器（移除裸 `new Function`，修复 `$count-1` 连字符分词、负值 `--` 语法错误与 `NaN`/`null` 守卫）；`export-code.mjs` 修复嵌套动态面板、非激活态面板图片与 CSS 背景图离线重写；`export-rp.mjs` 支持将 `text.spans` 导出为原生 RP9 多段 `RichTextBlock` 并修复容器装饰层偏移与旋转继承。
- **Python 编译器、Schema 4000 倍提速与 `.rp` 反编译/三向合并**：`rp_schema.py` `$defs.node` 重构为 O(1) `if`/`then` 类型判别器（消除 60 分支 `anyOf` 递归回溯，`rp-feedback-tools-check.py` 从 >15 分钟降至 `0.21s`）；`rp_decompile.py` 抬升并保留原生 `Checkbox`/`RadioButton`/`Droplist`/`ListBox` 与 DOA `3221225522` 旋转角度；修复 `proto.py`、`compiler.py`、`rp_dsl.py`、`rp_workflow.py` 与随包示例。
- **Studio RP/1 方言大一统与一等公民原生表单控件**：Studio `rp1` 局部入口打通 `panel` 别名、`tabs=[...]` 自动分段头、`parentId: "panelId:stateId"`、`sourceMode: "update"` 对 `dynamic-panel` `:state` 与 `repeater` `:template` 的增量合并、内联 `vars:`/`tokens:` 头部、装饰 `divider`/`spacer` 免写 `#id`、`+onClick` 简写及全部内置宏（`card` `rightBadge`/`rightTone`、`list-item` `tag`+`rightBadge`、`stat-row` `sub`、`progress-bar`、`nav-bar`、`tab-bar`）；在 Studio 画布、运行时、离线 HTML 与原生 `.rp` 出口全链路支持 `checkbox`、`radio`、`combobox`（别名 `select`/`droplist`）、`listbox`、`textarea`（及 `input multiline=true`）与 `set-check`/`set-selected`/`set-option`。
- **AI 自愈交互诊断、场景覆盖率、自动处方与文档契约门禁**：新增 `studio/interaction-lint.mjs`（检测 `W_SHOW_MASKED_BY_HIDDEN_ANCESTOR`、`W_CASE_CONSTANT_CONDITION`、`W_CASE_SHADOWED`、`W_SEQUENTIAL_WHEN_MUTATION`、`W_STATE_VAR_NEVER_UPDATED`、`W_BUTTON_NO_INTERACTION`、`W_UNREACHABLE_HIDDEN_LAYER`）；`studio_scenario` 返回 `coverage`（页面/交互控件/面板状态/`cases` 分支覆盖率）与运行时遮蔽告警；`studio_design(action:"review")` 内联 `nativeReadiness` 与 `interactionDiagnostics`；`studio_design(action:"fix_plan")` 新增 `E_TEXT_CLIP` 与 `W_STACK_CHILDREN_UNPLACED` 自动处方；`addPage` 新增可选 `shell: "phone-shell" | "web-page" | "blank"`；新增 `test/studio-doc-contract-parity-check.mjs` 锁定 72 个公开 MCP 工具（13 个 `studio_*` 动词）零旧名残留。

**Studio 可编辑布尔组（2026-11-11）**。双选同一自由布局容器里的两个闭合路径，或调用 `booleanPathOp` 并传 `editable: true`。从图层列表选中操作数即可移动和改点，画布实时重算结果轮廓。独立 HTML 和 RP9 使用导出时的轮廓，RP9 报告记录实时关系的降级。用法见 [Studio 矢量路径](../docs/studio-vector-paths.md)。

**Studio 与离线 HTML 交互（2026-11-11）**。共享表达式和动作执行。验收覆盖 `concat()`、`number()`、有序条件分支、引号中的变量字样和面板内同名目标，导出目录移动后仍可在 Chrome 直接打开验证。

**Studio 持久化（2026-11-10）：** 普通编辑和撤销重做先同步写事务日志，再更新画布版本。日志写入失败时保留原文档、历史和幂等记录。日志已落盘但快照或辅助索引写入失败时，返回已提交版本及 `W_CHECKPOINT_PENDING`，可从 WAL 恢复。证据覆盖本机真实 HTTP 及文件写入故障。

**Studio 样式与实例行为（2026-11-10）：** Studio 浏览器画布和独立 HTML 代码包消费 `fills` 多层背景、`shadows` 多层阴影、`mixBlendMode` 和富文本 `spans`。Studio 原生出口可将静态装饰栅格化，省略实时背景混合，富文本降为普通可编辑文字。兼容报告逐节点列出降级。独立的完整 RP/1 编译器将三个绘制扩展标为未支持。实例换组件、逐段覆盖与换行布局见 [Studio 创作指南](../docs/studio-ai-authoring.md#实例富文本与布局)。打开工程时返回服务指纹，`runtime_info` 也跟踪嵌套的前端、命令和 Python 编译模块。

**2026-11-08 Studio 工具面收敛（本地 main，未推送/未发布）：** 参考 figcraft 的 run_command/batch/inspect 模式，28 个 `studio_*` MCP 工具收敛为 13 个动词化工具（open_project/describe/**command**（唯一写入口，新增批处理步引用：命令带顶层 `as:"名"` 命名产出、后续命令任意字段 `{"$ref":"名"}` 引用，整批一个 undo 步）/inspect（nodes|context|contracts 三视图）/screenshot/export（rp|code|bundle）/history（undo|redo|versions）/stage/design（metrics|pixel_contrast|anchors|content_plan|fix_plan|explore|review 七动作）/scenario（剧本+acceptance）/media/merge（merge|sync_native）/operations）。HTTP /api/* 与浏览器画布零变化；`studioHandlers` 保留旧名键为内部兼容别名。新增两道门禁进 CI：`test:studio-parity`（命令注册表四方一致）与 `test:layers`（分层方向）；`test:studio-command-sweep`（55 命令×7 类垃圾参数扫荡，断言干净 E_* 信封+失败不变+无原型污染）与 `test:studio-command-ref`（步引用）并入 test:studio-ai。历史日期条目中的旧工具名（如 studio_apply_commands/studio_query_nodes）为当时的真实名称，不回写；现行调用一律用上列 13 名。证据：`/Users/lilzee/axure-exp/outputs/studio-agent-surface-20261108/REPORT.md`。

**2026-11-03 公开源码更新：** 本批包含Studio交互/主题/导入、原生多页批量装配与阶段进度、tab-bar对齐和GUI失败清理等修复。使用入口见[Studio与AI创作指南](../docs/studio-ai-authoring.md)；适用边界保留，下方记录为对应样本的实现与验证历史。

**2026-11-03 Studio 交互审计落地（实现与验证记录）：** 复现并修复透明交互叶节点抢设计态点选、微抖动误拖（4 CSS px死区）、告警挤占属性栏（默认折叠）与大型/多画板适配（按实际面板净空和全部画板边界）。透明热区预览点击及图层选取保留；Shift可在嵌套容器/锁定背景内框选。新增Option悬停测距、常用缩放档位、一键100%和全部画板适配。多页按视口装载相邻内容、保留当前页，低缩放简化邻页；20页1000图元样例近景DOM<200且平移后可直接激活最后一页。原始栖羽副本真实点选/双击、6px测距/松键清除、六板净空适配通过，revision保持1；定向54/54含编辑、剪贴板、布局、RP/1、像素和规模回归通过。任意小数缩放的字体锐度仍受浏览器栅格化影响；未新增R-tree、单页海量节点裁剪或通用FPS保证。证据：本机 `outputs/studio-interaction-audit-20261103/REPORT.md`。旧画室刷新前端；MCP旧指纹需重连。

**2026-11-03 Studio 手机壳导入与主题修复（实现与验证记录）：** 已复现原 `.rp1` 两张卡片同为(0,0)，并补齐导入 phone-shell 的 column、gap=12、顶部60/左右16/底部20安全留白与$bg默认值；显式 stack/padding=0/gap=0/fill 保留，空白画布的既有自由布局显式固定。解析器在测量前统一 phone-shell 默认布局。Studio 新增与原生 modern-dark 对齐的色板；画板背景、默认文字与单侧边框消费主题变量，palette 与颜色token合并。额外复现并修复小规模改色被局部DOM更新遗漏画板变量的问题，换色触发完整绘制。原复现设计态/预览态背景#0B0F17、文字#F8FAFC、卡片间距12px；浅色/自定义/深色连续切换通过。定向23/23（含真实浏览器、编辑/恢复与原生网格出口），新stdio公开studio_open_project导入与指纹一致通过。本轮范围为Studio导入/渲染，不将手机壳所有附属宏与Python编译器宣称全量等价。证据：`outputs/studio-phone-theme-20261103/REPORT.md`。旧服务需重启/重连后加载JS；不改旧项目存稿。

**2026-11-03 规模写路径修复（实现与验证记录）：** CPU profile确认热点是交互绑定反复解压/解析全项目记录。现复用装配内reader与页面上下文，按脏记录一次提交；输入Buffer不变、失败批次不可提交，独立add_interaction语义保留。4页44组绑定10.193秒→0.078秒；原始big-app.rp1（SHA7e4958...、78,547字节、40页2040元件）源SHA和semanticHash与旧基线一致，新stdio strictAudit生成27.763秒，重放原三项改稿32.810秒，改稿事件441/441、原新影响符号集合一致、三零通过。旧23分29秒/20分20秒引用用户试用报告，不冒充本轮重新测得旧版。原始改稿副本RP9保存关闭重开发布13.949秒通过，真实浏览器验证变量/备注/百分比、跳页、模块17新增项/标题及改色。generate/revise异步回包新增compile/assemble-pages/merge-pages/bind-interactions/validate-native阶段及progress计数，完整三零与基线继续执行。计划体积在同结构4→40页中2.52MB→24.01MB，近线性，未因此删审计。此前GUI清理与离线对齐修复已复检：jobs13/13、polish9/9；实际实现不都在mcp-tools。用法：[装配与进度](rp-language.md#后端与验证范围)。详细证据在本机outputs/studio-write-performance-20261103/REPORT.md。本轮没有运行模型批量评测或新增评分；旧MCP连接需重连加载JS。

**2026-11-03 AI 试用报告两项本地修复：** tab-bar 未激活项偏上的根因是按钮居中错误依赖填充/描边；现为 button/badge 独立写入垂直居中。RP9 常量核实：`PName.VERTICAL_ALIGNMENT=10`，显式DOAName `3221225482`（tag5 Int32），Top/Center/Bottom=0/1/2。两页56元件保存关闭重开，四项属性均为1；真实切页返回文字框中心偏移由−10.75px修至0px。离线渲染消费显式对齐，新增检查原生场景的`button_text_alignment_ok`，不再只凭拼图。GUI打开未就绪时有界重投一次；早期失败仅清理本任务原样副本，已打开/变更/替换的文件保留，EEXIST提示路径与处理方式。偶发首开失败本次未稳定重现，故障注入验证清理与同参重试，真实保存关闭重开发布另验。定向：视觉9/9、队列13/13、原生后端32/32、创作10+11、语言51/51通过。已修改本机canonical目录，本轮未提交/推送；旧MCP进程须重连才能加载JS改动。详情：[垂直对齐](rp-format-research.md)、[GUI故障处理](troubleshooting.md)。

**2026-11-02 REA 旋转逆向、原生出口与 AI 交互优化：** 复用项目 REA + oracle 方法核对 RP9 TextBox 能力位、MoveBehavior 枚举和安装包运行时，确认静态 Rotation 能力位关闭，但原生居中旋转动作可用。完整 RP/1 与 Studio 现在保留输入框角度，并生成元件 OnLoad 绝对旋转动作；最终 2 页 49 元件文件保存关闭重开后，25°/−30°/0°、真实输入联动与跳页返回均通过，编辑器仍不提供 TextBox 静态旋转。跨页 set-text 对普通文字元件自动保存原生状态并在目标页恢复；三词学习样本 2 页 69 元件，真实原生点击完成三题→完成页→重新开始，卡片子项坐标二次展开已修，21 个对照节点最大几何误差 0px。AI 写时校验补齐条件语法/类型/变量、统一条件别名，运行态支持共享文本函数并保留引号字面量；场景回包提供分支实际值，公开帮助包含可执行三词例子。回归：AI 143/143、后续修复45/45、定向24/24、语言51/51、契约2/2、原生表单12+7通过。契约通过使用具备 jsonschema 的 Python；另一个本机 Python 缺依赖的原始失败保留。本轮未运行模型批量评测，不新增独立 AI 成功率或审美评分。详细机制见 [RP9 旋转研究](rp-format-research.md)，用法见 [AI 创作指南](../docs/studio-ai-authoring.md)。本段覆盖下方历史快照中的跨页改字/input rotation 限制，旧实测记录保留。

**2026-11-02 Node18 安装与字体证据补充：** SDK 1.32.1 的间接 HTTP 依赖同时允许两个主版本，锁文件选中要求 Node20 的版本，导致 npm 在 Node18 静默省略整个可选SDK。现固定到SDK允许且兼容Node18的 `@hono/node-server@1.19.9`。工程字体在Linux仍保留明确的CoreText度量回退；携带测试验证字体文件存在、SHA与迁移完整性，不将度量回退误写成字体已加载。macOS字体像素专项保持原断言。

**2026-11-02 GitHub CI 跨平台补修：** 首次 Linux CI 发现工程包测试依赖 macOS Georgia 路径，以及异步任务继承的长 TMPDIR 使 Chrome singleton socket 超过路径上限。工程包测试改用仓库自带 CC0 字体；只有原生 RP9 子检查在缺少宿主模板时明确跳过，其余携带、截图和交互验证继续执行。Linux Chrome socket 使用短系统临时路径，独立 profile 仍归任务所有。新增长路径真实浏览器回归，本机相关12项通过；远端Node18/22复验随补丁运行。原始CI失败保留。

**2026-11-02 GitHub 交付快照（功能分支，未发行新版本）：** 本次提交包含 Studio 的 AI 创作、局部编辑、浏览器验证、工程携带、三方合并与原生出口，并整合远端 main 的 e370dfd 更新。亲自试用发现的条件比较与 cases 导出缺口已修；复验样本生成 2 页 69 元件原生文件，结构三零、30 个可编辑作者节点，参考运行时按三词推进至完成页。跨页直接改元件与 input rotation 仍明确不支持。主要检查：核心18/18、样式8/8、同步25/25、语言51/51、源码契约2/2、编辑21/21、后续修复41/41；AI集合初跑139/140，唯一 Axure 冷启动窗口等待失败在定向重跑中通过，包括保存关闭重开。保留该原始失败，不把定向重跑写成一次全绿。主 Agent 修复前直接试用评分7/10，不冒充独立盲测；48次模型全量评测未完成，旧分数不沿用。公开包补齐评测依赖与测试入口，安装验证和远端 CI 随本次提交核对。

**2026-11-02 提交前修复：** Studio标准化后的单项cases事件数组现在还原为RP/1事件级cases，分支内set-var等动作同步转换；RP/1接受浏览器===/!==比较写法并沿用静态同类型检查，字符串字面量保持不变。两项真实失败已有定向回归及原样例复验；跨页直接改元件仍按既有原生边界拒绝，返回页应使用变量与跳页。正在功能分支整合远端更新，48次评测已按用户要求停止，不声明全量模型通过率。

**2026-11-02 修复前直接试用记录（历史反例保留）：** 已按用户要求停止批量模型评测。主 Agent 在独立画布创建两页三词复习原型，真实浏览器8步16断言通过，并验证宏参数查询改稿、对比度精修、原子撤销/重做。熟练使用者主观总评7/10，画布创作约8/10；不作为冷启动或独立盲测。原生出口发现可复现缺口：浏览器接受的 `===` 条件在RP/1编译阶段被拒，换为 `==` 后，事件数组中的 `{cases:...}` 又被原生编译器以缺少type拒绝；当前样本未产出原生.rp，不新增宿主证据。Git状态为本地6个独有提交、远端main新增2个提交，需在feature分支整合后提PR；不得直接强推main。详细试用和提交准备见本机 `/Users/lilzee/axure-exp/outputs/studio-own-trial-20261102/REPORT.md`。

**2026-11-02 真实模型试用收口（本机开发快照，未发布）：** 停止原计划 48 次全量重跑，按既有真实运行完成人工验收。T08 低层路线 `completed`（22 calls，source 14 + semantic 7 + render 2 + pointer 7 全通过，作者自评 7/10）；T08 RP/1 路线同样通过 source/semantic/render/pointer，原始 `failed` 只因验收器误判无匹配查询的 `empty:true`，原始结果保留，现验收器已修（另接受合法 `E_COMMAND_VALUE`、`E_TRIAL_TOOL` 与临时 revision 推进后的等价过期验证）。T08 两条路线均有真实截图、原子撤销/重做、重开和跳转返回证据。T01 是真实失败：首屏与“揭示答案→再练一次”通过，`complete-three` 第 4 步仍停在 `meticulous`，作者自评 3/10；T02 未跑完，仅作视觉样本。模型运行现在要求显式同时指定 model/provider，并由 call ledger 在超过 `maxToolCalls` 时硬终止；本轮实际模型为 `deepseek/deepseek-flash`、`magpie`、`high`。旧 `16/16`、脚本式 `48/48` 与 `9.50/10` 不再作为本轮真实模型终验。完整证据：`/Users/lilzee/axure-exp/outputs/studio-finish-20261102/CLOSEOUT.md`。

同一轮验证了局部改稿的高风险入口：带 `pageId` 的宏子节点 ID 不会逃逸到组件定义，正确入口是修改 `pageId/macroNode.parameter`；组件后代映射为实例覆盖；`setText` 默认保留几何，只有显式 `autoSize:true` 才改宽。宏路由/实例覆盖 8/8、文字几何与输入回归 8/8。

**2026-11-02 自由画布 2D 原生旋转与写时交互守卫（Sprint 4，本机未发布）：** 破解 .rp 原生旋转编码——MyStyle PropList `DOAName 3221225522`（0xC0000000+50，tag6 f64，单位度）。证据链：官方元件库样本（RP9+RP11 Menu Carat=180°×24、Summing Junction=315°）→ 二进制注入探针在 Axure 保存规范重写中存活 → Axure 预览 data.js 输出 `rotation:"15"` 且 styles.css 含 `rotate(15deg)` → 生成管线端到端（spec 15/-20 → 二进制 DOA [15,-20] → Axure 真机开-存-发布全保留）。全链 10 文件：`node.rotation` 属性（MCP setProperties / 检查器「旋转 Rotation (°)」输入 / 画布旋转手柄三入口，与 threeDTransform 可叠加）→ RP/1 语言与 schema（`rotation` 数值属性，34 个节点 shape，经 `rp_schema.py` 生成器再生）→ `proto.py`（vector/image/bare-text/bg/leaf/组字典全部透传）→ `native-scene.mjs` 写出 DOA。声明边界：纯文本元件的旋转在 .rp 持久化但 Axure RP9 预览发布不渲染（平台行为，data.js 实测）；`exportCssPlan` 纯 2D 旋转不再计入 unsupported/光栅化（threeDTransform 维持 `unsupported:css:transform` 披露）。同批：`run_scenario` 可选 `hitTest:true` 真实指针校验（5 新错误码：E_SCENARIO_OCCLUDED/E_SCENARIO_HITTEST_UNAVAILABLE/E_SCENARIO_HITTEST_UNSUPPORTED/E_SCENARIO_HITTEST_RESET_REQUIRED/E_SCENARIO_BROWSER_MISMATCH；explore states 修通 real-browser-pointer）；启动规范化推进 revision+写 normalize 历史+幂等（audit-repairs 18/18）；页面/画板/描边输入接 `bindCommitOnEnter`；MCP 事务回包投影默认紧凑（11191B→2409B，`includeScene:true` 全量不变）；E_INTERACTION_ACTION 25 项候选、E_INVALID_PARENT 容器类型候选、rotate→rotation 别名建议；setInteraction 写时守卫（set-var 未声明变量→E_VARIABLE、值类型不符→E_TYPE，均与导出层同构）。门禁：editing 21/21、source-contract OK、studio-ai 129/129。独立复检七维 22/22（含 3 项修复复测：rotation Enter 双提交、set-var 存在性、值类型）；评分 A/B 背靠背对账 **9.50/10（七维全 ≥9.5）**。改 studio/{commands,scene-resolver,visual-style,node-properties,node-capabilities,authoring-help,interactions,persistence,server,scenario-executors,mcp-adapter,export-rp}.mjs、studio/web/app.js、scripts/{proto.py,rp_language.py,rp_schema.py,native-scene.mjs}、references/rp-language.schema.json（生成器产物）+5 个新测试文件；旧 MCP 连接需重连。证据 `outputs/canvas-fix-20261031/sprint4/`（SPRINT4-REPORT.md/SCORECARD-v5(-B).md/recheck-W8.md/manifests W1-W7）。

**2026-11-01 T-H-6 两条子项复核（组R3，本机未发布）：** `studio_query_nodes view=authoring` 的 `controls` 并非恒空：4341 实测（r2，row 容器 + 锁定节点 + 真实 `setInteraction`）子节点返回 `flow-layout`（`ownerId` 为真实父容器、`parentMode=row`），锁定节点返回 `locked`；交互由独立 `interactions` 字段回读且与写入动作逐字一致。stack/free 子节点按显式 x/y 摆放，`controls=[]` 是正确语义而非交互丢失（`authoring-query.mjs` 注释已澄清；无行为改动）。`editPath operation=import-svg` 修复：原实现只替换 `content`/子路径、保留旧外接盒，实测 60×60 节点导入 300×40 rect 后回读仍为 60×60；现按 `computeVectorBounds` 重算并回写 `w/h`（`Math.max(1, Math.ceil)`，与 `booleanPathOp` 同口径），同例回读 300×40；实例子节点覆盖分支不改尺寸。复现/修复证据：`outputs/canvas-fix-20261031/sprint2/evidence/R3-baseline.json`（pid 47302，r3，fb39118d…）与 `R3-fixed.json`（pid 47342，r3，3e807c8f…）；定向回归 `studio-authoring-query-check`+`studio-node-capabilities-check` 20/20。改 `studio/commands.mjs` 与 `studio/authoring-query.mjs` 注释；服务端行为变更，旧 MCP/Studio 进程需重启；未发布。

**2026-11-01 文档与口径一致性批量修补（组G9，本机未发布）：** 画布试用 T-C-1/T-B-2/T-F-4/T-E-1/T-E-2/T-HR-1 六项已修：describe(rp1) 与 `setInteraction` 契约给出完整 click 动作词表（show/hide/toggle/set-text/set-var/set-panel-state/link/navigate/dataset-*、repeater-*）并声明 **open-link（打开外部 URL）不受 Studio 运行态支持**——提交被拒不写入，外链走完整原生 RP/1（T-C-1）；layout guidance 与 describe(rp1) 边界注明产物路径差异——安全区规则只适用 generate_prototype/空白模板的 phone-shell+home_screen，**addPage 生成裸 box 根**（stack、padding=0、无安全区）（T-B-2）；`studio_prepare_media` schema 自述 `protectedRegion` 为 0–1 归一化坐标（非像素）、`fadeToToken` 为 colors 令牌裸名（T-F-4）；反 slop 六条规则的**触发阈值随度量结果 `slopRules` 返回**——未命中可能只是样本低于阈值（如三卡 w<120、空方块无 icon 子节点），不代表规则失效（T-E-1）；`E_INVALID_COLOR` suggestion 明示 fill/stroke/color **不支持渐变串**，渐变走节点 `gradient` 属性或 `css.background`（已验可写）（T-E-2）；事务摘要新增矢量路径变更类别——editPath import-svg/点编辑等只替换路径数据、外接盒不变时不再误报「无实质视觉或结构变更」（T-HR-1）。改 `mcp-adapter.mjs`（工具 schema 描述），旧 MCP 连接需重连；定向回归 `work/g9-verify.mjs` 11/11、source-contract 2/2、mcp-generate 10/10、design-metrics/diagnostics/operations/rp1-authoring/node-capabilities 全绿；未发布。

**2026-11-01 度量与素材卫生修复（组G7，本机未发布）：** 画布试用 T-E/ER/F 组 10 项发现已修：`studio_design_metrics` 栅格一致性豁免设备画板/root 容器（402×874 不再进 offenders，T-E-4）；`studio_design_anchors` 显式 `pageId`/`pages` 只处理点名页，extract 与 approve 对同页同口径放行（全量扫描仍按 L1 达标线过滤），`approvedBy` 如实记录调用方（MCP 默认 `mcp-ai`，显式传参可写 `human`），同页覆盖保留既有认可标记（T-E-5/T-E-6/T-ER-2）；anti-slop 检查明细的计数与 `slop` 数组一致（headline=数组长度，error/warn 拆分，T-ER-1）；geometry 对比度输出带 `modeNote` 跨模式口径说明——pixel 对重叠文本层标 unknown（不通过），geometry 按层叠乐观判定，两模式结论可能相反（T-E-7，已在输出与本文档双处标注口径）；`studio_prepare_media` 透明 PNG/动图 GIF 转 JPG 返回 `W_MEDIA_ALPHA_DROPPED`/`W_MEDIA_ANIMATION_DROPPED` 警告并在产物元数据记 `sourceFormat`（T-F-1），不存在/非六位颜色的 `fadeToToken` 走 `W_MEDIA_TOKEN_STALE` 警告级并回落 `#FFFFFF` 不再整单硬错误（T-F-2），多裁切逐项隔离——坏配方进 `failures` 不拖垮整单，本单未登记产物一律清理、assets 与响应登记零 diff（T-F-5/T-FR-1）。定向回归 `test/canvas-fix-g7-check.mjs` 20/20、anchors/metrics/pixel-contrast/design/design-workflow 全绿；改 `mcp-adapter.mjs`/`registerAsset` 契约，旧 MCP 连接需重连；未发布。

**2026-10-31 独立审计后的修复正在收口（本机未发布）：** 下方 2026-10-30 的“16/16 全完成”报告已被独立反例推翻，不再作为当前验收结论。合并局部身份/删改丢失、工程字体、RP/1 类型契约与测试外部依赖已修复并复验；补修运行态同名目标隔离、改字重排及离线代码包相应尺寸更新。真实 AI 首轮预试保留 4/10 与失败，正在用实际独立模型试用替换旧脚本“48 次 AI 试用”。最终版本性能和正式对照未完成前，不恢复全完成声明。入口：独立审计（本机文件 `/Users/lilzee/axure-exp/outputs/studio-claim-audit-20261030/AUDIT.md`）、本轮修复记录（本机文件 `/Users/lilzee/axure-exp/outputs/studio-repairs-20261030/REPORT.md`）。

**2026-10-30 自由画布（Studio）16 项工作包全量完成并经独立 QA 闭环验收（本机开发快照，未公开发布）：** 修复 `editing-handoff.tap`（19/20 → 21/21）父子混选拖动超时与受控 Chrome 启动偶发卡顿，完成除 Codex 插件外的全部 16 个工作包：55 个命令详细契约与 282 个属性 × 25 节点类型 × 4 消费面（`canvas`/`runtime`/`native`/`full-rp1`）全显式审计（0 `unverified`）；公开原生回填 `studio_sync_native`（`preview`/`apply`）、便携工程包 `studio_project_bundle`（`export`/`import`/`inspect`）、结构化三方合并 `studio_merge_documents`、可编辑 `path`/`svg` 与四种布尔运算 `booleanPathOp`（`union`/`subtract`/`intersect`/`exclude`，含 RP9 `Shape: 300` 原生可编辑矢量导出与真机保存重开验证）、离线可运行 HTML/CSS/JS 代码包出口 `studio_export_code`（含中继器单列全宽/网格、真实分页/筛选/排序/选中详情联动）；1k/5k/10k 节点 12 格性能全部满足 p95 ≤ 100/250/500ms 与 5k pan/zoom p95 ≤ 33ms；8 题 × 3 轮 × 2 路线 = 48 次完整试用全部通过（`rp1-authoring` 真实写出并编译 `source.rp1`，`repeat-1` 含真机 RP9 GUI 往返）。`test:studio-editing` 21/21、`test:studio-ai` 112/112 全通过；独立 QA 子代理两轮黑盒实测与看图复验给出“满意 / 全部通过（16 / 16）”。当前共 87 个 MCP 工具（28 个 `studio_*` 工具）、493 个打包文件，新 stdio `restartRequired: false`。Windows/Linux 宿主、RP11、任意野生 `.rp` 或手改 HTML 无损回写及外部真人审美未验证。详见 `/Users/lilzee/axure-exp/outputs/studio-completion-20261030/COMPLETION-REPORT.md` 与 `QA-INDEPENDENT-REPORT.md`。

**2026-10-30 RP/1 原生表单与状态样式（本机开发快照，未发布）：** 完整生成器新增 radio/checkbox/combobox（droplist）/listbox，原生初值、单选组、多选初值、布尔/选项取值、set-check/set-selected/set-option、禁用/聚焦与 hover/selected/disabled/focused 状态样式。修复原生控件层级/定义顺序遮挡后续图标，以及参考模型的互斥组取消事件/勾选初态冲突；新增词表构造顺序固定，schema跨进程一致。4页56元件，RP9保存关闭重开后三零，真实ego预览38项断言通过（清空、筛选、无结果、重置及列表多选）；新stdio生成6项、原生专项12+7项、核心18项、既有stdio7项、语言50项、运行期58项与聚合354项/原生11项通过。完整说明 [原生表单](native-forms.md)，范例 `examples/rp-language/native-forms.rp1`；证据 `/Users/lilzee/axure-exp/research-rp/native-forms-20261030/REPORT.md`。只扩展完整RP/1生成，不据此扩展Studio局部入口、RP11、Repeater行内表单或任意GUI改稿导回；旧连接需重连。


**2026-10-30 连续编辑与布局推进：** canonical新增真实grid/跨度/行列间距、right/bottom锚定移动缩放、row等高与切换stack保真；父子选区去重、剪切与等待剪切的粘贴已实现。布局及隔离指针通过，源码AI92/92通过，但最新完整编辑19/20仍有混选拖动超时，尚不能关闭E01或宣称全场景稳定。266字段全矩阵、原生自动回填及后续工程能力继续开放。最新交接和失败见 `/Users/lilzee/axure-exp/outputs/studio-completion-20261030/AGY-HANDOFF.md`；本轮没有新的宿主GUI证明或冻结包。

**2026-10-29 主线继续（本地未发布）：** Studio已补共享字号/间距引用的真实消费及字体回退诊断、宏字号参数与原生子树出口、拖动取消和AI改稿期间的版本保护。手势专项4/4；排版冻结点AI87/87、同步25/25。最新冻结包终验见 `/Users/lilzee/axure-exp/outputs/studio-batch2-20261029/REPORT.md`。这不等于266字段全矩阵、完整连续操作或任意工程自动原生往返全部支持；P02等支线暂缓。原生、浏览器、GUI与审美证据继续分开。

**2026-10-29 原生往返继续推进（本地未发布）：** 在隔离样本中真实RP9改字/移动、保存关闭重开后，与AI独立改稿经完整RP/1合并，稀疏返回原Studio文档；新进程重开、最终RP9加载与原生预览通过。9次公开调用15项检查、原生预览5项；新增GUID身份修复，同步25/25、核心18/18、stdio7/7。新出口保存带SHA的完整Studio作者源。该流程仍需精确比较并回填字段，任意属性/结构的一键往返与完整R01/M01未完成。详情 `/Users/lilzee/axure-exp/outputs/studio-batch2-20261029/r01-native-bridge/REPORT.md`；公开流程见 `docs/studio-native-roundtrip.md`。

**2026-10-29 第二批本机验证推进（本地未发布）：** 命名版本/恢复预览、有界历史/检查点、共享选区、持久长操作/取消与统一问题定位已接入；500次编辑、两条14步GUI/新stdio链通过。新增按节点/字段/阶段/消费面发现与唯一行模板源，画布实际绘制并更新所有行；20项浏览器→RP9保存重开→原生预览试用通过。当前AI80/80、stdio7/7，新stdio83工具/24 Studio且指纹一致。266属性全矩阵、R01 GUI回填、完整连续编辑、规模/携带/合并、矢量、代码出口和最终对照仍未关闭；无整体领先或用户审美认可证明。本对话旧连接实查需重连，原4326/4502未动。证据 `/Users/lilzee/axure-exp/outputs/studio-batch2-20261029/REPORT.md`；baoyu调研 `/Users/lilzee/axure-exp/outputs/baoyu-design-review-20261029/REPORT.md`。

**2026-10-29 第一批已落地、第二批持续推进：** 五套可编辑参考、六阶段上下文与工程设计决定已接入公开接口，参考6页359原生元件，7剧本70原生预览断言在RP9保存重开后通过。同brief三构图九张状态图已看图和实点；三类公开入口功能试用第三次调用写稿（熟悉调用者，非独立盲测）。当前53个命令/别名详细契约共用校验；266属性消费矩阵和后续工程项仍在推进。命名版本、恢复预览、可撤销恢复与历史窗口正在第二批验收，尚未关闭H01。完整进度见 `/Users/lilzee/axure-exp/STUDIO-ROADMAP.md`，证据 `/Users/lilzee/axure-exp/outputs/studio-batch1-20261028/REPORT.md`，公开用法 [阶段创作与决定](../docs/studio-stages.md)。未发布，旧4326和演示4502未动，旧连接须核对运行指纹。


**2026-10-28 自由画布 AI 创作闭环已扩展（本地未发布）：** 新增按需 `studio_describe`、语义源目标查询、RP/1局部insert/update，复用事务/撤销/恢复/原生导出；修复日志覆盖、丢包重发、后代ID粘贴、跳页/目标引用、面板与文字hug、字号120/非默认字体/spacer。两轮独立试用保留原始5/10与7/10评分，原调用者复测12次正常回包给8/10（非盲测）；第二轮自主RP/1创作两页378词原型，写入失败0、语义12步33断言与浏览器三态10断言通过，2页87原生元件、77源节点native-editable。第二轮仍暴露的按钮默认配色、浏览器契约、导出超时及native_ahead已继续修复；新stdio同稿导出约3秒正常回包、deep verify为in_sync；另修复长短画板切换的截图合成帧截断。34项AI专项、62项画布回归通过；最终两页另完成RP9保存关闭重开、原生预览14步35断言。81工具/22 Studio工具、129文件指纹；旧连接须重连，原4326未重启。无任意工程无损双向、跨平台、GUI手工编辑或用户审美认可证据，不能称全面超过OpenPencil。 [公开用法](../docs/studio-ai-authoring.md)，本地证据 `/Users/lilzee/axure-exp/outputs/canvas-ai-moat-20261028/REPORT.md`。

**2026-10-27 AI任意构图与多状态预演已落地（本机快照，未发布）：** 现有 `studio_design_explore` 接收AI自写 candidates/states，在隔离工程返回真实实点联系图，默认保护内容、事件与有效继承显隐；纯装饰显隐允许变化，看图后用选稿 applyWith 提交，源稿不变。修复隐藏后代泄漏、点击别名不一致、未知/零断言假通过和无中间断言的连续点击抢跑；公开schema与上下文补齐调用及padding坐标说明，Studio服务/前端纳入指纹。独立试用20次Studio调用完成三构图×三态，看图选稿并实点；最终1页46元件、27语义节点原生可编辑、三零，RP9保存重开和5次点击10条断言通过。相关回归64/64、核心18/18、stdio7/7、创作流程18/18。新stdio80工具/21个Studio工具、120文件指纹一致；旧连接需重连，原4326未重启。无GUI手工编辑/用户视觉认可，无RP/1同题效率A/B；更多构图探索的旧待办由本条覆盖。 见[调用与边界](../docs/studio-candidates-20261027.md)；证据 `/Users/lilzee/axure-exp/outputs/canvas-ceiling-20261027/REPORT.md`。

**2026-10-27 编辑能力与画面对照已落地：** 本目录新增 `editNodes` 关系/批量编辑和版本绑定的截图对照，修复 padding 回写偏移、新页默认布局与自动适应、旧警告、文字结束编辑误拖及本地命令并发；小缩放下的边中点手柄不再盖住文字中心。新增专项10/10，核心18/18、像素14/14、stdio7/7、CSS9/9、工作流/修复21/21。拾词副本51处样式改稿52→2项命令、7141→1213字节，同为一次事务；重启后8步浏览器流程通过，9页361元件原生导出三零。新MCP80工具/21个Studio工具、restartRequired:false，当前旧连接须重连；原4326未重启，无新增Axure宿主/GUI编辑证据，未发布。原始试用中的拖拽、新页布局、警告与页面定位问题已由本轮修复覆盖；更多RP/1增量/构图探索仍未实现。见[本轮实现与验收说明](../docs/studio-editing-20261027.md)，原始证据在本目录 `outputs/canvas-editing-20261027/`。


**2026-10-27 Studio质量层续优化（本机开发快照）：** 默认度量/看图评审使用真实浏览器原图、底图与字形掩膜测最弱核心笔画；失败明确回落geometry及原因。支持已验透明度、渐变/遮挡/裁切、currentColor、DPR/滚动/手机壳及缩小字号。专项14/14、反攻击16组、核心18/18、stdio7/7、CSS9/9、工作流3/3，独立6脚本70节点判定通过；描边/叠字/画板外unknown且不通过。修复计划/探索为离线geometry投影，未新增Axure宿主证据、未发布。当前实现位于本目录本地main，旧4326工程未重启。见[当前交接](../docs/HANDOFF.md)。

**本机 MCP 安装更新（2026-10-27）：** 用户授权后，已将包含 Studio B 画布、参考与看图改稿流程的完整程序安装到 `/Users/lilzee/.zcode/skills/zee-axure`。337个程序包文件逐项SHA核对，完整旧安装已备份；安装目录核心17/17、stdio7/7、Studio33/33，独立新stdio安装烟测8/8（74工具/15个Studio工具、B界面、共享编辑/撤销、版本截图、参考图片、6页294元件原生导出三零）。版本号仍为0.2.1本地开发快照，未发布。当前对话旧连接需重连；新连接的 `runtime_info.restartRequired` 为false。安装报告位于工作仓库 `outputs/mcp-install-20261027/REPORT.md`。本轮不增加Axure GUI或跨平台证据。下方“未替换正式程序”均为当时的历史状态。

**Studio B 深色专注画室（2026-10-26，仅工作仓库源码）：** 用户已选定B；真实工作台使用深灰浮动面板、图层搜索、按选择组织的属性、历史入口与底部工具坞，保留原文档/命令/撤销/预览/导出链。独立截图页临时隐藏编辑器控件，PNG像素检查通过；UI15/15、日常编辑25/25、相关专项33/33，6页294元件导出三零。4326已运行新界面；正式MCP程序未替换。证据 `verification/studio-workspace-b/REPORT.md`；本轮不新增Axure宿主验收。

**Studio 参考与看图改稿升级（2026-10-26，仅工作仓库源码，正式程序未替换）：** 新增 `studio_get_design_context`、`studio_prepare_media`、`studio_review_design`，当前源码74工具/15个Studio工具；冻结栖羽参考，按题材选择；9种摄影配方逐字节重放，原图/来源/保护区/底色令牌保留；素材登记与节点挂载同事务撤销；返回实际MCP图片，旧版本观察拒收，模型评审不等于用户认可。装饰定位、根背景、填色label误报、中文空格预览、iPhone17岛/底条已修；附带修复repeater设计视图缺数据字段和交互模式错页截图。专项32/32、核心17/17、stdio7/7，栖羽浏览器/RP9各77/77；三题9页及旧首页模板对照流程通过，12页430元件三零，3种装饰实际DOM误差0px且点击通过。三题视觉待用户选择，无新增GUI手工改稿证明。操作入口 `/Users/lilzee/axure-exp/zee-rp/docs/studio-design-workflow.md`，证据 `verification/design-workflow/REPORT.md`；旧MCP连接需重连到开发源码才有新增工具。

**Studio 顶部安全区修订（2026-10-26，仅开发版本）：** 内置领域模板、视觉探索与新建手机画布预留60px顶部区域，探索可用性检查阻止文字/交互进入该区域。真实画布与RP9预览导航均从60px开始、无灵动岛重叠；专项18/18、五方向5/5、编辑25/25通过。既有手工文档不自动重排；工作仓库证据见 `verification/five-directions/SAFE-AREA-FIX-20261026.md`。

**Studio 五项能力审查后修复（2026-10-26，工作分支 `feat/free-canvas-v1`，尚未替换正式 MCP 程序）：** ST-1～3、SP-1～7共10项已修复，17项专项回归、五方向5/5、日常编辑25/25通过。视觉探索保留必备内容、0/1/N列表、非跳转行为与唯一ID；契约执行Unicode code point长度约束及覆盖约束，升级遍历组件定义与插槽；交互定义变化须重新验收，依赖不确定时保守扩大场景。macOS排版使用CoreText shaping；32样本行数/高度、30实际基线（最大0.5px）及19单行宽度通过，两段原失败文字误差均小于0.01px；maxLines经真实画布/Axure显示验证。12个语义模板×3领域=36结果，另有1条共同连续业务流×3领域×3层=9结果；其余模板无操作脚本时返回unsupported，不能称12模板三层全通。每次运行独立目录，保留失败副本与GUI日志。详细契约见 [Studio验收说明](../docs/studio-acceptance.md)，工作仓库证据位于 `verification/five-directions/FINAL-REPORT-FIVE-DIRECTIONS.md`。自动宿主证据限本机macOS+RP9，未新增GUI手工编辑证据。

**Studio 浏览器高级 CSS 与导出边界（2026-10-26，尚未替换正式 MCP 程序）：** 浏览器节点支持独立 `css` 视觉属性、多层渐变、滤镜/模糊、遮罩、混合与 2D/3D 变换；按文档层级渲染，支持变换内拖拽和 CSS 历史。RP9 导出时单独生成装饰 PNG，并明确报告组/文字效果和实时背景依赖的降级；不删除浏览器 CSS。已验专项 8/8、编辑回归 25/25、真实 RP9 导出与保存重开，证据边界及使用方法见 [浏览器效果与导出](../docs/studio-browser-effects.md)。

未发布工作改动（2026-10-25）：图片圆角/透明度以嵌入 Alpha PNG 生效，现代手机壳以四个局部角部遮罩遮住内屏外内容；居中单 label 继承文字居中，显式对齐保留；tab-bar 支持 underline/dot/none、activeVariant、justify、itemFlex 及激活/非激活颜色。静态状态图增加视口/内容尺寸。当前测试与宿主验证范围见 [试用反馈复验](../docs/authoring-feedback-20261025.md)；字体与静态预览限制见 [视觉创作](visual-authoring.md)。

发布版本 0.2.1，2026-10-25。下列结论仅适用于各自记录的样本与验证层级。

2026-10-25 GitHub #1/#2：新增已有原生全局样式的查询、级联改名及批量绑定（CLI/MCP），同步基样式 GUID、MatchInfo 与 StyleCache，按库身份隔离同名外部引用；默认保留局部覆盖，可显式清除格式覆盖。全局样式定义须先由 Axure 创建，不提供凭空注入接口；含对象/包引用的复杂样式拒绝。合成 RP/RPLIB 回归 8/8、真实 stdio 三接口通过；RP9 单元件样本加载、保存、关闭重开后样式名与几何保留，无伪星号。只改定义的对照件确认文件残留旧引用名，但 RP9 同样无星号，未复现报告中的星号症状。母版/面板状态为结构证据，未推广 GUI 结论。见 [样式流程](custom-styles.md)。

2026-10-24 问题报告修复：源码深度上限为 160 层 JSON 容器（提前 E_DEPTH）；校验 palette 六位十六进制颜色、设备名、显式 views selector、statecharts 形状/初态/转移状态；普通元件 load 事件拒绝。statecharts 保留为 IR 元数据，不自动生成宿主状态转移；实际动作仍须显式声明。用法见 [README](../README.zh-CN.md)，实际发布检查见 [verification](../docs/verification.md)。

| 能力 | 当前范围 |
| --- | --- |
| 自由画布 Studio（C01–B01） | 13 个 `studio_*` MCP 工具（2026-11-08 收敛，2026-11-14 总 MCP 工具收敛为 30 个）与 CLI `studio/cli.mjs`：`studio_open_project`（工程入口）、`studio_describe`（55 命令契约 + 节点属性四消费面值域矩阵按需发现）、`studio_command`（唯一写入口：commands/rp1 片段二选一，写前拦截非法 `shadow`/单边边框字符串，批处理步引用 `as`/`{"$ref"}`）、`studio_inspect`（nodes/authoring 默认投影、full 完整解算节点、context 会话、contracts 契约）、`studio_screenshot`（版本绑定像素 + `panelStates` 无副作用多态面板预览）、`studio_export`（rp\|code\|bundle 三出口，`shadow` 预设与 CSS 单边边框自动转换）、`studio_history`（undo/redo/命名版本）、`studio_design`（metrics/pixel_contrast/anchors/content_plan/fix_plan/explore/review，默认对齐最新 `appliedRevision`）、`studio_scenario`（交互剧本+12 验收模板，`hitTest:true` 支持跨页指针重放与桌面宽画板适配）、`studio_media`、`studio_merge`（三方合并+支持异步的原生回填）、`studio_operations`。真实 2D `grid`/锚定/等高/旋转/剪贴板/父子混选连续编辑、1k/5k/10k 节点增量渲染（p95 ≤ 100/250/500ms，5k pan/zoom p95 ≤ 33ms）、可编辑 `path`/`svg` 与四种布尔运算（含 RP9 `Shape: 300` 矢量导出）不变。见 [架构](../docs/architecture.md)、[节点能力](../docs/studio-node-capabilities.md)、[代码出口](../docs/studio-code-export.md)。 |
| 创作与诊断工作流 | `prototype_recipe` 提供 9 套原型范例（含 `native-gestures` 与 `carousel-slider-captcha`）；`generate_prototype(recipe)` 支持零 JSON 缩进事件与 `verify: true` 一站式 Chrome 自验并保留独立源码；`revise_prototype` 串联最小补丁、原生漂移检查、三方合并、生成及新基线；`diagnose_prototype` 统一源码批量诊断（`mode:"diagnose"`）、静态表达式/依赖/刷新事件解释（`mode:"binding"`）与图片重建结构审阅（`mode:"image"`）；`export_prototype` 与 `verify_prototype` 负责官方 HTML 导出与 Chrome 真实交互验证；`runtime_info` 返回活动服务与磁盘指纹、工具清单指纹及 Python 图片依赖。见 [创作说明](authoring-workflow.md)。 |
| 图片转布局与 MCP | `trace.mjs` 与 MCP `generate_from_image` 支持 OCR、几何卡片/分割线/圆形识别、独立图标与擦字媒体切片（持久化于 `<output>.assets/`）、单行替换超宽自动扩宽、RP9 原生二进制直生（支持 `page` 命名）、`visualDiff` 薄页/宿主窗口像素差分、`.baseline.json` 保护及 `sync_prototype` 导回；需 macOS Vision、Swift 与 Python 包。复杂图像并非全部矢量。 |
| 原生读写与只读直查 | RP9/RP11 版本感知读取与编辑（含跨动态面板 `set-text` 目标全量 GUID 解析）；MCP 收敛为 5 个原生工具：`axure_open`、`axure_save`（省略 `as` 返回会话状态快照，支持 `cleanup: true`）、`rp_inspect`（统一 `overview`/`locate`/`widget`/`interactions`/`verify`/`styles`/`state` 七种零副本只读视图，支持传 `path` 直查而不切换活动会话）、`rp_patch`（统一会话链或独立文件的文字、富文本、改名、几何、局部样式及全局自定义样式改名/重绑）与 `rp_command`（`describe`/`run` 调度全部 40 个底层 CLI 命令，含 `diff-rp`/`repair-rp`/`downgrade-rp`/`build-library` 与 `add-interaction` 批事务）；`rp_patch`/`rp_inspect` 支持直接按 RP/1 逻辑 `id` 定位元件。 |
| RP/1 | JSON/`.rp1` 文本语法（支持全组件 `[fillxhug]` 零算高自动测量、`stat-row`/`list-item`/`card` 内联简写、`panel tabs=[...]` 自动分段栏、面板状态 `children` 简写嵌套在 `phone-shell` 等宏内前置归一化免手写 `root`、顶层 `tabBar`/`tab-bar:` 自动注入各页并吸底、`tokens`/`palette` 多行保留、`# 注释` 保留、`component <Name>(...)` 一等定义、`device: "iphone-17"` 等现代手机预设、`panel`/`tab-bar`/`nav-bar`/`progress-bar`/`phone-shell` 宏、`visible: false`/`hidden: true` 初始隐藏、`paragraph` 作为 `set-text` 目标、`@panel/state/widget` 或 `panel.state.widget` 跨作用域引用、嵌套 `stack` 相对父容器坐标、显式坐标 `button`、无子元件透明热区 `box`、`+onClick={...}` 与 `goto`/`link`/`navigate` 简写、拼写纠错建议及行列号 `sourceSpan` 诊断）、类型/引用检查、布局、主题、组件、输入、面板、中继器、数据、表达式及规则。近期原生行为证据限 macOS RP9 指定样本。 |
| MCP 完整原型生成 | `generate_prototype` 接收 RP/1 `spec` 对象或 `source`/`sourcePath`（`.rp1`/`.json`），支持 `async: true`（配合 `jobs` 工具 `list`/`get`/`cancel`）、默认本地工作目录自由读写（保留 `AXURE_PROTECTED_PATHS` 红线与可选 `AXURE_STRICT_WRITE_ROOT=1` 严格沙箱）、默认 `autoHeal: false`（与 CLI 一致；显式开启会完整重验并回退新增错误，审计记录变更）、相对/绝对/`"auto"` `output`、`overwrite: true`、`compact: true`、`template` 显式空白模板、顶层 `previews` 速查表（含 `contactSheet` 多页总览图与过滤 `_fill` 后的 `statesSheet` 状态总览图）及旧 `.build-*` 自动清理；完成 RP9 多页装配、跨页引用、结构与事件覆盖检查，写出 `<output>.baseline.json` 并返回文件、页面标识及带行列号/源码片段的诊断。已验三页（零警告通过 `strictAudit`）及「知序」十二页（69 个恢复交互控件、RP9 GUI 改稿保存重开、导出 HTML 12 页零断裂 `_img` 及 17 项业务流/递归倒计时断言）。见 [用法](mcp-prototype.md)。 |
| 元件命名 | RP/1 显式 `name` 写入 OUTLINE，缺省保留稳定内部名；中文/空格/符号/重名及面板、行模板已验结构。快捷 CLI `name-widget --name ... --to ...` 和 MCP `rp_patch`（`name`/`newName`）支持直接或批量改名，重名用记录/对象 ID 消歧。RP9 指定样本已验保存重开与改名后的交互预览。 |
| 详情选择 | 指定样本的连续新增、修改、删除已验；selection-scan 仍是运行时 O(n) 扫描。选中行快照不代表全数据集跨页持久化。 |
| RP/1 母版 | 基础文字、按钮、输入与导航；页面 slot 注入同 ID 占位容器，内容保留为独立页面元件（可含面板/中继器）。移动外壳共享宽度、机壳坐标与页面分组层级已验；两页 RP9 保存重开、列表选择 → 详情、computed/views 与 slot adaptive 真实预览通过。共享母版本身含动态面板/中继器仍明确拒绝。 |
| RP/1 自适应 | 页元件有限数值 x/y/w/h 覆盖（含页面 slot）；check 校验覆盖键、视图、类型、尺寸和位置，master/panel/repeater 模板内覆盖拒绝。原生预览已验 slot 文字随 390/1440px 视口切换为 300/900px，不承诺任意响应式重排。 |
| 导回与三方合并 | MCP `sync_prototype`（`status`/`lift`/`merge`/`rebuild`）与 CLI `lift-rp`/`merge` 基于 `<output>.baseline.json` 支持文字、改名、几何 (`x/y/w/h`)、样式 (`fill/stroke/color/radius/fontSize`)、增删元件及无条件单 Case `OnClick` 的导回与三方合并；覆盖删除 vs 修改冲突、页面重排后稳定归属、嵌套容器单次坐标换算、语法糖与标准字段统一冲突键及布局门禁拦截（`E_MERGE_LAYOUT_GATE`）。不承诺任意工程无损往返。 |
| HTML 辅助 | 浏览器提取 DOM 几何样式后映射规格；不是完整网站业务迁移器。 |
| 渐变填充 | 当前以 2× 位图（ImageBox）写入原生，视觉一致但参数不可在 Axure 内再编辑。矢量渐变需先取真值：`node tools/probe-gradient-fill.mjs <sample.rp>`，样本须由 Axure 手绘渐变后另存。 |
| `stack` 约束 | `after`/`afterGap`/`alignX`/`pin` 四类约束编译期解析为坐标；`z` 控制栈内绘制顺序；非法 after 引用和 alignX/pin 值报编译错误，非 stack 父容器使用约束会告警。 |
| `icon` 节点 | 内置原创图形渲染为独立 PNG ImageBox，支持颜色与尺寸；常用 search/plus/check/home/book/heart/star/clock/arrow-left。未知名称报 E_ICON_NAME。可改图片位置/尺寸和替换素材，内部路径不是原生矢量。 |
| 设计期查询 | `python3 scripts/proto.py tokens` 打印字号/字重/圆角/间距令牌表与文字墨迹规则（墨迹在声明盒内垂直居中，高≈1.3×字号，带 fill/stroke 另加 8px）；`gradient`/`shadow`/`aurora`/`noise` 会渲染成嵌入位图并以 ImageBox 写入原生（Axure 里是图片对象，渐变参数不可再编辑）；只有 `backdropBlur` 采样静态背景，叠在动态内容上会失真并给出告警。 |
| 进度条绑定 | 沿用 11 档（每 10%）原生动态面板；百分比文字与填充共用完整数值表达式和依赖，支持文本数字、同页更新及进入/返回页面刷新。macOS RP9 五条进度条与跨页考研样本已验保存重开后的原生预览。 |
| 验证 | 结构、模拟、表达式 Oracle、实际预览、GUI 修改及保存重开分别记录。 |

2026-10-24 复测补丁：所有容器校验 after 兄弟引用，普通字号和 spans 字号限制为 (0,72]，letterSpacing 非负；表达式末尾诊断不再暴露 None。

2026-10-24 第三轮工作流补丁：运行期 data-add 行表达式可用 revise，stdio revise 支持 async/dryRun jobs；成功改稿发布 `<output>.assets/` 并删除 `.revision-*`，保留可用预览、报告与基线。inspect/edit/rename/geometry/style 的 target 支持对象和 JSON 对象文本；generate/sync/review 的双态 spec 同样对齐。read_interactions 支持拥有者分页、nextOffset 与 widget 过滤，响应目标约 20KB（单个拥有者保留完整树）；RP/1 原生生成清除模板 OnLoadVariable，旧规格依赖它的路径保留。

第三轮分页复测补充：read_interactions 提供统一 `items` 和实际条数 `returned`，覆盖页面事件、顶层/嵌套元件及母版；`contained` 保留嵌套元件语义。混合 11 项样本验证省略 offset/limit、offset=0/1/2/5/10/11/12 和 nextOffset 全量遍历，无遗漏、无重复。

本机 2026-10-24 问题报告复验：44 项语义定向检查、正式目录真实 stdio 30 项、原始 122 个探针均无裸崩溃；starknow 5 页默认/显式自愈严格生成均通过，自愈新增 5 处错误会回退，IR 与布局保持一致。仅属编译、结构与传输证据，未新增 GUI 或原生预览验证。

本机 2026-10-23 创作工作流复验：新入口 18/18、六题脚本场景 6/6；三套范例的 RP9 保存重开与实际预览通过。脚本计时不代表独立 AI 创作效率。图片额外样本首次自动往返超时，原生保存后另副本重试通过；未验证图片实际预览。

历史 90 轮 GUI 证据未全部达到新门禁，历史首次成功申报 83/90 保留，外部真人试用为 0。不发布“100 分”或“任意场景全部可靠”的结论。

导回边界：条件、多 Case、禁用事件/Case/动作或缺少条件元数据时明确拒绝（`E_UNSUPPORTED_NATIVE_INTERACTION`）；只确认无条件的单 Case 可以展开。`prefer=native` 不绕过无法表示的原生语义，`prefer=source` 表示明确舍弃未支持的原生改动。源码删除后要保留原生修改，需先恢复源码节点；父布局同时变更、锚定移动或无法映射的新增容器不猜测归属。

模板、官方元件库与运行时由使用者本机提供；系统字体只在本机调用。移动示例使用原创简化几何，设备名称仅作规格兼容别名。

## Studio 文字对齐

Studio 的 `label`、`paragraph`、`badge` 和 `button` 可将 `textAlign` 的左、中、右对齐导出到可编辑的 RP9 文本，普通文字和富文本使用同一条对齐规则。完整 RP/1 使用 `align`。
