---
name: zee-rp
description: Compile RP/1 specifications into native Axure (.rp) prototypes and edit Studio/native files.
---

# zee-rp Domain Authoring Notes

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
- **Expressions vs literals**: Text starting with `=` evaluates an expression (`=` alone or `\=` stays literal). Read global vars via `var.name` (or `[[name]]` in raw text) and inputs via `@inputId`; string interpolation uses `${...}`.
- **Input value**: Native `input` / `textarea` reads and initializes via `value` (not `text`).
- **Action placement & coords**: Attach `+onClick:` / events to leaf widgets or `dynamic-panel` (not pure layout containers). `@w.x` / `@w.y` are page-absolute coordinates.
- **Sizing**: Use `[fillxhug]` for vertical containers, cards, multi-line labels, panels, and repeaters; use `[fillx44]` or `[120x44]` for buttons/inputs.
- **CLI workflow**:
  - Compile & build `.rp`: `node scripts/proto.mjs generate --spec <file.rp1> --out-dir <dir> --out-rp <out.rp>` (or `node scripts/proto.mjs check --spec <file.rp1>`).
  - Structural verify: `node scripts/rp-read.mjs <out.rp> --json` (must report `problems: 0`, `danglingRefs: 0`).
  - Self-discover syntax/functions: `python3 scripts/rp_workflow.py` (`capabilities` / `diagnose`) or `python3 scripts/rp_language_cli.py --help`.


## Use proved native behavior before inventing interactions
- If the brief needs shared Kanban columns, query `prototype_recipe({ capability: "shared-repeater-views", includeSource: true })`. Use `native-adaptive-switch` for a named view/Base switch and `native-repeater-itemload` for per-row rendering. List `nativeAuthoringOptions` from `prototype_recipe({})` for other needs.
- Only reuse a native recipe marked `official-reference-passed` for the matching need. The proof covers the shipped example, not the new project. Do not quietly substitute `not-eligible` experiments.
- After adapting a recipe, express the product's behavior checks using its actual widget IDs. Use `verify_prototype` with the official engine for a claim of native behavior; report source diagnosis, native assembly, and real player results separately. Do not add interactions the brief does not need.
