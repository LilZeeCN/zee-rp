# RP/1 原型语言参考

RP/1 用一份严格 JSON 源码描述页面、组件、数据、状态和交互，编译为可编辑的 Axure RP 9 工程。它有独立类型检查、稳定的逻辑身份、语义 IR、编辑器 Schema 和原生后端。旧版无 `language` 的 Spec 继续使用原入口。

首次使用先读 [SKILL.md](../SKILL.md) 速查，本手册保留标准 AST 与缩进 `.rp1` 的详细契约。

当前契约：`language: "rp/1"`，`target: 9`，`irVersion: 2`。语言标识保持兼容，IR 版本随编译器能力演进。RP/1 是本项目的语言，不是 Axure 官方产品。

## 从源码到原型

```sh
# 仅检查：标准库即可，不需要字体、Pillow、Axure 或 GUI 权限
node scripts/proto.mjs check --spec examples/rp-language/runtime-inventory.json

# 编辑器补全与源码格式
node scripts/proto.mjs schema --out ./rp-language.schema.json
node scripts/proto.mjs format --spec ./source.json --out ./formatted.json
node scripts/proto.mjs format --spec ./formatted.json --check

# 编译布局、IR、审计与预览；再生成原生工程
node scripts/proto.mjs generate --spec examples/rp-language/runtime-inventory.json --out-dir ./bundle --out-rp ./inventory.rp
node scripts/proto.mjs build-rp --plan ./bundle/compile-plan.json --out ./another.rp
```

输出路径应为新路径；`.rp`、格式化文件和 Schema 输出都拒绝覆盖已有文件。`format` 不改名、不改语义、不排序动作。源码可添加 `"$schema":"../../references/rp-language.schema.json"`（路径相对于源码）；编辑器结构补全由 Schema 提供，类型、引用、循环和宿主限制以 `check` 为准。

完整样本：`booking.json`（三页预约）、`approval.json`、`inventory.json`（编译期列表）、`survey.json`、`course.json`、`visual.json`、`runtime-inventory.json`（运行期 CRUD/筛选/排序/分页/输入/变量）、`nested-panels.json`（两层状态与跨容器取值）、`panel-data.json`（空数据、双实例与面板内数据保留），以及基于统一产品模型 (`product`) 的完整业务链路：`lost-and-found.json`（校园失物招领工作台）、`equipment-loan.json`（实验室设备借用台）、`repair-workorder.json`（园区设施维修工单台）。均在 `examples/rp-language/`。

## 最小程序

```json
{
  "language": "rp/1",
  "target": 9,
  "variables": {"count": {"type": "number", "value": 0}},
  "pages": [{
    "id": "home", "name": "计数", "canvas": {"w": 480, "h": 320},
    "root": {"type": "box", "id": "root", "layout": "column", "padding": 24, "gap": 16, "children": [
      {"type": "label", "id": "value", "text": {"fn": "text", "args": [{"variable": "count"}]}},
      {"type": "button", "id": "add", "text": "加一", "on": {"click": [
        {"type": "set-variable", "variable": "count", "value": {"op": "+", "left": {"variable": "count"}, "right": 1}}
      ]}}
    ]}
  }]
}
```

## 文件与类型

顶层字段包括 `$schema,language,target,name,theme,palette,tokens,domain,device,shell,static,strictAudit,devMode,product,models,datasets,variables,computed,statecharts,transactions,invariants,components,views,rules,masters,adaptiveViews,pages`（至少包含 `pages` 或 `product.views`）。未知属性是错误，并尽可能提示近似名称。主题见 [Schema](rp-language.schema.json)；领域为 `web,mobile,doc,test`。`canvas` 写在页面内，顶层不声明 canvas。未知 device 报 E_PROPERTY 并列出合法值；palette 值严格使用 #RRGGBB。源码最多嵌套 160 层 JSON 容器，超过报带深度与指针的 E_DEPTH；文本拒绝 NUL 等控制字符，保留换行、回车和 Tab。

标量类型是 `text,number,boolean`。数字字面量必须有限；布尔值不是数字。JSON 不接受重复属性、NaN 或 Infinity。模型的每行数据必须完整且严格匹配字段类型，不隐式补入业务默认值。

```json
{
  "models": {"Item": {"id": "text", "title": "text", "qty": "number", "active": "boolean"}},
  "datasets": {"items": {"model": "Item", "rows": [
    {"id": "i1", "title": "笔记", "qty": 3, "active": true}
  ]}},
  "variables": {"selected": {"type": "text", "value": "i1"}}
}
```

变量属于工程，必须声明类型和初值；数据集声明是编译输入。两个 Repeater 使用同一数据集时，各自持有一份初始数据，运行期修改互不传播。数据不会写回 JSON，也不提供外部数据库持久化。

## 身份与引用

页面至少声明 `id,root`；省略 name 时取 id。省略 canvas 时，声明 device 的页面采用对应屏幕尺寸，例如 iphone-17 为 402×874；没有 device 时 web/doc 默认 1440×900，其他领域默认 375×812。canvas 也接受 `[w,h]`，值为内容尺寸（设备外框带 `(20,20)` 装配偏移）。标准节点使用 `id,type`，Sugar 可用元件名键同时声明二者。标识符匹配 `[A-Za-z_][A-Za-z0-9_-]*`。

普通布局容器不引入作用域。组件实例、编译期重复项、面板状态和运行期行模板分别引入作用域。`{"ref":"status"}` 从当前作用域逐级向外查找；完整路径例如 `{"ref":"home/editor/editing/field"}`。

运行期行模板路径为 `页面/中继器/item/元件`。行元件只能从自己的模板内引用；页面外部操作 Repeater 或用变量表示选择项，不能把动态行当作一个全局控件。

显式 ID、组件实例 ID 和重复键不变时，改显示 `name`、插入无关兄弟或重排初始数据不改变逻辑身份与内部后端名称。`name` 写入原生 `.rp` 的 OUTLINE 元件名；交互先按稳定身份装配，再写入显示名，引用始终用 ID。显示名允许中文、空格、符号和重名；换行转空格并去除首尾空白，空名称回退内部名称。`symbols[].display` 保存显示名，`symbols[].name` 及 compile-plan 内部 trigger 保持稳定，单独改元件显示名不改变 `semanticHash`。内部 scene JSON 继续使用稳定名，build 结果的 `sourceMap[].native` 给出实际记录与对象 ID。原生 GUID 每次分配，不保证 `.rp` 字节相同。

## 编译期表达式与组件

`{"$":"item.title"}` 读取组件参数或编译期重复项；`{"format":"名称：{item.title}"}` 格式化标量路径。格式转换器、任意代码和 `eval` 不支持。

```json
{"components": {"Title": {"params": {"value": "text"}, "root": {
  "type": "label", "id": "title", "text": {"$": "value"}
}}}}
```

使用 `{"type":"use","id":"first","component":"Title","args":{"value":"首页"}}` 实例化。参数可以是标量或模型；无参数组件可省略 `params`。缺参、多参、类型不符或递归实例化报错。组件正文在实例化时检查；`use` 不接受额外布局覆盖。

`{"type":"repeat","id":"cards","dataset":"items","as":"item","key":"id","template":{...}}` 在编译时展开静态元件。键须为非空唯一文本；这与运行期 `repeater` 是两种明确的执行方式。

## 布局与视觉

| 原语 | 属性 |
|---|---|
| 通用 | `x,y,w,h,flex`；宽高支持非负数、`fill,hug,auto` |
| `box,card` | `layout,padding,gap,align,justify,equalHeight,columns,columnGap,rowGap,children,fill,stroke,radius` |
| `label,paragraph` | `text,fontSize,fontWeight,color,align,letterSpacing`；段落另有 `lineGap,lineHeight`。纯文本 label 自动宽度计入字距；多行/富文本须核对盒宽与实际预览 |
| `button,badge` | 文本属性及 `variant,fill,stroke,radius` |
| `input` | 原生 TextBox：`value,placeholder,native,fill,stroke,radius,fontSize,fontWeight,color,align,textPaddingX`，支持 `size/weight` 别名；`native:false` 拒绝。背景矢量可编辑，TextBox 透明覆盖其上；提示文本与实际值独立 |
| `divider` | `direction,color,fill` |
| `image` | `src` |
| `dynamic-panel` | `states:[{id,root}]` |
| `repeater` | `dataset,key,template,rowHeight,rowGap,pageSize` |

**全局底导航：** 顶层 `tabBar` 自动注入到没有自定义标签栏的页面时，普通页面按画板底边放置标签栏，并从内容区域预留标签栏高度。同尺寸的空态、短页和长页不会因为内容多少产生不同的导航纵坐标。Studio 和原生 RP 文件都按画板坐标放置标签栏；这不等于在不同浏览器窗口高度下固定到视口。原生试稿开启严格检查时，内容超过预留区会被拦下，较长页面建议拆页。页面 `tabBar:false` 和显式编排的局部 `tab-bar` 仍由作者控制。

布局为 `row,column,stack,grid`。颜色是已知 `$token` 或 `#RRGGBB`。输入初值为 `value`，不承诺原生 placeholder。运行期文本绑定默认填充可用宽度；初始内容由初值求出，避免空表达式挤成极窄控件。运行期内容变长不会重新运行离线布局，应声明足够尺寸。

面板可递归嵌套；状态 ID 归所属面板，跨层文字赋值、取输入和切换父面板可通过明确引用表达。当前行为证据覆盖两层面板，不将递归实现等同于任意深度已验收。

段落的 `lineHeight` 表示每行总高度，`lineGap` 表示实际字体墨迹外的额外间隙；二者同时存在时使用 `lineHeight`。`lineGap:6` 不再表示 6px 总行高。固定 `h` 保留，`hug/auto` 按内容测量；`w:"fill"` 在父容器分配宽度后断行。固定高度不足、墨迹越界或状态内重叠会进入结构审计，不通过缩短文案掩盖问题。旧程序若有意把 `lineGap` 作为行高，应迁移到 `lineHeight`。

布局审计按页面、面板状态、行模板分别列 scene、结果和覆盖分母；互斥状态不叠加。零适用四态对象报告 N/A，百分比为 null；完整性及是否执行应读取 sceneCoverage 和对应结果，不把 N/A 当成已检查 100%。

## 有类型的运行期值

运行期值可用于 `label/button/badge.text`、`set-text.text`、`set-variable.value`、条件，以及数据动作中的单元格、谓词和更新值。

| 写法 | 类型和含义 |
|---|---|
| `"文字"`, `12`, `true` | 标量字面量 |
| `{"variable":"count"}` | 已声明变量的类型 |
| `{"widget":{"ref":"field"}}` | 同页控件的文本，类型 `text` |
| `{"item":"qty"}` | 当前行或数据动作目标行的模型字段类型 |
| `{"op":"+","left":...,"right":...}` | 数字算术；支持 `+,-,*,/` |
| `{"op":"==","left":...,"right":...}` | 同类型相等/不等；`>,<,>=,<=` 仅数字 |
| `{"op":"&&","left":...,"right":...}` | 布尔逻辑；支持 `&&,||` |
| `{"fn":"text","args":[...]}` | 一个标量转文本 |
| `{"fn":"number","args":[...]}` | 一个文本或数字转数字；不可转换的文本为 `0` |
| `{"fn":"not","args":[...]}` | 一个布尔取反 |
| `{"fn":"lower/upper/length","args":[...]}` | 实际函数名取三者之一；一个文本转小写/大写/长度 |
| `{"fn":"concat","args":[...,...]}` | 至少两个文本拼接 |
| `{"fn":"contains","args":[文本,片段]}` | 是否包含字面片段，返回布尔 |
| `{"fn":"remove","args":[文本,片段]}` | 删除首个字面片段，返回文本，不解释正则 |

结构化算术 AST 的 `+` 仅接受数字。文本表达式语法糖（如 `="前缀" + $n`）允许字符串拼接：任一操作数为 text 时编译为 `concat`，其他标量经 `text()` 转换；纯数字 `+` 仍为算术。显式显示库存可用 `{"fn":"text","args":[{"item":"qty"}]}`。常量除零在检查阶段拒绝；其他数值计算遵循 Axure 运行期数值行为。编译期参数表达式会先求值，再检查最终运行期类型。

### 文本刷新规则

文本绑定按依赖顺序生成原生动作；前向引用可用，循环报 `E_BINDING_CYCLE`。

- 页面文本在载入时计算。语言动作修改相关变量或文本后，当前页的依赖文本按顺序刷新，包括间接依赖。
- 读取原生输入的绑定附加 `OnTextChange` 刷新，遵循 Axure 的原生事件触发方式。自动化只设置 DOM 值不能替代真实键盘事件。
- 在 Repeater 上声明 `+onItemLoad:`（JSON：`on.itemload`）可执行原生行载入动作，读取 `item.field` 并更新本行模板元件；不要用它当作只会触发一次的页面载入事件。参见 [行载入示例](../examples/rp-language/native-repeater-itemload.rp1)。
- 行文本在 Repeater `OnItemLoad` 时计算。数据增删改、筛选、排序、翻页触发行装载时更新；外部变量改变不自动强制所有行重新装载。
- 显式 `set-text` 可暂时覆盖一个绑定目标；下次依赖变化或载入时重新求值。现有页面 `bindings` 仍只在页面载入时执行。

这些规则是编译到原生事件的刷新契约，不是独立浏览器响应式框架。

### 手动切换自适应视图（Axure RP9）

将 `{"type":"set-adaptive-view","view":"compact"}` 放入事件动作，`view` 可填写已声明的视图 ID、唯一显示名或 `base`。未声明或歧义的目标在编译期报错。在 [示例](../examples/rp-language/native-adaptive-switch.rp1) 中，Axure 原生预览实际切换了标题宽度。该动作不会切换 Studio 预览视口，也不承诺恢复原生 Auto 模式。

## 原生 Repeater

```json
{
  "type": "repeater", "id": "items", "dataset": "items", "key": "id",
  "w": 760, "h": 180, "rowHeight": 48, "rowGap": 4, "pageSize": 3,
  "template": {"type": "box", "id": "row", "layout": "row", "gap": 12, "children": [
    {"type": "label", "id": "title", "text": {"item": "title"}, "w": 260},
    {"type": "badge", "id": "qty", "text": {"fn": "text", "args": [{"item": "qty"}]}, "w": 80},
    {"type": "button", "id": "pick", "text": "选择", "on": {"click": [
      {"type": "set-variable", "variable": "selected", "value": {"item": "id"}}
    ]}}
  ]}
}
```

输出包含一个真实 Repeater、DataSet 和一份行模板。初始数据可为空。模型字段用于原生列名，只允许字母、数字、下划线，不能含连字符。`key` 为文本列，初始键必须非空且唯一，`data-update` 不允许修改键；运行期 `data-add` 的键由程序负责保持唯一。

`rowHeight` 为正整数，默认 48；`rowGap` 为非负整数，默认 0；显式 `pageSize` 为正整数，省略表示不启用每页条数限制。静态 PNG 只呈现第一行模板，不模拟完整运行期数据、滚动或分页。

行模板支持布局、视觉原语、组件和行交互。行内原生输入、动态面板、嵌套 Repeater 当前明确拒绝。Repeater 可以位于页面或面板状态；数据动作支持与目标 Repeater 处于同一记录，或从**子动态面板状态 (`PanelState`) 内触发器作用于祖先页面/面板状态中的 Repeater**（编译器自动在目标 Repeater 所在记录合成隐藏桥接面板 `__rp_bridge_<panel>__` 并通过 `OnPanelStateChange` 转发，子面板输入框取值自动快照至页面级缓冲变量）。反向跨记录（从外层直接写内部子面板状态里的私有 Repeater）仍返回 `E_DATA_SCOPE`。普通控件动作仍可跨面板。

### 数据动作

所有动作使用 `target:{"ref":"items"}`。`where` 必须为布尔值，允许组合条件；其中 `item` 代表目标 Repeater 的候选行。更新值也在目标行环境求值。一次 `data-update` 的多个字段按 `set` 中的声明顺序写入；后一个表达式能读到前一个字段的新值，需要交换字段时应先保存旧值。

| 动作 | 额外字段与行为 |
|---|---|
| `data-add` | `rows:[{...}]`；完整模型行，字段可为运行期值 |
| `data-delete` | `where`；删除所有匹配行 |
| `data-update` | `where,set:{field:value}`；更新所有匹配行的一个或多个字段 |
| `data-filter` | `name,where`；命名筛选；组合多个条件可用布尔运算；变更筛选后回到首页 |
| `data-clear-filter` | 清除筛选并回到首页 |
| `data-sort` | `column,direction`；`ascending` 默认，或 `descending`；先清除旧排序，再应用新排序 |
| `data-clear-sort` | 清除排序 |
| `data-page` | `page` 为正整数或 `next,previous,first,last` |

例如选中项库存加一：

```json
{
  "type": "data-update", "target": {"ref": "items"},
  "where": {"op": "==", "left": {"item": "id"}, "right": {"variable": "selected"}},
  "set": {"qty": {"op": "+", "left": {"item": "qty"}, "right": 1}}
}
```

## 事件、条件与动作顺序

`on` 将事件映射到有序动作数组。事件使用 `click`、`change`、`load`、`mouseover`、`mouseout`、`focus`、`blur`、`statechange` 或对应原生 `On*` 名称。动态面板还支持 `swipeleft`、`swiperight`、`dragstart`、`drag`、`dragdrop`。页面事件用 `load`，输入事件用 `change/focus/blur`。同一事件使用两种别名会报错。

```json
{"on":{"click":{"cases":[
  {"label":"已填写：更新提交状态","when":{"op":"!=","left":{"widget":{"ref":"field"}},"right":""},"actions":[
    {"type":"set-text","target":{"ref":"status"},"text":"已填写"}
  ]},
  {"label":"未填写：提醒补充","else":true,"actions":[{"type":"set-text","target":{"ref":"status"},"text":"请先填写"}]}
]}}}
```

控件的 `name` 出现在 Axure 编辑器中，条件分支的 `label` 出现在「交互」面板的原生 Case 标题。给交接用的控件和分支命名时，描述业务含义，而不是写 `btn-1` 或 `Case 1`。原生文本输入框与空字符串的直接比较会写成 Axure 的文字比较条件，而不是把整个判断塞进表达式。复杂的嵌套条件仍可能被展开，不能假定每一层都有独立 Case。例：[从空白生成退款申请](../examples/handoff/refund-request.json)。

条件类型为布尔，`else` 只能放在最后并跟在条件分支后。动作按声明顺序执行；生成绑定动作不会弹出 Axure 的无条件 Case 选择菜单。

| 普通动作 | 字段 |
|---|---|
| `set-text` | `target:{ref},text`；目标 label/button/badge/input |
| `set-variable` | `variable,value`；严格匹配声明类型 |
| `set-panel-state` | `target` 加 `state` 或 `mode`。用 `state` 指定面板内声明的状态，用 `mode` 选 `next`、`previous` 或 `current` |
| `move` | `target,mode`；`mode` 支持 `drag`/`drag-x`/`drag-y`/`withThis`（须在 `drag` 事件）、`locationBeforeDrag`（须在 `dragdrop` 事件）、`location`/`delta`（任意事件，需 `x`/`y` 数字或运行期表达式，默认 `duration=0, easing="none"`）；支持 `bounds: { within, left, right, top, bottom }` 编译为原生 `BoundaryCondition`（不接受于 `locationBeforeDrag`） |
| `set-size` | `target:{ref},width,height`；可选 `duration`（毫秒）、`easing`、`anchor`，实际尺寸/动画行为须在目标宿主验证 |
| `show,hide,toggle` | `target:{ref}` |
| `enable,disable,focus` | `target:{ref}`；目标原生输入 |
| `link` | `page` 为目标页面 ID |
| `wait` | `ms` 非负整数毫秒 |

元件动作只访问当前页，包括其面板状态。跨页用导航与变量传参。所有事件在页面、面板与变量身份完成装配后写入；绑定失败会报错并指向声明。
`enable/disable/focus` 仅接受原生 input。普通按钮要拦截提交，请使用条件 Case 守卫或显隐状态。
`next` 和 `previous` 支持 `loop:true` 首尾循环、`repeatInterval` 定时和可选的 `repeatSkipFirst`。配置了间隔时，默认等一整个间隔再切换。用 `mode:"current"` 停止轮播并保持当前卡片，重新触发定时动作即可恢复。切换支持 `enterAnimation`、`exitAnimation` 和对应的 `enterDuration`、`exitDuration`。动画可用 `none`、`fade`、`slideLeft`、`slideRight`、`slideUp`、`slideDown`，时长以整数毫秒为单位。

表达式还支持读取同页任意元件几何（`@w.x` / `@w.y` / `@w.left` / `@w.right` / `@w.top` / `@w.bottom` / `@w.width` / `@w.height`，数值型——**均返回页面绝对坐标，而非父容器相对坐标**）、读取动态面板当前状态名（`@panel.state`，文本型；可在 `onStateChange` 或文本绑定中使用并自动刷新）以及矩形重叠判断 `isOver(@a, @b)` / `isNotOver(@a, @b)`（布尔型，编译为原生 `IsOver(GetWidgetRectangles(a), GetWidgetRectangles(b))`）。完整“同步轮播 + 有界滑块拼图 ±2px 自动吸附”单源示例见 [carousel-slider-captcha.rp1](../examples/rp-language/carousel-slider-captcha.rp1)。

原生 `input` 的 `maxLength` 为非负整数，浏览器按 UTF-16 代码单元限制手动键入。原生动作样例可直接用 [native-gestures.rp1](../examples/rp-language/native-gestures.rp1) 与 [carousel-slider-captcha.rp1](../examples/rp-language/carousel-slider-captcha.rp1) 生成 .rp。参考运行器用 `{"advanceMs":450}` 推进虚拟时钟，拖动步骤用 `{"target":"horizontal","event":"drag","dx":90,"dy":40}` 表示从开始位置累计的拖动量。参考运行器报告状态与位移，视觉运动用 Axure 生成的播放器或 `verify_prototype` 验证。

## 单份详情视图

页面 `bindings:[{dataset,key,variable,targets:{目标ID:字段}}]` 为已有的单份详情视图功能。选择变量必须为文本且初值匹配一条数据。编译时填充初始字段，页面载入时按选择键用原生条件更新所有声明字段。相同选择变量应合并一条绑定，同一目标不能被多条详情绑定写入。

分支数量随初始数据行数增长；不提供未知键自动回退，不自动读取另一个 Repeater 运行期变化后的数据。

## 诊断与编译产物

失败退出码为 1，诊断包含 `severity,code,pointer,message`。JSON 语法错误另有 `line,column`；语义错误用 JSON Pointer 定位。

| 代码 | 含义 |
|---|---|
| `E_JSON_SYNTAX,E_DUPLICATE_PROPERTY,E_JSON_NUMBER` | 源文件语法、重复键、非有限数字 |
| `E_PROPERTY,E_TYPE,E_FIELD_MISSING` | 未知属性、类型错误、缺少完整字段 |
| `E_REFERENCE,E_ROW_SCOPE` | 引用错误或行作用域泄漏 |
| `E_BINDING_CYCLE` | 文本依赖循环 |
| `E_DATA_KEY,E_DATA_FIELD,E_DATA_SCOPE` | 键、列或数据动作记录不匹配 |
| `E_ROW_CONTAINER` | 行内未支持的复杂容器 |
| `E_NATIVE_EVENT` | 语义通过但原生事件装配失败 |

`language-ir.json` 包含 `irVersion:2`、符号、类型、运行期 AST、数据、变量、行为、源码指针、`productProvenance` 和语义哈希。同一源码得到确定 IR；仅改 `$schema` 不改变语义哈希。

`compile-plan.json` 保存布局路径、递归面板/行模板、变量、源码映射与语义哈希。`build-rp` 返回逻辑 ID 到原生 `record,id,container` 的映射、`backend` 和声明/写入 `eventCoverage`。行对象只映射一次且保留行模板容器。完整映射、零悬空引用或事件数相等是装配证据，行为仍须在 Axure 验证。

## 原生表单与状态样式

`radio`、`checkbox`、`combobox`（别名 `droplist`）、`listbox` 已接入完整 RP/1 原生生成。`@radio` / `@checkbox` 读布尔勾选态，`@combobox` / `@listbox` 读首个选项文字。`set-check`、普通元件 `set-selected`、列表 `set-option` 分别修改对应状态。`styles` 支持 hover/selected/disabled/focused 原生样式。Studio 局部 RP/1 和任意 GUI 修改导回不据此扩展。

## 后端与验证范围

大工程可对 `generate_prototype` / `revise_prototype` 传 `async:true`，再用 `jobs({action:"get", id})` 读取进度。重建时 `phase` 会区分 `compile`、`assemble-pages`、`merge-pages`、`bind-interactions`、`validate-native`；`progress` 包含当前阶段的 `completed/total/updatedAt`。这是阶段内工作量，不能把某一阶段100%当成整个任务完成；最终看 `status` 与验证结果。

2026-11-03 写侧改用一次装配内的记录/页面/状态上下文缓存，全部交互绑定后按脏记录一次编码压缩并修正manifest偏移，保留完整三零、事件覆盖与基线。读取缓存不跨工程共享；失败的交互批次不能提交。独立编辑入口 `add_interaction` 的逐次事务语义保留。

RP/1 默认 `native`；旧 Spec 默认 `gui`，可用 `--backend native|gui` 显式选择。原生路径直接构造 Layer、VectorShape、RichTextBlock 和内嵌 ImageBox，递归装配面板、原生 TextBox 和 Repeater，然后写入事件。

生成依赖 Node、Python/Pillow、字体、本机 RP 9 空白模板；面板、输入和 Repeater 按需使用 RP 9 安装资源。生成不需要运行 Axure、剪贴板、Swift 或 Stage 缓存；真实预览和原生编辑仍使用 Axure。原生图形不是通用 Axvg 导入器，任意自定义路径、效果、渐变和不等角圆角仍受对应后端限制。节点 `rotation`（度）已支持；TextBox 使用原生加载旋转动作。

```sh
npm run test:language
npm run test:native
npm run test:runtime
```

行为证据限本机 macOS / RP 9 和报告中的程序。运行期工作台已验行数据、选择、增删改、组合筛选、排序分页、数值转换、变量和输入联动；嵌套示例已验两层取输入、外层切态和深层清空；跨记录数据桥接与「失物招领」共享规则变更已验宿主 GUI 往返及 `data.js`。具体文件、失败对照与证据见项目 `research-rp/rp1-blueprint-20261019/REPORT.md`。

## AI 紧凑语法

标准 AST 继续有效。节点可用 `{"button":"save","text":"保存"}` 代替 type/id；`row/column/grid/stack` 是带 layout 的 box 简写。模板 `${...}` 自动转换为文字表达式，`=expr` 用于纯行内表达式。数字显示由模板转换为文字，标准 AST 仍要求明确类型转换。

| 名字 | 含义 |
| --- | --- |
| `param.item.title` / `{"$":"item.title"}` | 编译期参数/数据路径，明确按词法环境取值 |
| `item.title` | 当前可见的 item 绑定；进入 Repeater 行会建立行上下文，组件显式 item 参数建立组件绑定 |
| `row.title` / `{"item":"title"}` | 显式运行期行，不因同名静态参数改变 |
| `$count` | 当前可见参数或全局变量；显式全局用 `{"variable":"count"}` |
| `@field` | 当前作用域可引用控件的文字 |

动作简写：`{"set":{"$answer":"yes","@status":"完成"}}` 按顺序展开；裸名 status 写元件，变量要用 `$` 或 `set-variable`。`{"state":["panel","done"]}` / `set-state` 切态；`show/hide/toggle` 接受目标 ID；`goto` 接受页面 ID。标准动作对象始终可用。

节点支持 `onClick/onChange/onLoad/onMouseOver/onMouseOut/onFocus/onBlur/onStateChange`。动态面板支持 `onSwipeLeft/onSwipeRight/onDragStart/onDrag/onDragDrop`。事件值接受单动作、动作数组或 `{cases:[...]}`。cases 的动作使用 `actions`，兼容 `do`。同名原生别名冲突报错，输入/面板专属事件仍检查目标类型。

## 业务宏契约

宏展开前校验源属性与嵌套列、字段、筛选项。未知键不会静默消失；支持的顶层 on/事件透传至生成的外层容器，输入专属或面板专属事件不可绑定到普通宏容器。来源同时保留宏调用点与实际参数位置。

| 宏 | 必要输入 | 常用覆盖与白盒插槽 (`slots`) |
| --- | --- | --- |
| `data-table` | id、dataset、非空 columns | key、rowHeight、headerHeight、padding、columnGap、rowGap、pageSize、repeaterHeight；列 header/field/w/flex/cell，rowOn/onRowClick；`slots: {toolbar, empty, emptyState, footer}` |
| `searchable-list` | id、dataset、searchField、template | key、filterField、`filters`（支持 `"auto"` 自动从模型 `enum` 字段推导；非 `enum` 字段使用 `"auto"` 报 `E_PROPERTY`；若同时声明 `filters` 与 `filterWhere`，点击筛选胶囊时以 `&&` 组合两者条件）、filterWhere、baseWhere、inputId、value、inputHeight、rowHeight、rowGap、pageSize、repeaterHeight；`slots: {header, toolbar, filterBar, empty, emptyState, footer}` |
| `form-card` | id、非空 fields | title、submitText/onSubmit、submitId、submitHeight、submitVariant、padding、gap；字段 id/label/value/h/fill/stroke/radius；`slots: {header, extraFields, actions, footer}` |
| `kv-list` | id、非空 items | rowHeight、labelWidth、fontSize、padding、gap；项 id/label/key/value/text/fontWeight/color/align |
| `detail-card` | id、非空 items | title、`badge`（徽章文本或徽章节点对象）、rowHeight、labelWidth、fontSize、padding、gap；`slots: {header, badge, body, actions, footer}` |
| `wizard-card` | id、非空 steps | activeStepVariable；每步 `{id, title, body, nextText, prevText, nextWhen, onNext}`（声明 `nextWhen`/`guard` 时即使省略 `nextText`/`onNext` 仍生成受守卫下一步按钮并校验条件表达式），顶层 `onComplete`；`slots: {header, stepper, body, actions, footer}` |
| `master-detail` | id、detail | title、dataset、searchField、filterField、`filters`（支持 `"auto"`）、listWidth/masterWidth、template/master、rowOn/onRowClick；`slots: {header, toolbar, master, detailHeader, detailFooter, footer}` |
| `progress-bar` | id | label、`percent` 或 `value`（二者互斥，同时提供报 `E_PROPERTY`）、min、max、showPercent、fillColor/barFill、trackFill、height、barHeight、fontSize |

业务宏均支持通用尺寸、位置、样式覆盖与白盒命名插槽 `slots`（未知插槽名报 `E_PROPERTY`）。此外，节点树支持条件视图原语 `{"type":"when","id":"...","condition":...,"then":...,"else":...}`（以及节点级 `"when": ...` 属性，支持 `item.status == '就绪'` 或 `[[Item.status == '就绪']]` 写法）：在 Repeater 行模板内由 `RepeaterRowLoweringPass` 自动降级为 `OnItemLoad` 的条件 `show`/`hide` 动作分支；对于 `type: "when"` 的 `then`/`else` 分支以及 `row`/`column` 容器内连续声明的互斥 `when` 兄弟节点（如 `==` 与 `!=`、不同枚举字面量相等、互斥数值区间等），排版引擎自动识别为**互斥显隐空间共享槽位**（按 `max(w)` / `max(h)` 计算尺寸并共享同一坐标起点，静态预览仅渲染当前激活分支，结构审计对互斥分支免报伪重叠，同时对全部分支保留裁切、字形与溢出检查）；在跨 Repeater 动作中支持 `{"caller":"field"}`（或表达式 `caller.field`）读取触发源行字段并由编译器自动提升为页面级快照变量。

## 领域语义类型与 `.rp1` 零噪音文本 DSL

模型与实体字段除基础 `text,number,boolean` 外，支持一等领域语义类型：`id`、`enum`（或 `enum(A|B|C)`）、`money`、`phone`、`date`、`percent`、`ref<Entity>`（外键引用）。编译器在 `check` 阶段静态执行枚举值合法性校验（`E_ENUM_VARIANT`）与跨数据集外键完整性校验（`E_FOREIGN_KEY`），并支持 `filters: "auto"` 自动从枚举定义生成分类胶囊栏。

除 JSON AST 外，RP/1 提供零括号噪音的缩进式文本 DSL（`.rp1`，由 [`rp_dsl.py`](../scripts/rp_dsl.py) 实现），与 JSON AST 具备 1:1 双向无损互转（平均减少约 67% 字符与标点噪音）：

```sh
node scripts/proto.mjs check --spec examples/rp-language/benchmark_1_smart_cart.rp1
node scripts/proto.mjs format --spec examples/rp-language/benchmark_1_smart_cart.json --out ./smart_cart.rp1
node scripts/proto.mjs json-to-dsl --spec examples/rp-language/benchmark_1_smart_cart.json --out ./smart_cart_dsl.rp1
node scripts/proto.mjs dsl-to-json --spec ./smart_cart.rp1 --out ./smart_cart_ast.json
node scripts/proto.mjs dsl-format --spec ./smart_cart.rp1 --check
node scripts/proto.mjs generate --spec examples/rp-language/benchmark_1_smart_cart.rp1 --out-dir ./bundle --out-rp ./smart_cart.rp
```

`format` 根据 `--out` 扩展名（省略 `--out` 时根据 `--spec` 扩展名）自动决定输出 `.rp1` 文本 DSL 还是规范化 `.json` AST；`json-to-dsl`、`dsl-to-json` 与 `dsl-format` 则为显式格式转换/检查命令，若目标扩展名与命令语义冲突会返回 `E_CLI` 错误。

## 通用产品语义核心 (`product`) 与多端自适应外壳 (`shell`)

RP/1 支持在顶层或 `product` 内声明通用产品语义核心（由 [`rp_product.py`](../scripts/rp_product.py) 编译并保留全链路 `productProvenance` 与 `productOrigin`）：

- `entities`：声明业务实体字段（支持领域类型與 `ref<Entity>` 外键）、主键 `key`、状态字段 `statusField` 及初始行 `rows`。
- `computed`：声明响应式派生聚合与公式变量，如 `{"op":"sum"|"count","dataset":"...","field":"=item.price * item.qty","where":"..."}` 或表达式公式，当底层 Repeater 发生 `data-add/update/delete` 或关联变量变更时自动按拓扑序重算并刷新绑定视图。
- `statecharts`：声明有限状态机（`initial`、`states`、`transitions: [{from, to, on, guard}]`），编译时校验声明形状、初始状态及 from/to 状态引用，并保留到 IR 的 statecharts 元数据。默认只记录定义；带 `bind` 的顶层状态图会生成原生点击 Case、状态值和跨页跳转，并输出可运行的验证路径（示例见 `examples/bound-flows/`）。不声称自动检查任意状态不变量。
- `transactions`：声明多步原子事务（`guard`、`errorTarget`、`errorMessage`、`steps`、`onSuccess`），自动展开为带前置守卫拦截与原子回滚保护的 Case 动作链。
- `invariants`：声明形式化业务不变量（如 `var.total_credits <= 18` 或守恒律），在 `explore` / `verify_invariants` 状态空间搜索中对每个可达状态自动证明。
- `views` 与多端外壳 `shell`：支持 `list, detail, form, wizard, master-detail, kanban, shuttle, cart` 视图及 `--shell mobile-stack | tablet-split | web-console` 一份源码三端自适应编译。

### 聚合的作用域与刷新约定（2026-10-20）

`scope=visible`（默认）统计指定 Repeater 当前筛选和当前分页的行。数据集被多个 Repeater 使用时，必须指定 `repeater`（可用 `page-id/repeater-id`），编译器不再按声明顺序猜。同步校验归属时可以同时写 `dataset`。例如：

```rp1
computed queued op=count dataset=tasks repeater=queue
computed total op=count dataset=tasks repeater=all_tasks scope=dataset
invariant all_rows expr="=var.total == 9"
```

`scope=dataset` 统计完整数据，包含被运行时筛选隐藏和其他分页中的行。普通数据集共享初始行声明，不同步增删改；整表统计需要未写源码 `where` 的中继器。

需要看板各列随同一份数据更新时，写 `dataset tasks model=Task shared=true`（JSON: `"shared": true`）。同页中继器须使用相同行键，各自的 `where` 是仅依赖行字段和常量的视图条件。增删改写一次，自动更新同页各视图；筛选、排序、分页只影响操作的视图。例如 `data-update` 只改所点卡片的 `stage`，不必从一张表删除再向另一张表添加。整表统计可以直接写 `computed total op=count dataset=tasks scope=dataset`；列头统计仍指定 `repeater`。共享数据不跨页、母版和面板状态，也不从行加载事件中写入。

表格 `rowOn` 与普通 Repeater 事件使用同一行作用域：如 `{"set":{"$selected":"=caller.id"}}` 读取实际点击的行。对其他 Repeater 的数据操作，`caller.id` 指发起事件的行，`item.id` 指正在匹配的目标行。

预览放不下整行时会输出 `WARN_REPEATER_CONTENT_OVERFLOW`，列出第一个未显示的行。用 `h=hug` 展开、增加容器高度或显式设置合适的 `pageSize`。

公式、全量聚合及其依赖按拓扑顺序求值；循环依赖报 `E_BINDING_CYCLE`。可见聚合在列表刷新时完成，因此不允许把它（包括经公式间接引用）再作为另一个聚合的输入，编译时报 `E_COMPUTED_DEPENDENCY`；可见小计的折扣、倍数等派生值应写成普通公式。页面重新进入时，Repeater 和输入恢复页面默认值，全局变量保留，聚合据此重新计算。页面载入 Case 若会刷新可见聚合，编译器先插入原生 `wait 0`，让首次 Repeater 初始化完成，再执行该 Case 的动作。

原生全量聚合使用恒为 false 的规则扫描，扫描动作不删除数据，也不临时清除筛选。原生验收和模型回归分别记录；本轮证据限本机 macOS / Axure RP 9 样本，不外推其他版本或平台。

## 形式化验证、Axure `expr.js` 真值预言机、因果自愈与语义补丁

```sh
node scripts/proto.mjs inspect --spec source.json
node scripts/proto.mjs explain --spec source.json --target home/status
node scripts/proto.mjs complete --spec source.json --pointer /pages/0/root/children/0
node scripts/proto.mjs explore --spec source.json --max-depth 3 --max-states 48
node scripts/proto.mjs simulate --spec source.json --steps steps.json
node scripts/proto.mjs patch --spec source.json --operations changes.json --expected-hash HASH --out revised.json
node scripts/proto.mjs auto-heal --spec source.json --out healed.json
node scripts/proto.mjs decompile --rp prototype.rp --out prototype.rp1
node scripts/proto.mjs lift-rp --spec base.rp1 --base-rp base.rp --gui-rp edited.rp --out lifted.rp1
node scripts/proto.mjs merge --base-spec base.json --base-rp base.rp --edited-rp edited.rp --new-spec new.json --out-spec merged.json --out-rp merged.rp
python3 scripts/proto.py check source.json --auto-heal --out healed.json
python3 scripts/rp_oracle.py examples/rp-language/benchmark_1_smart_cart.json
```

- **数据集最坏情况墨迹上界证明 (`E_DATASET_WORST_CASE_OVERFLOW`)**：布局审计不仅测量首行或初始值，还会自动遍历绑定数据集的所有行（含最长文本、最大数值格式化与枚举最长项），精确定位触发溢出的 `worstRowIndex` 与 `overflowPx`。
- **因果自愈修复卡 (`candidatePatches` + `--auto-heal`)**：所有结构、类型、作用域与最坏行溢出诊断均附带可机读的 `candidatePatches`（含 JSON Patch 动作与预期消解的错误码），传 `--auto-heal` 可自动应用修复并重验通过。
- **随机操作与 Axure 表达式校验 (`rp_oracle.py`)**：`fuzz_dual_model_trace(spec, steps=200, seed=42)` 默认执行 200 次可操作的点击/输入，报告实际次数和表达式差异。历史函数名保留兼容；它只比较参考模型操作与本机 `sto.js + expr.js` 的表达式结果，`stateHashMismatches: null`、`nativeStateComparison: "not_run"`。返回的 `nativePlan` 可交给原生逐步验收工具，在实际 Axure 预览中逐步比较状态。10,000 次是可选压力测试，不是日常门禁。
- **语义意图补丁 (`patch_language`) 与二进制 `.rp` 双向三路合并 (`proto.mjs merge`)**：除高层语义补丁外，支持 `node scripts/proto.mjs merge --base-spec base.json --base-rp base.rp --edited-rp edited.rp --new-spec new.json --out-spec merged.json --out-rp merged.rp`，直接从二进制 `.rp` 的 `MyStyle PropList` 提取设计师手改的填充色 (`fill`)、文字色 (`color`)、描边色 (`stroke`)、坐标 (`x, y`)、尺寸 (`w, h`) 与文案/交互，与新版本源码做非破坏性三方合并。

## 一等运行期选择视图 (`views`)、声明式业务规则 (`rules`) 与 Axure 原生母版/自适应视图 (`masters` / `adaptiveViews`)

- **运行期选择模型与 $O(1)$ 详情视图 (`views` / `bindings`, P0-1)**：
  顶层或页面级 `views: { "DetailView": { "source": "rooms", "key": "id", "selector": "$selected_id", "fields": { "det_title": "title", "det_floor": "floor" } } }`（以及页面级 `bindings`）全部编译为运行期 `selection-scan`（利用 `selectionType: 2` 扫描谓词将命中行字段写入全局缓冲变量 `rp1_sel_*` 并通过单条 `set-text` 刷新详情控件，跨页跳转前从当前源 Repeater 扫描所选行，先清空再写入 `rp1_sel_*`，通过 selector 缓存键在详情页使用该快照；本地切换则重新扫描）。单个 view 的详情页 `OnLoad` Case 数不随行数增长（最多 2 个 Case，0 处烤死行字面量；扫描运行时间仍为 $O(n)$），运行期连续新增、修改后的选中行可在详情页展示，删除后详情清空。这是所选行快照，不是跨页面重载持久化整个数据集。
- **声明式业务规则求值器 (`rules`, P0-2)**：
  顶层或 `product.rules` 支持声明式规则：`rules: { "borrow_policy": { "when": "op.claim(btn_submit)", "require": ["inp_user", "inp_contact"], "guards": [{ "assert": "=number(@inp_days) <= 30", "message": "超期" }], "effect": { "status": "已借出", "set": { ... }, "excludeFrom": "rep_available" }, "feedback": "status_banner" } }`。无需修改 Python 代码即可声明任意异构业务域的必填校验、前置守卫、状态流转、数据增删改与列表自动排除。
- **Axure 原生母版与插槽 (`masters` + `page.master` / `page.slot`, P1-3a)**：
  顶层声明 `masters: { "app_shell": { "name": "应用公共外壳", "layout": [...] } }`，页面通过 `"master": "app_shell", "slot": { "body": [...] }` 复用公共导航/侧栏外壳，后端生成 `Axure:Master`、`Axure:MasterPackageInfo`、`MasterTreeMap`，每页放置真实 `ReferenceDiagramObject`，共享定义中的导航保留交互。本轮支持文本、按钮、输入等基础元件；包含动态面板或中继器的母版明确拒绝。三页导航已通过保存关闭重开后的真实预览；本轮尚未完成 GUI 手改共享定义后再次预览的验收。
- **Axure 原生多档自适应视图 (`adaptiveViews` + `widget.adaptive`, P1-3b)**：
  顶层声明 `adaptiveViews: [{ "id": "mobile", "name": "Mobile 390", "width": 390, "condition": "<=" }, { "id": "desktop", "name": "Desktop 1280", "width": 1280, "condition": ">=" }]`，节点支持 `"adaptive": { "mobile": { "w": 342 }, "desktop": { "w": 1200 } }`，后端写入视图集及元件的独立 `AdaptiveStyles`，并在原生 OnLoad/OnResize 中按窗口宽度选择视图。显式条件按声明顺序，未命中时回 Base；无条件列表按宽度降序选择 `>=` 断点。支持页面元件的有限数值 `x/y/w/h`，尺寸非负；母版、面板及中继器模板中的覆盖暂时拒绝。真实预览已验证窗口 390/1280/900 对应元件宽度 342/1000/600（macOS + RP9）。
  如果 Base 就是手机稿，并希望 Axure 按自身宽度断点切换到桌面稿，对每个子视图设置 `"activation": "native"`，使用大于 Base 画板宽度且互不重复的断点宽度，不写 `condition` 或非零 `height`。生成器不再为这些视图添加页面载入和缩放公式；同一按钮保留同一套可编辑事件。传统显式条件继续使用旧路径。


### 用一套控件生成多个原生版式

如果同一页面在手机上竖排、在桌面上并排，不必给每个控件手填第二份坐标。
在使用 `activation: "native"` 的工程里，页面可以声明
`"reflow": { "desk": { "columns": "row" } }`。其中 `desk` 是自适应视图 ID，
`columns` 是当前页容器 ID。原来的 `column` 规则用于 Base，`desk` 使用
`row`；`"reflow": {}` 表示每个视图都按自己的宽度重新计算现有布局。
建议用 `w: "fill"` 表示弹性宽度。原型只有一套控件和交互，不复制表单。
编译器逐宽度检查横向溢出、可读性与布局，并拒绝改变对象身份或样式的方案。

目前适用于共享 RP/1 `root` 的原生文字、形状和输入控件。并非浏览器实时
自动排版；只有声明过的 Axure 视图会切换。不要在同页混用 `composition`、
手填 `widget.adaptive`、设备外框、嵌套面板、中继器或母版。见
[维修站报修与错误恢复](../benchmarks/native-handoff/reflow/service-intake.rp1.json)。

## 原生画面跟随真实输入

当信息由长度、位置或大小表达时，使用普通的 `generate_prototype({ spec, output })`，
在已有 `pages[].composition` 中附加 `visual`。先决定读者需要看清什么关系，再决定怎么画；
如果文字和普通控件已经说清楚了，省略 `visual`，原版式不变。

- `visual.from` 引用同页一个已有的、单行 `role: "input"` 块。它仍是可编辑输入框，
  原有文字、控件和业务事件不由画面接管。
- `scene.height` 是画面高度（120–480 像素）。`scene.nodes` 每个节点包含稳定的 `id`、
  `type`、`x/y/w/h`。画面可用常规原生图形、文字或图像组织，不需要复制参考页面。
- `domain: [min, max]` 是实际业务输入范围。一个绑定的形式是
  `{"target":"marker","channel":"x","range":[24,284]}`，将该范围映射到节点的位置。
  `y`、`width`、`height` 也可绑定；首版只允许绑定场景里的 `box`，不会改写控件。
- `values` 是 2–101 个真实的十进制输入文本，例如 `["0","25","50","75","100"]`。
  省略时，仅限整数端点、跨度不超过 100 的域，按标准整数字符串匹配。
  小数、负数或其他合法写法可用显式列表。未知输入只让画面回到初始档，不改写输入，
  也不替代表单验证。
- `steps` 默认 10，允许 2–20。有效输入按区间向下取档，最大值落在最后一档。
  生成可编辑原生动态面板和文字比较条件，不把页面拍平成图。
  越界或没有实际视觉变化的声明会显式诊断。

## `stack` 布局约束：`after` / `afterGap` / `alignX` / `pin`（0.2.1）

绝对定位之外，`layout:"stack"` 的父容器支持四类约束，编译期解析成坐标后回写，不进入原生属性：

```json
{"type":"label","id":"title","x":0,"y":0,"w":280,"h":28,"text":"标题","fontSize":18}
{"type":"label","id":"sub","after":"title","afterGap":6,"w":280,"h":18,"text":"副标题","fontSize":12}
{"type":"badge","id":"tag","after":"sub","afterGap":14,"alignX":"center","w":120,"h":22,"text":"居中徽标"}
{"type":"box","id":"foot","pin":"bottom","pinGap":12,"w":280,"h":30,"fill":"$surface-2"}
```

| 属性 | 语义 | 备注 |
| --- | --- | --- |
| `after` | 紧跟某个兄弟的下沿 | 支持逻辑 `id`、原生名后缀、名字里的 id 段；跨容器不解析 |
| `afterGap` | 与上一个的间距 | 与 `after` 配合，缺省 0 |
| `alignX` | `left` / `center` / `right` 对齐父级内区 | 覆盖声明里的 `x` |
| `pin` / `pinGap` | 贴 `top` / `bottom` / `left` / `right` 边 | 展开阶段翻译成 `y`/`bottom`/`x`/`right` |

约束只对 `layout:"stack"` 的父容器生效；在 `row`/`column`/`grid` 里写会得到 `constraint_outside_stack` 告警（此前是静默失效）。`z` 同样只对 stack 有效，用于控制绘制顺序。

`progress-bar` 的运行期填充**不使用**原生 Set Size（RP9 预览实测静默不执行），而是展开成 11 档动态面板，变量变化时按 `if / else-if` 链切换状态；真实预览点击验证见 `test/preview-progress-probe.mjs`。 填充条件使用与百分比文字相同的完整数值表达式（含文本转数字），跟踪全部变量及输入依赖；同页修改与页面 `OnLoad` 都会刷新状态，因此跨页进入/返回时也按当前值显示。绑定记录隔离于单次编译，不在编译间累积。

## `stack` 坐标语义、透明交互热区與三方一致性同步（2026-10-23）

- **嵌套 `stack` 相对父容器坐标与 `button` 显式坐标**：
  `stack`（含 `component` 定义内部嵌套的 `stack`）子元件的 `x/y` 统一为**相对直接父 `stack` 容器左上角**的坐标，不再发生嵌套二次偏移。`stack` 内声明的 `button` 完整保留显式 `x/y` 坐标（`declared == compiled == native`）。
- **空白透明 `box` 热区 vs 非空容器顶层事件**：
  无子元件且带事件（如 `+onClick`）的 `box`（包括 `fill=#FFFFFF00` 全透明热区）直接编译为单个可挂载原生交互且 HTML 导出不产生断裂 `<img id="uXX_img">` 的原生 `VectorShape`；含子元件的 `box/row/column/grid/stack` 容器编译为原生 `Axure:DiagramObject:Layer` 编组；当前版本允许在编组上挂事件并写入原生交互。若要确保宿主可点、且不依赖编组事件行为，仍推荐用无子元件的透明热区（`fill:"#FFFFFF00"`）覆盖，并放在 children 末尾保证 z 序。
- **`.rp1` 组件定义与源码行号诊断**：
  `.rp1` 文本 DSL 支持顶层 `component <Name>(param=type, ...)` 定义与 `use <Name>(...)` 实例化，`.rp1 <-> .json` 双向无损互转；所有 `.rp1` 语法与语义诊断均包含 `line`、`column`、`sourceLine` 与 `hint`。
- **源码 ↔ MCP 原生改稿 ↔ Axure GUI 改稿三方同步（R1–R6）**：
  每次生成 `.rp` 自动伴生 `<output>.baseline.json`。通过 `proto.mjs lift-rp`、`proto.mjs merge` 或 MCP `sync_prototype`（`status` / `lift` / `merge` / `rebuild`）实现三方同步：
  - 支持导回与合并：文本 (`text`)、元件名 (`name`)、几何 (`x/y/w/h`，含 `size: [w,h]` 简写同步)、样式 (`fill/stroke/color/radius/fontSize`，含 `font` 简写同步)、新增/删除元件及无条件单 Case `OnClick` 基础动作（`set-variable/set-text/set-panel-state/show/hide/toggle/goto`），导回 `.rp1` 时保留原有 `# 注释` 与未改动的 `$token` 引用；
  - 冲突与边界保护（默认 `prefer: "fail"`）：同元件同属性双边修改、删除元件 vs 修改元件（R1）、含 `when` 条件/多 Case/`elseIf`/禁用交互/非 `OnClick` 事件的原生交互改动（R5，`E_UNSUPPORTED_NATIVE_INTERACTION`）均明确返回 `status: "conflict"` 并保留现场，绝不静默丢弃或写出半成品文件（R6）。


CLI `proto.mjs check` 的成功与失败诊断均为 stdout 上的单个 JSON；失败 exit code 为 1。事件值支持动作对象、动作数组、cases，以及文档列出的字符串简写（例如 `onClick: "goto home"`），字符串会先转换为动作并做引用校验；无法识别的字符串报 E_EVENT。

2026-10-24 复测补丁：`fontSize`（含 `size`/`font` 简写和 spans 字号）必须满足 `0 < fontSize <= 72`，上限取自渲染器字号令牌表；超限报 `E_SIZE`。`letterSpacing` 必须非负。所有容器的 `after` 都先检查兄弟引用，不存在或指向自身报 `E_REFERENCE`；有效约束在非 stack 容器中仍由布局审计提示不生效。残缺表达式在源码末尾统一报告 `Unexpected end of expression`。

2026-10-28 更新：当前普通文字与spans字号上限已统一为120；label/paragraph/button/badge支持fontFamily，导出保留实际字体。此前2026-10-24记录中的72是历史上限。

## 零 JSON 缩进事件语法、交互模式宏与内置 `verify:`（2026-11）

- **零 JSON 缩进式事件/条件块（`.rp1`）**：
  节点和页面支持以缩进事件头（`+onLoad:`、`+onClick:`、`+onDrag:`、`+onDragDrop:`、`+onSwipeLeft:`、`+onSwipeRight:`、`+onChange:`、`+onInput:`、`+onSelect:` 等，不再强依赖单行 `+onDrag [{...}]` JSON）书写行为：
  ```text
  dynamic-panel #thumb [60x44] x=40 y=310
    +onDrag:
      move thumb drag-x within track
      move piece drag-x bounds={"left":"=@track.left","right":"=@track.right"}
    +onDragDrop:
      if @piece.x >= @target.x - 2 && @piece.x <= @target.x + 2:
        move piece to x=@target.x duration=0
        set status = "验证成功"
      else:
        move thumb locationBeforeDrag duration=0
        set status = "验证失败"
  ```
  动作短语句支持 `set <widgetId> = expr`、`set $var = expr`、`setPanelState <panelId> to <state>|next|previous|current`（旧 `panel` 写法兼容并返回 `W_DEPRECATED_SYNTAX`）、`move <widgetId> to x=... y=... | drag-x within <container> | delta x=... y=... | locationBeforeDrag | withThis`、`show|hide|toggle|enable|disable|focus <id>`、`wait 300`、`goto <page_id>`；事件块支持完整命令式控制流（动作与 `if / elif / else` 自由混排、行尾可选冒号 `:`、连续独立 `if`、任意深度嵌套与分支内变量改写、以及 `wait` 后接条件分支，按复杂度 4 档自动降级为原生 `IsNewIfGroup` / 分支锁 / 续体）。
- **原生多行文本域**：完整 RP/1 与 Studio 均支持 `textarea` 与 `input multiline=true`（完整 RP/1 编译为原生 `DiagramObject:TextArea`，官方 HTML 渲染为 `<textarea>`，不支持 `maxLength`）。
- **一等交互模式宏（`carousel` / `slider-captcha`）**：
  - `carousel #banner [400x160] slides=["s1","s2","s3"] interval=3000 indicator=true`：自动展开 `#banner_panel`（带各页状态的 `dynamic-panel`）、左右滑动切页与续播定时器、`#banner_indicator` 状态同步（`=@banner_panel.state`）及页面级 `+onLoad` 自动启动轮播；
  - `slider-captcha #captcha [360x240] targetX=200 tolerance=2`：自动展开背景框 `#captcha_scene`、缺口槽 `#captcha_target`、拼图块 `#captcha_piece`、轨道 `#captcha_track`、滑块 `#captcha_thumb` 与状态文本 `#captcha_status`（含 `BoundaryDirectionLiteral` 钳位、容差吸附与松手回位逻辑）。
- **源码同文件 `verify:` 验收块**：
  `.rp1` 顶层支持 `verify:` 缩进块（如 `expect #banner panelState=s1`、`swipe #banner left distance=160`、`wait 3100`、`drag #thumb dx=179 dy=0`、`click #btn`、`expect #status text="验证成功"`），`rp_dsl.py` 自动无损往返并于 `generate_prototype({ verify: true })` / `verify_prototype` 时自动执行行为验收。
- **全量 `.rp → .rp1` 逆编译（`decompile` / `lift`）**：
  `rp-read.mjs` 解码 `BoundaryCondition`（`Axure:Expr:BoundaryDirectionLiteral`）及 7 种 `move` 模式为结构化 `rp1` 字段；`rp_decompile.py` 剥离原生表达式机械类型转换（如 `IsOver(...)` → `isOver(...)`、`((@w.x)*1)` → `@w.x`）并重新映射逻辑 ID，可直接使用 `proto.mjs check` 编译回 `.rp`。


### 命令式事件流与分支变量快照语义

事件块按声明顺序执行。前置 `set` 完成后，后面的 `if` 读取更新值。
`if / elif / else` 选择同一个入口分支。该分支修改入口条件使用的变量时，
同一组的 `elif` 和 `else` 不会重新参与选择。后续独立的 `if`、分支内部的
嵌套 `if` 以及等待后的续体读取当时的变量值。

### 面板状态动作

`setPanelState panel_id to state_id` 为推荐写法。将状态名换成 `next`、
`previous` 或 `current` 可切换轮播方向或停止轮播。

### 节点属性

节点头推荐使用 `fill=`、`stroke=`、`radius=` 等标准属性。编译诊断会给出旧别名
的迁移位置。可用 `diagnose_prototype({"mode":"capabilities","query":"backdropBlur"})`
核对四个消费面的交付行为。

### 元件寻址与版本词表

`#id` 是源码中的逻辑 ID。跨页或跨容器引用使用 `pageId/nodeId`，动态面板中的完整路径包括状态 ID，例如 `home/deck/front/title`。预览步骤写短 ID 时优先匹配当前页。命令的 `page` 可使用源码页面 ID 或 Axure 页面名称。

外部 HTML 的 `data-label` 是导出 DOM 中的原生元件名称，对应 Axure 大纲中的元件。可用 `guid:<hex>` 指定原生 GUID，也可在提供对应 .rp 时用 `{record,id}` 组合指定文件内的记录与对象号。

`transactions` 支持 `require`、`guard` 或 `guards`、`actions` 及反馈字段。通过 `{"transaction":"commit_qty"}` 在事件中调用。守卫在变量和数据写入前求值。拒绝分支可单独写入反馈，成功分支按声明顺序执行动作。

完整元件、宏和规范动作词表见 [编译器版本词表](versioned-capabilities.md)。视觉属性及各出口的降级规则见 [四消费面对照](surface-capabilities-matrix.md)。
