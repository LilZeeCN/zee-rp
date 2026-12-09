---
name: zee-rp
description: Compile RP/1 specifications into native Axure (.rp) prototypes and edit Studio/native files.
---

# zee-rp Domain Notes

## Minimal RP/1 Indented DSL Skeleton
```text
rp/1 target=9 name="App Name" domain=mobile theme=mobile-hifi
palette:
  $brand = "#2563EB"
var $count: number = 0
var $status: text = "待处理"

page #home name="首页" device=iphone-17
  column #shell padding=16 gap=12
    label #title [fillxhug] "='Count: ' + text(var.count)" fontSize=18 fontWeight=600
    input #reason [fillx44] value="" placeholder="请输入原因"
    label #err_msg [fillxhug] "请填写原因" hidden=true
    button #submit [fillx44] "提交" variant=primary
      +onClick:
        if @reason == "":
          show err_msg
        else:
          hide err_msg
          set $status = "已提交"
          goto detail

page #detail name="详情" device=iphone-17
  column #detail_root padding=16 gap=12
    label #detail_status [fillxhug] "=var.status" fontSize=16
```

## Non-Obvious RP/1 Rules
- **Expressions vs literals**: Leading `=` evaluates an expression (standalone `=` or `\=` stays literal). Read globals via `var.name` (or `[[name]]` in raw text) and inputs via `@inputId`; interpolate with `${...}`.
- **Input value**: Native `input` / `textarea` reads and initializes via `value` (not `text`).
- **Action placement & coords**: Attach `+onClick:` / events to leaf widgets or `dynamic-panel` (not pure layout containers). `@w.x` / `@w.y` are page-absolute coordinates.
- **Sizing**: Use `[fillxhug]` for vertical containers, cards, multi-line labels, panels, and repeaters; use `[fillx44]` or `[120x44]` for buttons/inputs.

## Proved Native Behavior First
- For shared Kanban columns, named adaptive view switches, or per-row repeater rendering, query `prototype_recipe` (`shared-repeater-views`, `native-adaptive-switch`, `native-repeater-itemload`) and reuse only recipes marked `official-reference-passed` (never silently substitute `not-eligible` experiments).
- Proof covers the shipped example, not your adapted project; verify your adapted widget IDs via `verify_prototype` and report source diagnosis, native assembly, and real browser results separately.
