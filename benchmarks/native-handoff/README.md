# Independent native-handoff pilot

Two briefs, one fresh GPT-6.2 Sol / low Codex session per brief and version in isolated output directories. Control: v0.4.9-rc.1 commit `2a49717`. Candidate snapshot: `9345ac4` plus semantic page composition before the final documentation and predicate improvements. Both had the same public RP/1 documentation relevant to the release; the candidate additionally exposed the new entry's quick-start. Neither saw the tests or a solution to these briefs. Shell was used only for reading offered documentation and invoking the generation entry, which copied each successful build into a timestamped draft folder. Both could use any exposed authoring path.

Independent replay in official Axure HTML/Chrome and re-read of the actual native project, not the source or author's self-report:
- Workshop: 69.3 s control, 43.3 s candidate to the first behavior-passing draft (11 independent steps each). Old version missed the named, editable conditions gate. Candidate authored all 2 pages semantically; compressed source was 11,613 vs 1,991 bytes before whitespace.
- Night ride: 59.9 s vs 53.8 s (15 independent steps each). Old version again missed the right-panel readability gate. The candidate **chose the legacy page layout path** for all 3 pages. This measures capability/discovery end-to-end, not performance of the composition compiler in isolation.
- Those figures are approximately **1.60×** and **1.11×** for behavior-only completion, not for same-quality visual or editor-handoff completion. The old lane never produced an editor-handoff-passing draft on either brief, so there is no valid old-lane duration for that joint threshold. No human time or blind visual score was collected. Do not claim 100×, or treat wall-clock completion of the agent transcript as time to first valid draft.

Re-evaluate a captured batch with:

    node benchmarks/native-handoff/replay.mjs <batch-directory>

Layout: `{control,candidate}-{desk,mobile}/timing.json` (epoch-ms `start` when the brief was delivered) and `drafts/<epoch-ms>/` with `source.json`, `design.rp`, and its baseline. A draft that is missing or fails is not assigned an artificial passing time. The checked-in JSON preserves measured outcome aggregates. New issues found during inspection should be added to independently authored scenarios, not papered over by editing the author-reported result.

The enduring acceptance goal is a denominator where both paths pass the exact same bar: complete functional walkthrough, editor open and restricted human edit/save/reopen, unlabelled visual review by a real product designer, and comparable timed brief-to-passing first draft. These pilot briefs and fixtures do not establish that broader goal.

## Frozen-plan catalog benchmark, 2026-12-03

The [frozen plan](frozen-catalog-plan.json) describes one index, six device-specific native forms, and six receipts. It fixes content, states, and acceptance instead of pixel coordinates, and was hashed before starting the control. The old author was explicitly allowed to programmatically expand the plan. The newer tool builds straight from the same plan, not from copied Axure pages.

- Historical control `2a49717`: 76.36 s to behavior-passing output, but did not meet right-panel readability. Excluded from the ratio.
- Comparable functional/structural control `9345ac4`: 51.52 s from receipt of the frozen plan to the behavior- and native-handoff-passing first draft. GPT-6.2 Sol (low), fresh session, named native cases allowed.
- Candidate: 1.353–1.421 s across three cold starts, median 1.357 s. First valid file includes native pages, inputs, 24 events and 36 editable cases. Pictures for independent review are generated separately. Both arms pass **102/102** independent official Axure browser checks including a lower-case wrong code on each device. These numbers show **38.0× for this functional/structural comparison**, not 100× nor design parity certification. The candidate was improved using this plan as a development case; these are replay timings with the improved engine, not a held-out full experiment.
- Three fresh model reviews had randomized A/B identities and the same rubric. The first two preferred the control, citing priority and hierarchy of pickup information. The third preferred the candidate after layout, copy, and receipt revisions. It rated the candidate's task path 5/5 versus 3/5 but did **not** find sufficient evidence that the overall design was a level higher. No human blind score or fresh GUI save/reopen is claimed. The offline/native text-anchor mismatch uncovered during this review was fixed separately after the third screenshots.
- Speed ceiling: with the existing control, 100× requires ≤515 ms. The process start was ~232 ms; after warming the process and disabling generated-image sheets, fresh projects still cost ~953–1098 ms (Python layout ~427–448 ms; native assembly ~495–620 ms). Incremental paint caching cannot establish that cold target on unfamiliar plans. Next compare a single direct native graph pass, without the per-page serialization boundary, against the same gates.

Independent replay:

    node benchmarks/native-handoff/catalog-replay.mjs benchmarks/native-handoff/frozen-catalog-plan.json <prototype.rp> <report.json>

See [measured evidence](recorded-fixed-catalog.json) for actual timings and the original blind reviews.

## Shared native graph and the night-school holdout

[The night-school plan](held-out-night-school.json) was committed and hashed before
altering native assembly. It is a new domain, mid-width canvas, and dark theme
in the same catalog/form/receipt family. The old candidate and new candidate
both compile it from scratch. No output or page cache is used in the timings.

- Cold median **1.335 s → 0.857 s** on the holdout, comparing the previous fast generator with the new graph path. Both passed 102/102 steps through the official Axure HTML exporter and browser. New output retains all 13 pages, 405 native widgets, 24 events and 36 named cases.
- All 13 offline preview images had identical pixels before and after the performance change. This proves the layout renderer did not trade design away; it **does not** prove a visual improvement or independently confirm the editor.
- On the earlier development plan, the new median was **0.793 s** against the same **51.523 s** AI-assisted old-version first draft, about **65×** for this functional/structural slice. Do not transfer that ratio to the new plan or report 100×. Neither timing includes a human visual review or a real editor edit/save/reopen. No human review or successful GUI interaction edit was obtained in this pass.
- Uncached supported RP/1 pages are built as one native document: one shared page graph through widget creation, interaction binding and editable naming; then one package serialization before read-back. Complex package closures and explicitly cached builds retain the existing path, covered by parity and regression tests.

See [measurements](recorded-shared-graph.json). To prove real editor handoff,
select “核对并签到” on the “签到 · 水墨里的夜市” page in Axure RP 9,
inspect its three cases, change the accepted value from `Ink213` to
`Ink325`, save as a copy, reopen and rerun the unchanged plan with only that
expected code changed. Also test the old code now fails, the empty field still
has its own message, and the other 5 forms still accept their own codes.

## Resident compiler and measured design changes

The same Python compiler can now stay loaded in the MCP process, independent
of the current plan. The fast inline structured request chooses this execution
path; exports, source files, variants, and programs keep their existing paths.
The worker clears plan-specific text measurements before each request; both
plans alternate into unused output paths with `noCache: true`. An installation
can disable the resident worker with `ZEE_DISABLE_RESIDENT_COMPILER=1`.

- Public stdio benchmark: earlier-plan warm median **0.317 s**, new night-school design plan median **0.390 s** (five runs each). First earlier-plan request took **0.541 s** after initial connection, or **0.803 s** including connection and process startup. Against the previous same-plan 51.523 s functional/structural first draft, the warm result is **about 163×**; whole startup is **about 64×**. Independent behavior tests are excluded from both clocks. Do not use these numbers as a universal end-to-end or human-design improvement claim.
- Files produced by the measured public MCP requests were separately accepted by official Axure and passed **102/102** browser steps each, with editable controls and no native handoff findings.
- On [the frozen design review plan](frozen-night-school-design.json), night-school vocabulary, readable list columns and native TextBox focus were adopted. Three source-hidden model reviews preferred the newer versions for specific tasks, not by a whole design tier. The receipt variant that caused harder scanning was discarded. Real editor save/reopen is still a distinct check.

Reproduce through the actual public MCP client, using an empty existing output directory:

    node benchmarks/native-handoff/resident-replay.mjs <empty-output-dir> <timings.json>

See [timings and blind reviews](recorded-resident-and-design.json).

## Workflows and process restarts

The JS server now loads tool schemas without booting the full Studio runtime,
and starts the Python compiler in parallel. Save publishes the staged build
without a second directory copy. Timed requests compile new documents with
no page or project cache and still run the native readability/structure gate.

- Against 51.523 s for the matched AI-assisted functional/structural 13-page
  control, fresh restarts without a runtime code cache took a median
  **0.587 s (~88×)**. This is not 100×.
- With Node and Python bytecode caching explicitly configured, five new
  processes after the first setup run took a median **0.493 s (~104×)**.
  The first run took **0.729 s**, included separately. These caches store
  compiler modules, not prebuilt pages or a previous user's plan.
- Task pages separate the primary action and feedback from return. A native
  handoff layout (catalog plan visual.receiptStyle = "handoff") emphasizes
  a physical pickup receipt; ordinary receipt leaves brief confirmations
  simple. Blind model reviewers found a full-tier improvement in one
  device-pickup experiment, not in the night school. This is not a general
  design quality pass.
- The earlier night-school file passed a real RP9 right-panel condition edit
  and save/reopen. Official browser verification passed **23/23** after
  the edit: old and lowercase codes failed, the new exact code proceeded,
  and other course behavior remained intact. No screenshots or binaries
  are checked in.

See [raw measurements and design limitations](recorded-cold-and-workflow.json).

A new same-plan night-school control produced two passing behavior drafts
(102/102 each), but both failed native handoff due to 26 formula-based viewport
conditions. Do not divide those elapsed times by the new build time.
The new fixed-width implementation achieved a cold median of 0.647 s across
five new processes without bytecode caches, with independent 102/102 behavior
for the timed output. A model blind review of the four actual Axure-player
states found the new design a tier higher on this brief. This is separate
from the greater-than-100× cached-restart result for the device catalog,
and does not replace a live editor or multi-width comparison. See the
[night-school comparison](recorded-night-school-comparison.json).
