# Lab only: HTML visual composition, editable Axure projection

This directory is **not** exposed by MCP or included in npm. Nothing here recommends a style, loads a sample into an agent prompt, or changes the default runtime. It demonstrates a path the product could later offer, not a release.

## Motivation

HTML authors can directly describe a visual idea with CSS and SVG, group it, and see the result immediately. The existing RP/1 path can be authored freely, but the normal semantic composition surface offers a small vocabulary of named content roles. In the full Studio path, a model can use arbitrary stacks and editable paths, but must choose the lower-level primitives, author the geometry and behavior again, and know where each property survives. A polished blank-page authoring prompt alone cannot remove that translation work. Giving every request the same finished references or role arrangement actively narrows the input before the work starts.

The experiment keeps the screen and geometry authored in normal HTML/CSS/SVG. Capture measured DOM layout, project selected paths as independent native curves, and use short explicit actions instead of guessing what arbitrary JavaScript means. The paint rules do not design a screen: the compiler preserves the visual encoding the author chose. Raster images may still be real assets, not surrogates for meaningful diagrams or controls.

## Run

Dependencies and browser are the repository’s normal Node SDK, Python dependencies, and an executable Chromium. Run from the repo:

```sh
npm ci --ignore-scripts
python -m pip install -r requirements.txt
CHROME_BIN=/path/to/chromium node experiments/creative-projection/run.mjs /new/empty/output
```

The two local fixtures are an interactive hydraulic section and a shellac-disc conservation exhibit. The same investigator authored both in HTML from `briefs/`, knowing that projection was under study. There was no extra external AI invocation, independent blind scoring, or separate equal-budget direct-RP/1 authoring run. The strongest causal comparison is the **same authored input** going through the normal converter and through only the changed projection. HTML runs in Chromium; the current MCP and experimental delivery also use the real MCP stdio, Studio, native .rp and Chromium. For the matched control, keep the existing converter’s measured tree, then go through the same JSON→Studio→native path as the experiment to avoid confounding the broken CLI serialization step.

Expected:
- Both original HTMLs perform the initial, changed, and returned states in real Chromium.
- Ordinary `generate_prototype({source:html})` currently rejects the same fixtures at the serializer’s single-side border parse (`invalid literal… 'bottom'`). Keep that failure.
- The normal converter’s measured-tree control exports a native file, but one ImageBox per SVG island, no native click actions for these JS handlers, and an unchanged fact after the click. This exercises one supported workflow, not a claim that **every** old HTML entry loses **all** JavaScript.
- Experimental delivery: gate 14 native Shape:300 elements / 18 actions / 17 Chromium steps; record 9 / 10 / 15. Read control points out of the .rp and change one point through Studio before a second native export; both original and modified point coordinates must be independently readable. Both trials have 0 unsupported structure refs, dangling refs, and structural problems (the test asserts the exact three fields). No screenshot is imported as a whole-page asset.

## Limits and recommendation

Supported islands are exact-ID, flat SVG paths, solid paints, simple scaling, and bounded explicit click→show/hide/set-text actions. A path shape and a text element are still separate editable objects. Measured text fragments in a few static regions retain their relative placement rather than turning flex siblings into one text box. The JSON is declarative; JavaScript is not translated or executed to discover actions. The runner only executes the authored JS for the local original HTML playback. Unsupported masks, gradients, dash schemes, effects, transformed or clipped paths, or unknown action targets are **rejected**, not silently substituted. The underlying existing CSS/DOM projection is still limited; these checks do not certify arbitrary CSS painting order or text fidelity.

The fresh files are native binaries validated by reading .rp, not by reopening and saving in the actual Axure GUI. To edit the complete experimental artwork in Studio, open the projected JSON; the bare .rp compatibility importer is a distinct lossy path and does not promise to reconstruct these custom paths. Typography is still a material difference: the local title requests Noto Serif CJK SC in HTML; the current native flow writes PingFang SC. Responsive layout, external asset pipelines, arbitrary HTML, CSS effects and JavaScript remain separate work. Geometry and task behavior evidence are not aesthetic scores.

If productizing, fix import serialization and carry font files/fallbacks and measured text through one explicit editable scene contract. Do not add another theme/template library. Provide projection warnings by node and compare the actual same-state frames before offering a whole artifact as equivalent. Then run ordinary prompts with fresh agents at a matched budget, compare first and final outputs blindly against direct RP/1 and HTML on unseen briefs, and keep the route only if it improves task comprehension and perceived quality **without** converging on a house style.
