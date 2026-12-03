# Native repair intake, desktop and phone

A single shareable RP/1 plan declares the business rules, grouped page and two
view sizes. The native .rp has the same TextBox and the same three human-named
submit cases at both widths. No clone, script player, or formula-based screen
switch is needed. This is a different implementation challenge from repeating a
catalog: one intake screen must reflow and preserve a user's failed form state.

- Both 390 and 880 px official flows pass for the measured candidate and the
  **visually repaired** manual comparison. Includes empty, wrong case, retaining
  the attempted value, correct code, receipt and return.
- A separate same-page resize check confirms the input and its error message
  survive a window expanding from 390 to 880 px.
- Measured cold median **0.493 s**, warm median **0.060 s**, five trials each
  through MCP with no generated page/artifact caching. The old implementation
  yielded a visually flawed first draft in 25.5 s and a confirmed repair in
  another 77.0 s of session wall time. The approximately **208×** example is
  combined active wall time against the full cold build; it is not an
  uninterrupted comparison or a universal result. See recorded.json.
- The newer design beat the flawed old draft but **tied the repaired version**
  in the official-preview model review. The remaining difference was one extra
  consistency point; two weak spots for both were red initial help and insufficient
  distinction between existing help and a true failure.
- The defect the blind review caught became an engine rule: generated input
  borders and card/page backgrounds now move along with their logical native
  owner even on the manually authored adaptive path.

Run with an existing empty directory and MCP dependencies installed:

    node benchmarks/native-handoff/reflow/replay.mjs <empty-directory>
    ZEE_REFLOW_CAPTURE=1 node benchmarks/native-handoff/reflow/verify.mjs <timed.rp> <new-proof-directory>
    node benchmarks/native-handoff/reflow/resize.mjs <timed.rp> <new-official-html-directory>

Native replay, capture and resize require a local supported Axure and Chrome.
The benchmark does not include independent verification in either arm.
