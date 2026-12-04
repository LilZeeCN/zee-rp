# Development and Checks

- Use Python environment with `pillow`, `numpy`, `jsonschema` for RP/1 compiler checks (`ZEE_PYTHON` overrides Python binary).
- Env overrides when local Axure templates/installations are tested: `AXURE_BLANK_TEMPLATE_RP9`, `AXURE_BLANK_TEMPLATE_RP11`, `AXURE_APP_RP9`, `AXURE_APP_RP11`, `AXURE_SETTINGS_ROOT`, `AXURE_RUNTIME_SCRIPTS`.
- Missing prerequisites must be reported as skipped/missing, never passes. Never overwrite original `.rp` fixtures or protected outputs.
- Build a verified release candidate from a clean commit: `npm run release:candidate -- --out ../zee-rp-candidate-output`.
