# Podcast quality-desk holdout and cold-start rerun

The [task and fixture brief](brief.md) was frozen before the first comparison. An independent author using archived `44c0e68` built and refined the older-engine control without access to the candidate. The first evaluated candidate was a genuine transfer to a new brief; later candidate revisions were informed by this comparison and are **not** untouched holdouts. The final nine-page editable prototype comes from [the semantic source](../../../examples/composition/podcast-quality-desk.json).

The timed candidate desktop file passed 41 independent official-player assertions; a separate phone-width file also passed 41. The control passed 39 common assertions on the unchanged file. The control uses two adjacent same-name objects for a field label and the field itself, so the replay chooses the actual field by native identity. An exporter substitution of spaces with NBSP previously made valid buttons appear missing to source-based replay; the new verifier test checks the match and still refuses ambiguity.

Results: [recorded.json](recorded.json). Both prototypes passed the strict native handoff check. The generated design wins the latest model's task-oriented comparison: prioritized work first, blockers together, explicit required fields, and faster scanning at handoff. The model explicitly says **same overall quality tier**, and credits the hand-built control with stronger visual execution on detailed screens. No live editor re-edit on this sample and no human design panel are claimed.

The catalog timings use an externally frozen earlier denominator of 51.523 s from the older AI-assisted workflow. The newer tool starts from already prepared equivalent semantic source. At approximately 470 ms across two cold batches on a fresh source tree (no project bytecode and no reusable prior prototype) the candidate is about 110× against that denominator. Installed interpreter libraries retain their normal bytecode in this condition. With all Python bytecode disabled, 578 ms is about 89×, not 100×. Identical native layout/interactions and 102 official replay steps were independently checked on the timed result. Do not treat these numbers as a general or human-only productivity guarantee.

Candidate commands:

```sh
node benchmarks/native-handoff/reflow/replay.mjs /path/to/empty-directory examples/composition/podcast-quality-desk.json
ZEE_VERIFY_PODCAST_OFFICIAL=1 ZEE_PODCAST_TIMED_RP=/path/to/empty-directory/3/cold.rp \
  node --test --test-concurrency=1 --test-name-pattern=1100 test/native-podcast-holdout-check.mjs
node benchmarks/native-handoff/podcast/control-replay.mjs /path/to/control.rp /path/to/control.json /path/to/result.json
```

The later structured-facts revision records 44 assertions at each tested width (including the actual timed desktop file). Episode length and received materials are separate native text elements generated from one canonical record; updating the input changes those facts in every downstream decision view. A second unlabelled model comparison again preferred the candidate modestly and found **no full quality-tier difference**. The independent control still has advantages in dense table comparison and in exact review-to-entry alignment.
