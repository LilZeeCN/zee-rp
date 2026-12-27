// Built-in MCP Skills (SEP-2640) served via @modelcontextprotocol/server/ext/skills.
// Zero tools/list token overhead; digest-verified across both 2026-07-28 and 2025-11-25 eras.

const discoveryGuide = 'Use listed tools directly. When discover_tools is listed, call discover_tools({name}) for the public schema and example or discover_tools({intent}) to search. For an unlisted target, use invoke_tool({name,arguments}) in this session. Strict profiles only allow their listed tools.';

export const ZEE_RP_SKILL_NAMES = Object.freeze([
  'zee-rp-authoring',
  'zee-rp-studio',
  'zee-rp-async-events',
  'zee-rp-surgical-rp',
]);

export function buildZeeRpSkillFiles() {
  return {
    'zee-rp-authoring/SKILL.md': `---
name: zee-rp-authoring
description: HTML-first Axure prototype authoring, RP/1 editing, and truth-hierarchy verification in zee-rp.
---

# zee-rp Authoring Guide

${discoveryGuide}

## Default New-Design Workflow
1. Freely design ordinary HTML/CSS/SVG for the requested product.
2. Freeze original bytes and measured geometry once with \`generate_prototype({ output, design: { html, viewport } })\` (or \`source\`).
3. Use the returned capability card and \`studio_describe({ topic: "html-design", ... })\` to map genuinely required data and interactive behavior to native Axure widgets.
4. Call \`generate_prototype({ output, design: { draft, mapping } })\` to emit the editable \`.rp\`. Use an explicit empty mapping only when no native behavior is required.
5. For static tabular data, use a semantic HTML \`<table>\` with contiguous \`th\`/\`td\` cells and \`border-collapse: collapse\`.

## Editing Existing Prototypes
- Use \`revise_prototype\` to edit an existing RP/1 project together with its \`.rp\`; preserve shared baselines for native edits.
- Never silently drop unsupported native requirements — treat them as explicit errors.

## Verification Truth Hierarchy
Always keep these evidence layers strictly separate:
- \`constructed\` / \`structure\`: file built and structural invariants checked.
- \`loaded\`: native Axure load check (via \`gui_roundtrip\` or host check).
- \`preview\`: official Axure HTML export via \`export_prototype\`.
- \`browser behavior\`: real clicks, drags, fills, waits, and assertions in headless Chrome via \`verify_prototype\`.
`,
    'zee-rp-studio/SKILL.md': `---
name: zee-rp-studio
description: Interactive Studio canvas workflow, atomic commands, revision safety, screenshots, and on-demand tools.
---

# zee-rp Studio Guide

## Core Authoring Loop (Included in Default \`author\` Profile)
1. \`studio_open_project\` — open or initialize a Studio project and read project ID + current revision.
2. \`studio_describe\` — discover supported commands, node properties, RP/1 subset syntax, and HTML-design mapping.
3. \`studio_inspect\` — query editable targets, parent layout context, and source coordinates (paginated via cursor).
4. \`studio_command\` — apply atomic edits with \`baseRevision\` and unique \`idempotencyKey\`.
5. \`studio_history\` — inspect revision history, undo/redo, and rollback points.
6. \`studio_screenshot\` — capture current visual output for direct inspection.
7. \`studio_export\` — export to \`.rp\`, runnable code, or project bundle (supports \`async: true\`).
8. \`studio_operations\` — inspect or cancel durable \`op_*\` background operations.

Read \`validationPassed\` and the compatibility report after export. A completed operation can still contain import losses or unverified geometry.
Use \`overwrite:false\` to refuse existing outputs. Bundle import needs an empty target or explicit replacement of a closed Studio project.

## Studio review and collaboration

${discoveryGuide}

- \`studio_stage\` — stage planning metadata and reference packs.
- \`studio_design\` — design review, comparison against prior reviews, and exploration.
- \`studio_scenario\` — semantic interaction checks (with optional \`hitTest: true\` pointer checks).
- \`studio_media\` — asset cropping, masking, and media registration.
- \`studio_merge\` — native sync (\`kind: "sync_native"\`) and multi-branch merges.
`,
    'zee-rp-async-events/SKILL.md': `---
name: zee-rp-async-events
description: Zero-polling long-running tasks and edge-triggered push notifications across MCP 2026-07-28 and 2025-11-25.
---

# zee-rp Async Tasks & Push Events

## MCP 2026-07-28 (Modern Era)
- **Server-directed Tasks (\`io.modelcontextprotocol/tasks\`, SEP-2663)**: When a client declares the tasks extension, \`generate_prototype\` and \`revise_prototype\` (without \`includeImage\`/\`verify\`) automatically promote to a native Task if execution exceeds \`ZEE_MCP_TASK_PROMOTE_MS\` (default \`4000\`ms). Pass \`async: true\` to return a Task immediately, or \`async: false\` to force synchronous completion. Cancel anytime via \`tasks/cancel\`.
- **Predicate Event Push (\`io.modelcontextprotocol/events\`, SEP-3415)**: Subscribe to \`job.changed\` (filters: \`id\`, \`kind\`, \`status\`) or \`operation.changed\` (filters: \`id\`, \`kind\`, \`projectDir\`, \`status\`) via \`events/stream\` (push), \`events/poll\`, or \`events/list\`. Events are edge-triggered (terminal states + first anomaly) with monotonic cursor replay. While a push stream is active, redundant \`<hint>\` blocks are suppressed.
- **LOD 0 Workspace Snapshot**: Read \`zee-rp://state\` for a compact snapshot of active profile, protocol era, running jobs, tracked operations, and latest event cursor.

When polling jobs, start with \`sinceCursor:"0"\`. Pass the returned \`cursor\` to the next request while \`hasMore\` is true. A \`gap\` signals expired history. Refresh active state and inspect affected outputs. The server retains 200 events and 100 terminal jobs by default.

## MCP 2025-11-25 (Legacy Era)
- Receive edge-triggered \`notifications/message\` (\`logger: "zee-rp.events"\`, configurable via \`logging/setLevel\`).
- Subscribe via \`resources/subscribe\` on \`zee-rp://events\`, \`zee-rp://jobs\`, \`zee-rp://jobs/{id}\`, or \`zee-rp://operations/{id}\`. Terminal resources auto-unsubscribe after notifying.
- Passive hosts receive a one-time \`<hint>\` block on the next tool call (separate \`content[N]\` text block; \`content[0].text\` stays pure JSON) and can call \`jobs({ action: "events", sinceCursor, waitMs })\` or \`jobs({ action: "get", id, waitMs })\` instead of tight polling.
`,
    'zee-rp-surgical-rp/SKILL.md': `---
name: zee-rp-surgical-rp
description: Direct surgical inspection and editing of existing Axure .rp/.rplib files.
---

# zee-rp Surgical \`.rp\` & RP/1 Reference

${discoveryGuide}

If discovery is available and rp_command is unlisted, try discover_tools({name:"rp_command"}), then invoke_tool({name:"rp_command",arguments:{action:"describe"}}).

- \`axure_open\` / \`axure_save\` — manage a chained edit session with automatic snapshots and overwrite protection.
- \`rp_inspect\` — read structure, pages, widgets, variables, interactions, and verification summaries.
- \`rp_patch\` — apply targeted edits (text, geometry, styles, bindings, interactions) preserving untouched native records.
- \`rp_command\` — describe or invoke registered low-level \`.rp\` commands directly.
- \`diagnose_prototype\` — inspect full-file RP/1 errors, capabilities summary, and batch expression probes.
- \`sync_prototype\` — synchronize changes between RP/1 sources and native \`.rp\` files.
- \`generate_from_image\` — reconstruct editable prototypes from reference screenshots.
- \`prototype_recipe\` — retrieve canonical RP/1 authoring recipes.
`,
  };
}

export async function createZeeRpSkillsExtension() {
  const { SkillsExtension, memorySkillFiles } = await import('@modelcontextprotocol/server/ext/skills');
  return SkillsExtension.load(memorySkillFiles(buildZeeRpSkillFiles()), { strict: true });
}
