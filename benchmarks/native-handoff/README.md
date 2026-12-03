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
