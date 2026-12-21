// 新设计的默认流程只有一个：先自由写普通 HTML/CSS/SVG，冻结原始字节与测量几何，再把真正需要的
// 数据和交互映射到原生 Axure 元件。模型能看到的所有入口（MCP 指令、generate_prototype 描述）都从这里读取，
// 不再各自维护一份，也禁止任何旧的任务决策/brief 流程重新进入默认引导。
export const DESIGN_FLOW_INSTRUCTIONS = Object.freeze([
  'For a new visual prototype, first freely design ordinary HTML/CSS/SVG. Submit it once with generate_prototype({output,design:{html or source,viewport}}) to freeze original bytes and measured geometry. Do not start from a gallery screen or plan the composition around Axure primitives. Honor explicit user native requirements with design.requiredNative; this does not prescribe the visual composition.',
  'For static tabular data use a semantic HTML <table> with contiguous th/td cells and border-collapse:collapse for direct cell editing.',
  'Only after the freeze, use the returned capability card and studio_describe(html-design,draft,name) to map genuinely required data and behavior to actual native widgets. Call the same tool with {output,design:{draft,mapping}}; use an explicit empty mapping only when there is no required native behavior. Keep the layout, verify the real interactions. Existing projects are edited in place; unsupported native requirements are errors, not drawings.',
  'Use revise_prototype to edit an existing RP/1 project with its .rp; preserve the shared baseline for native edits.',
  'Use export_prototype for official Axure HTML from an existing .rp, and verify_prototype to run real clicks, drags, swipes, fills, waits and geometry/state assertions in headless Chrome. Use gui_roundtrip when evidence must include editor open/save/reopen. Report structure, HTML export and browser behavior as separate results.',
]);

export const GENERATE_PROTOTYPE_DESCRIPTION = '新稿默认 design（HTML/SVG → 可编辑 Axure，含原生槽位）；原生 RP/1 用 spec/rp1，旧稿用 revise_prototype。';

// 任何出现在默认指令或工具描述里的这些说法，都意味着旧流程又回来了。
export const RETIRED_DEFAULT_FLOW_PATTERNS = Object.freeze([
  /generate_prototype\(\s*\{\s*brief\s*\}\s*\)/,
  /brief\s*开启任务决策流/,
  /任务决策表/,
  /needs-design-decisions/,
  /For every new product brief use generate_prototype/,
]);

export function isDefaultFlowTextClean(text) {
  return DESIGN_FLOW_INSTRUCTIONS.every(line => text.includes(line))
    && !RETIRED_DEFAULT_FLOW_PATTERNS.some(pattern => pattern.test(text));
}
