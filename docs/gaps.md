# Live Gap Queue

Rules: grade strictly by verified behavior (never inflate); downgrade/close on counterexample; keep only open or platform-boundary items (closed history lives in git log & CI tests).

| # | Gap (behavior-level) | Acceptance Bar | Status |
|---|---|---|---|
| 1 | General cross-domain visual design uplift from a one-sentence brief (beyond template-passing fixtures) | Same-model blind eval across diverse briefs + native acceptance + strong baseline | **open** |
| 2 | Plain text widget rotation does not render in Axure RP9 published HTML (persists in `.rp` and editor) | Platform boundary unless Axure exposes capability bit | **won't-fix (platform)** |
| 3 | RP/1 direct library widget references (`index-library` / `clone-library-widget` exist in CLI) | Reference `.rplib` item directly from RP/1 spec and verify native build | **open** |
