# zee-rp Engineering Rules

- **Truth hierarchy**: Distinguish `constructed`, `structure`, `browser load`, and `preview behavior`; never extrapolate a lower-level check into a higher-level claim.
- **No forged passes**: Report missing prerequisites as skipped/missing, never pass. Never hand-edit snapshots or `test/baseline-shas.json` to mask failures; keep original failure regressions intact.
- **Live gap queue**: Claim/update real gaps in `docs/gaps.md` using behavior-level grading (conservative, never inflated).
- **Check before claiming**: Search `studio/commands/taxonomy.mjs`, `studio/command-contracts.mjs`, and `references/capabilities.md` before inventing new commands or behaviors.
- **Gates**: Run `npm run test:studio-parity`, `npm run test:layers`, and `npm run test:artifacts` before committing. Browser tests require `CHROME_BIN` and `--test-concurrency=1`.
