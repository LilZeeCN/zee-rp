# Review desk, independent workflow comparison

The frozen example is [review-desk.json](../../../examples/composition/review-desk.json). The brief held the six page purposes, five records, deadlines, waiting reasons, two deep links, approve/return behavior, and empty-state handoff constant. The older engine's independent author received the same brief, was free to choose a polished layout, and produced a six-page `.rp`. No intentionally weakened control was used.

Run five clean MCP processes with an empty output directory; no run can reuse a generated page or prototype:

```sh
node benchmarks/native-handoff/reflow/replay.mjs /path/to/empty-directory examples/composition/review-desk.json
ZEE_VERIFY_DECISION_OFFICIAL=1 ZEE_DECISION_TIMED_RP=/path/to/empty-directory/3/cold.rp \
  node --test --test-concurrency=1 --test-name-pattern=1000 test/native-decision-queue-check.mjs
```

[Recorded evidence](recorded.json) includes all measured trials and the official replay on the actual timed file. The strict handoff report and official preview judge different properties. The older source and timed candidate both passed 21 common browser checks in the prior priority-only comparison; the final candidate passed 27 on the timed desktop artifact and on an independently generated phone-width artifact. Separate negative tests reject ambiguous records, routes, context crossovers and contradictory empty-state handoff. No editor GUI round trip was done on this particular sample.

The final desktop design did not win by a full tier in the blind model review. It makes urgent work and an empty queue easier to spot; the hand-built control uses more consistent slots for status rows and navigation. The two share many design strengths. Do not interpret the elapsed-time difference as a broad proof of design uplift or as a guarantee for an arbitrary prototype.

## Choice-first variant

[review-decisions.json](../../../examples/composition/review-decisions.json) reuses the same brief but exposes no reason field before choosing “return.” Approval is a direct native link; the return branch has its own context, named empty check, native focus and cancel. The exact timed desktop file passed 22 official checks, as did the separate 390px variant. An independent library inventory scenario passed 21 checks with two different exception forms. Desktop keyboard input was accepted immediately after selecting Return; the phone-width artifact does not move focus automatically.

The final unlabelled model comparison gives the candidate a modest advantage in clarity, hierarchy and craft, and gives the older control better spatial consistency. It **does not** find a full-tier improvement. The separate return form still adds a page transition. No new hands-on editor GUI round trip is claimed.

[Choice and cold-start evidence](recorded-choice-and-startup.json) separates timing from quality. In the stricter catalog run that disables Python bytecode lookup even for installed libraries, the native assembly change improved the median end-to-end time but still fell short of 100×. A clean-source run permitting installed runtime bytecode was faster (roughly 0.53 seconds end-to-end with the lazy-parser change), still not 100× against the historical 51.523-second first draft. The version-probe experiment was slower in two alternated runs and was removed. The warm process is not reuse of any generated document.
