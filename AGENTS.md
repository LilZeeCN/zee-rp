# zee-rp Engineering Rules

- **Truth hierarchy**: Keep `constructed`, `structure`, `browser load`, and `preview behavior` strictly separate; never extrapolate a lower-level check into a higher-level claim.
- **No forged passes**: Report missing prerequisites as skipped/missing, never pass. Never hand-edit snapshots or `test/baseline-shas.json` to mask failures; keep original failure regressions intact.
- **Behavior-level gap grading**: Claim/update real gaps in `docs/gaps.md` conservatively (never inflate unverified capabilities).
