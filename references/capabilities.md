# Capabilities and Verification Boundaries

- **Evidence levels**: Keep `constructed`, `structure`, `browser load`, and `preview behavior` strictly separated.
- **Native RP9/RP11**: Template-free synthesis (`create-blank-project`, `dynamic-panel`, `repeater`, `input`, `textarea`, `radio`, `checkbox`, `combobox`, `listbox`), `diff-rp`, `repair-rp`, `downgrade-rp`, `build-library`, `native-check --compile`.
- **Studio Free Canvas**: 13 `studio_*` MCP verbs, `studio/commands/taxonomy.mjs` command registry, incremental `scenePatch`, three-way merge (`document-merge.mjs` / `sync-native.mjs`), HTML code export (`export-code.mjs`), native `.rp` export (`export-rp.mjs`).
- **RP/1 Compiler**: Indented `.rp1` + JSON AST, imperative `if/elif/else` + `wait` continuations, 25 unified functions in `scripts/rplang/functions.json`, `no_invisible_text` WCAG contrast audit.
