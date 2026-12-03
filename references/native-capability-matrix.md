# Axure RP 9 / RP 11 原生能力实测清单

本清单基于官方 Axure RP 9（以及版本差异门禁对照的 RP 11.0.0.4137）运行时脚本（`sto.js`、`expr.js`、`variables.js`、`action.js`、`events.js`）、`decodeAxureData` 静态编译器（STO 检查）及 Chrome 实机运行实测整理，并与 RP/1 四端引擎（编译期折叠、Python `ReferenceRuntime`、原生 `.rp` 生成、Studio 预览）对齐。

## 1. 已验证可用的表达式函数与方法（STO + Chrome 全通）

### 1.1 字符串方法与函数
- `.slice(start[, end])` / `slice(text, start[, end])`：支持负数下标（如 `@entry.slice(0, -1)` 退格）。
- `.substr(start[, len])` / `substr(...)`、`substring(start[, end])`
- `.indexOf(sub[, start])` / `indexOf(text, sub[, start])`
- `.lastIndexOf(sub[, start])` / `lastIndexOf(text, sub[, start])`
- `.charAt(i)` / `charAt(text, i)`、`.charCodeAt(i)` / `charCodeAt(text, i)`
- `.startsWith(pre)` / `.endsWith(suf)`（编译为 STO 安全 `indexOf==0` 与 `slice` 比对，避免旧浏览器/STO 缺失方法报错）
- `.includes(sub)` / `contains(text, sub)`
- `.concat(...)` / `concat(...)`、`.trim()` / `trim(...)`、`.replace(a, b)`、`.replaceAll(...)`、`remove(text, sub)`
- `.toLowerCase()` / `lower(...)`、`.toUpperCase()` / `upper(...)`、`.toFixed(n)` / `fixed(num, n)`、`.toString()` / `text(...)`
- `.length` / `length(text)`、`left(text, count)`、`right(text, count)`

### 1.2 数学运算与 `Math.*`
- 取模运算符 `%`（与 JS 符号一致）及 `+` `-` `*` `/` `>` `<` `>=` `<=` `==` `!=` `&&` `||` `!`
- `Math.random()` / `random()`
- `Math.floor(x)`、`Math.ceil(x)`、`Math.abs(x)`、`Math.min(...)`、`Math.max(...)`
- `Math.round(x)` / `round(x)`（自动降为 STO 安全的 `Math.floor(((x)*1)+0.5)`，与 JS `Math.round(-2.5) === -2` 语义一致）
- `Math.pow(a, b)`、`Math.sqrt(x)`、`Math.log(x)`、`Math.exp(x)`
- 三角函数：`Math.sin`、`Math.cos`、`Math.tan`、`Math.asin`、`Math.acos`、`Math.atan`、`Math.atan2`

### 1.3 日期、时间戳与时钟（`Date.*` / `Now.*`）
- `Date.parse(str)` / `dateParse(str)`
- `Date.UTC(year, month0[, day, h, m, s, ms])` / `dateUTC(...)`（注：`month0` 为 `0..11`）
- `Date.now()` / `nowMs()` / `Now.getTime()` / `Now.valueOf()`（自动与虚拟时钟 `window.__zeeClock` 同步）
- `Now.getFullYear()` / `nowYear()`、`Now.getMonth()` / `nowMonth()`（注：**Axure 原生返回 `1..12`**）、`Now.getDate()` / `nowDay()`、`Now.getDay()` / `nowWeekday()`、`Now.getDayOfWeek()`、`Now.getMonthName()`
- `Now.getHours()`、`Now.getMinutes()`、`Now.getSeconds()`、`Now.getMilliseconds()`、`Now.getTimezoneOffset()`、`Now.toISOString()`、`Now.toLocaleDateString()`、`Now.toLocaleTimeString()`
- `Now.addYears(n)`、`Now.addMonths(n)`、`Now.addDays(n)`、`Now.addHours(n)`、`Now.addMinutes(n)`、`Now.addSeconds(n)`、`Now.addMilliseconds(n)`（返回毫秒时间戳，便于差值倒计时）

### 1.4 Axure 全局只读属性
- 时间：`Year`、`Month`、`MonthName`、`Day`、`DayOfWeek`、`Hours`、`Minutes`、`Seconds`、`Time` 及 `GenYear`..`GenTime`（注：**用户已声明的同名全局变量［如 `$hours`/`$minutes`/`$seconds`/`$day`/`$month`/`$year`］优先级高于时钟只读属性**；已在 Axure `variables.js`、直出 `[[hours]]` 编译器、CDP 虚拟时钟惰性查找及 Studio 运行时四端对齐）
- 页面与视口：`PageName`、`Window.width`、`Window.height`、`Window.scrollX`、`Window.scrollY`、`Cursor.x`、`Cursor.y`
- 当前元件与拖拽：`This.width`、`This.height`、`This.x`、`This.y`、`This.left`、`This.top`、`This.right`、`This.bottom`、`This.opacity`、`This.rotation`、`This.name`、`This.text`、`This.scrollX`、`This.scrollY`、`DragX`、`DragY`、`TotalDragX`、`TotalDragY`、`DragTime`

### 1.5 小数格式化与字符串切片边界说明
- `.toFixed(n)` / `fixed(num, n)` 已在 RP/1 编译期、Python `ReferenceRuntime`、Axure STO（配合 `((expr)*1).toFixed(n)` 或函数形态）与 Studio 运行时四端打通实测（例如 `(3.14159).toFixed(2)` → `"3.14"`）。
- `.split(...)` 不予开放的原因已由 Axure STO 实测证实：即使 STO 放行，Axure 运行时 `castSto` 按 `computedType:"string"` 强转会把数组还原为逗号拼接串（例如 `"a,b,c".split(",").length === 5`），因此改用 `.indexOf()` + `.slice()` / `.substr()` / `.charAt()` 替代。

## 2. 已暴露的原生活性事件与动作

### 2.1 RP9 原生事件
- 交互与鼠标：`click`、`dblclick`、`mousedown`、`mouseup`、`mousemove`、`mouseover`、`mouseout`、`mousehover`、`longclick`、`contextmenu`
- 表单与键盘：`focus`、`blur`、`change`、`selectedchange`、`selectionchange`、`select`、`unselect`、`keydown`、`keyup`
- 容器与页面：`statechange`、`swipeleft`、`swiperight`、`swipeup`、`swipedown`、`dragstart`、`drag`、`dragdrop`、`move`、`show`、`hide`、`rotate`、`scroll`、`scrollup`、`scrolldown`、`load`、`pageload`、`resize`、`adaptiveviewchange`

### 2.2 RP9 原生动作与控件能力
- 动作：`set-text`、`set-variable`、`set-panel-state`、`move`、`set-size`、`rotate`、`set-opacity`、`bring-to-front`、`send-to-back`、`set-image`、`scroll-to`、`close-current`、`show`、`hide`、`toggle`、`enable`、`disable`、`focus`、`set-check`、`set-selected`、`set-option`、`link`、`open-link`、`wait`、`raise-event`、以及完整 `data-*` 中继器动作。
- 控件属性：`input` 与 `textarea` 支持 `readOnly: true`（原生 `TextBox`/`TextArea` 的 `ReadOnly` 布尔槽）及 `value="=$var"` / `value="=..."` 运行时文本绑定（写入 `SetWidgetFormText`）；未显式指定 `fill` 时若默认底与前景对比度 `< 3.0` 且所在容器底对比度 `>= 3.0`，自动透明继承容器底色并通过 `no_invisible_text`（`E_INVISIBLE_TEXT_CONTRAST`）拦截隐形文本。

## 3. RP11 专属特性（目标 RP 9 时显式门禁拒绝）

- `apply-style`（`Axure:InteractionApplyStyle` / `InteractionApplyStyleInfo` 标签为 RP 11 新增）
- 仅 RP 11 存在的事件与 FCall：`OnErrorSet`、`OnErrorRemoved`、`OnBeforeItemLoad`；`ToLowerCase`、`GetErrorState`、`SetErrorState`
- RP 9 的 `EnableDisableWidgetsInfo.enable` 为布尔值（仅支持 `enable`/`disable`），不支持 RP 11 `toggle-enabled`

## 4. 明确不受 Axure STO / 运行时支持并已拦截的能力

| 写法 | 实测现象 / 根因 | 替代写法 |
|---|---|---|
| `.split(...)` 与 `[idx]` 下标 | 即使 `split()` 被 STO 通过，`castSto` 按 `computedType:"string"` 强转会把数组还原为逗号拼接串（如 `"a,b,c".split(",").length === 5`）；`[i]` 触发 STO 语法错 | 用 `.indexOf()` + `.slice()` / `.substr()` / `.charAt()` |
| `Math.round(x)` 直接发给 STO | STO 编译器拒绝直接写 `Math.round` | 编译器自动降为 `Math.floor(((x)*1)+0.5)` |
| `Date.now()` / `new Date(...)` | STO 拒绝 `Date.now` 属性调法及 `new` 构造器 | `nowMs()` / `Now.getTime()`、`Date.parse(...)`、`Date.UTC(...)`、`Now.*` |
| `Math.PI` / `Math.E` | STO 拒绝未注册常量字段 | 直接写数值常量 `3.141592653589793` |
| `String.fromCharCode` / `padStart` / `repeat` / `parseInt` / `parseFloat` | 不在 RP9 STO 允许集 | 从常量字符池 `.charAt(i)` 抽取，数字转换用 `number(...)` |
| `TextBox` 静态旋转（编辑器属性） | RP9 `TextBox` 静态样式不支持旋转预览 | 由编译器自动发射 `OnLoad` 居中 `rotate` 动作恢复角度，保留原生可编辑性 |
