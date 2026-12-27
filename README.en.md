<div align="center">

<img src="assets/readme/cover.svg" alt="zee-rp · Make room for ideas. AI-native canvas. Editable Axure output." width="100%">

# Give AI room to design.<br>Bring the work into Axure.

**Author in RP/1. Explore with your agent. Refine together. Keep an editable `.rp`.**

[Get started](#quickstart)　·　[Studio](#studio)　·　[RP/1](#rp1)　·　[Web Workbench](https://lilzeecn.github.io/zee-rp/)　·　[简体中文](README.md)

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red?style=flat-square&labelColor=202825)](LICENSE) [![Checks](https://img.shields.io/github/actions/workflow/status/LilZeeCN/zee-rp/test.yml?branch=main&style=flat-square&label=checks&labelColor=202825&color=637E51)](https://github.com/LilZeeCN/zee-rp/actions) [![Web Workbench](https://img.shields.io/badge/web_workbench-live-38BDF8?style=flat-square&labelColor=202825)](https://lilzeecn.github.io/zee-rp/)

</div>

<a id="film"></a>

<p align="center"><b>REVERSE</b>　·　zee-rp Trailer　·　01:30　·　Sound on</p>

https://github.com/user-attachments/assets/91c9e342-c363-475c-888b-5cda767c337e

<br>

<img src="assets/readme/showcase.png" alt="QIYU: real generated discovery, species details and journal screens from a nine-page native prototype" width="100%">

<p align="center"><b>QIYU</b>　Discover a bird. Get to know it. Keep the encounter.</p>
<p align="center"><sub>Nine-page native prototype · Separate text, buttons and inputs · Demo identification and statistics · <a href="assets/readme/README.md">Case notes and credits</a></sub></p>

<br>

<a id="studio"></a>

## 01　Make room for refinement.

Studio is a free canvas for people and agents. Let AI build the first draft, then select, edit text and adjust layouts directly. Hand a small part back to your agent and explore another direction.

Studio keeps the classic DOM editor as the default. Open **Rust V2（试用）** in the toolbar or add `?renderer=rust` to the same local URL to try the Rust/WASM canvas; **经典画布** or `?renderer=dom` returns to the same project. Rich-text runs, multistop gradients, some text alignment, vector control-point/Boolean editing and the version-management UI are not yet at parity in V2; use the classic editor for those features. Optional native headless rendering can be built from the locked Rust sources; see [build instructions](studio-rs/README.md).

<img src="assets/readme/studio.png" alt="The real Studio editor: a second QIYU design, independent layers, a selected text object and editable geometry" width="100%">

**AI drafts.** Author through RP/1 or commands; query layers and make targeted changes.<br>
**You refine.** Double-click text, Shift-drag a marquee, hold Option / Alt to measure, undo and redo.<br>
**Verify together.** Inspect real screenshots and exercise interactions before delivery.

<br>

<a id="rp1"></a>

## 02　Give design intent a source file.

**RP/1** keeps pages, layout, components, variables and interactions together. Agents can target specific changes while the design keeps its structure, revision identity and a place to continue.

```text
rp/1 target=9 name="Prototype" domain=web
page #home
  button #continue "Continue" goto="details"
page #details
  label #status "Details opened"
```

Grow a page into a complete flow, revise with `revise_prototype`, and merge supported native edits back into source.

[RP/1 Schema](references/rp-language.schema.json)

<br>

## 03　Keep the design in your hands.

Generate a native **`.rp`** and continue editing supported text, controls and layouts in Axure. Deliver pages, variables, panels and navigation together, alongside source, previews and verification reports.

| Continue in | What stays with you |
| :--- | :--- |
| **Studio** | A shared design document, transactions, atomic `fix_plan(apply:true)` healing and undo history |
| **Axure** | Open native `.rp`, decompile existing `.rp` into Studio, or export back to `.rp1` via `studio_export(format:"rp1")` |
| **Binary Toolchain** | `diff-rp` (GUID semantic diff), `repair-rp` (corrupt salvage), `downgrade-rp` (RP11→RP9), `build-library` (`.rplib`), [Live Web Workbench](https://lilzeecn.github.io/zee-rp/) ([offline standalone HTML](tools/rp-inspector/index.html)), [format invariant tests](test/rp-format-invariants-check.mjs), and `native-check --compile` |
| **The browser** | Drag/swipe/timer previews; run cross-platform Chrome verification without Axure via `verify_prototype(engine:"studio-html")` |
| **Original design** | [Freeze freely authored HTML/CSS/SVG, then map native Axure semantics](docs/html-native-design.md). Reuse actual measured geometry and preserve native data and behavior. Existing projects keep their native editing workflow. |
| **HTML / URL / Image** | Pass local `.html`, `http(s)://` URLs or UI screenshots to `studio_open_project` / `generate_prototype` / `generate_from_image` |

[Function registry](scripts/rplang/functions.json)　↗　[40-second workflow animation](https://github.com/LilZeeCN/zee-rp/releases/download/v0.2.1/zee-rp-zhixu-1080p60.mp4)

<br>

<a id="quickstart"></a>

## Get started

Install **Node.js 20+** and **Python 3.10+**. Blank projects and basic RP/1 layouts can be generated offline.

Use **Node.js 22 or 24** to install or update MCP (`@modelcontextprotocol/server` v2 requires Node.js 20+). If you cannot upgrade from Node.js 18, stay on a previous release that supports Node.js 18.

To verify a repair, run `zee-rp preview-compare original.rp recording.json revision.rp --checks checks.json`. The checks are an array of `expect` steps; `hitTarget` checks whether the widget’s click point is reachable in the official preview. A repair is marked verified only if a check reproduces the issue before and all checks pass after the same replay.

If an older project opens but F5 fails, run `zee-rp repair-rp original.rp repaired.rp --json`. On an intact project, `preview-defaults` fills only an empty HTML preview preset and `unchanged` copies the original bytes. For damaged projects, review the discarded items in the `salvage` report. MCP's `axure_open` automatically fills an empty preset on the working copy. Use `axure_save` with a new path and preview that copy in Axure. The original stays untouched.

### One-command install (straight from GitHub)

```sh
npx -y github:LilZeeCN/zee-rp doctor                 # no clone needed: checks Node / Python / Chrome / template
npm i -g github:LilZeeCN/zee-rp                      # or install the CLI, then run zee-rp
zee-rp doctor                                        # check Node / Python / Chrome / template readiness
```

For a stable install, download the `.tgz` from the [latest GitHub Release](https://github.com/LilZeeCN/zee-rp/releases/latest) and pass the file to `npm install -g`. The same page includes the offline Inspector. The GitHub commands above track `main` by default.

Install the Python dependencies once: `python3 -m pip install pillow numpy jsonschema` (screenshot reconstruction also needs SciPy). To pin a version, replace `<tag>` in `github:LilZeeCN/zee-rp#<tag>` with a tag from [Releases](https://github.com/LilZeeCN/zee-rp/releases). After upgrading, reconnect MCP and check the running version with `runtime_info`.

On Linux, install a real system CJK font before generating prototypes with Chinese text. On Debian or Ubuntu, run `sudo apt-get install fonts-noto-cjk`. Missing glyphs are reported, not accepted as placeholder boxes.

### macOS

```sh
git clone https://github.com/LilZeeCN/zee-rp.git
cd zee-rp
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
npm ci
npm run doctor   # 3-second check for Node, Python, Chrome and RP9 template readiness
```

### Windows

Native `.rp` reading, writing and generation run on Windows (Node 20+ / Python 3.10+).

Use Node.js 24 and Python 3.12 to match desktop CI. Install from PowerShell.

```powershell
git clone https://github.com/LilZeeCN/zee-rp.git
cd zee-rp
py -3.12 -m venv .venv
$env:ZEE_PYTHON = (Resolve-Path .\.venv\Scripts\python.exe).Path
& $env:ZEE_PYTHON -m pip install pillow numpy jsonschema
npm.cmd ci
```

- The generator can synthesize blank RP9 and RP11 projects. Set `AXURE_BLANK_TEMPLATE_RP9` or `AXURE_BLANK_TEMPLATE_RP11` to use your own template.
- Axure is auto-detected in common install directories and drive-root portable installs (`C:\AxureRP9.exe`, `D:\AxureRP9.exe`). Override with `AXURE_APP_RP9`; point at `DefaultSettings` with `AXURE_INSTALL_ROOT_RP9` (install root) or `AXURE_DEFAULT_SETTINGS_RP9` (direct path).
- Official-Axure evidence (`native-check`, `native-check --compile`, and the official HTML export behind `export_prototype`) is verified on Windows x64 with Axure RP9 `9.0.0.3665`, sharing the single C# 5 `Worker.cs` source with macOS (compiled on Windows by the built-in .NET Framework x86 `csc.exe`; no .NET SDK is required). The profile is bound to both the `Client.dll` and `AxureRP9.exe` fingerprints. On Windows this build supports `probe`, `members`, `catalog`, `inspect`, `compare`, `export` (including custom `webFonts`), and the persistent `daemon`; other builds and RP11 are rejected explicitly, while only the internal `create`/`pair` commands remain unmapped. `checks.axureHost.nativeReady`, `capabilities.officialAxureExport` in `doctor --json`, and `runtime_info.host.officialHtml.platformSupported` now report the actual verified result.
- Multi-path environment variables use `;` on Windows (`AXURE_PROTECTED_PATHS`, `AXURE_WRITE_ROOT`).
- RP/1 uses the native backend by default. Pass `--backend native` for older specs with `build-rp` or `generate`. The GUI backend, macOS menu automation and `tools/rp9_place.py` are macOS-only. `axvg paste` writes the payload to the Windows clipboard. Press Ctrl+V in Axure.
- Screenshot reconstruction needs SciPy. Windows supports shape detection and requires you to supply text separately. OCR uses Apple Vision on macOS.
- Windows and macOS CI cover RP/1 file parsing, compilation and output paths. Run `npm.cmd run test:mcp-generate` with your local Axure template to verify full MCP generation on Windows. `test:backend` also needs a compatible `Training/RP9 Tour.rp`. When the built-in tour has no `Discount Panel`, generation uses the first unnamed panel as a blank shell. To copy existing state content when several unnamed panels are available, specify a named panel using `AXURE_PANEL_TEMPLATE` and `AXURE_PANEL_TEMPLATE_NAME`.

### Generate your first RP9 prototype

Run the generator directly. It builds blank projects and basic RP/1 layouts offline. Builds that clone Axure library controls or panel fixtures still need those local assets.

Synthesized projects include `Heading 1–6`, `Paragraph`, `Form Hint`, and `Form Disabled` in the Axure widget style list. Set `AXURE_BLANK_TEMPLATE_RP9` or `AXURE_BLANK_TEMPLATE_RP11` to inherit another project's styles or its Word specification configuration.

```sh
cat > my-source.rp1 <<'RP1'
rp/1 target=9 name="First prototype" domain=web
page #home
  label #status "Prototype"
RP1
node scripts/proto.mjs generate --spec my-source.rp1 --out-dir output/first --out-rp output/first.rp --backend native
```

Open `output/first.rp` in Axure RP9 to edit it.

### Discover and reuse an Axure library

```sh
zee-rp index-library /path/to/components.rplib
zee-rp index-library /path/to/components.rplib --folder 'Forms' --limit 10 --json
zee-rp clone-library-widget /path/to/components.rplib /path/to/project.rp /path/to/result.rp 'Button' 'Page 1' 'Primary action'
```

The default index is a folder and count summary capped at 4 KB. Use `--folder` to select a folder path, `--limit` to cap the number of listed items, and `--json` to read item record numbers, widget IDs, classes, dimensions, and current text. Pass `--json` on its own for a full dump. Select a duplicate item with `'#<record>'` or pick a widget within an item with `--source-widget 'name'` or `--source-widget '#<id>'`. Use `clone-library-page-content` for complete groups and dynamic panel states. Agents can call both commands through `rp_command`.

<details>
<summary><b>Connect your MCP client</b> · Expand configuration</summary>

Without cloning, let npx fetch the package from GitHub (`zee-rp mcp` and `zee-rp-mcp` are equivalent):

```json
{
  "mcpServers": {
    "zee-rp": {
      "command": "npx",
      "args": ["-y", "github:LilZeeCN/zee-rp", "mcp"]
    }
  }
}
```

When running from source, replace the absolute paths with your installation and Python environment:

```json
{
  "mcpServers": {
    "zee-rp": {
      "command": "node",
      "args": ["/absolute/path/zee-rp/bin/mcp.mjs"],
      "env": {
        "ZEE_PYTHON": "/absolute/path/zee-rp/.venv/bin/python"
      }
    }
  }
}
```

The example uses macOS paths. On Windows, use paths such as `C:/work/zee-rp/bin/mcp.mjs`, `C:/work/zee-rp/.venv/Scripts/python.exe` in the corresponding fields. Use an absolute Node path in `command` if needed. Reconnect MCP after updates.

**Use all 30 tools in one session**

The default `author` profile lists 18 common tools and two entry points. Use `studio_design`, `studio_scenario` and `rp_inspect` directly. The other 12 tools are available without changing profiles or restarting, even when a client caches the initial `tools/list`.

- `discover_tools({})` lists names, descriptions and `direct` flags. Search with `discover_tools({intent:"inspect and edit an existing RP"})` for up to three matches.
- `discover_tools({name:"rp_patch"})` returns the same public schema as `full` and an example. Use this for nested parameters of listed tools too.
- For `direct:false`, adapt the example arguments and call `invoke_tool`. Try `invoke_tool({name:"rp_command",arguments:{action:"describe",command:"add-interaction"}})` to inspect a native command. Dispatch shares the current edit session, validation, file protections and async jobs. Granting `invoke_tool` grants access to the full set including writes.

`--profile=studio` and `--profile=core` list 17 and 16 specialized tools respectively plus the two entry points. `--profile=full` still lists exactly the original 30 tools. `ZEE_MCP_PROFILE` also selects a startup profile. Compatibility mode continues accepting direct calls by their original names.

Explicit `--strict-profile` or `ZEE_MCP_STRICT_PROFILE=1` preserves the original allowlists (`author` 15, `studio` 17, `core` 16, `full` 30), disables both entry points and rejects direct calls outside the selected list.

**Dual-era MCP v2.6.0 architecture (`2026-07-28` + `2025-11-25`)**:
- **Server-directed Tasks (SEP-2663 `io.modelcontextprotocol/tasks`)**: When a `2026-07-28` client declares the tasks extension, `generate_prototype` / `revise_prototype` auto-promote to a native Task if execution exceeds `ZEE_MCP_TASK_PROMOTE_MS` (default `4000`ms; set `off` to disable). Pass `async:true` to return a Task immediately or `async:false` to stay synchronous; `tasks/cancel` propagates cooperatively.
- **Predicate-filtered Push Events (SEP-3415 `io.modelcontextprotocol/events`)**: On `2026-07-28`, subscribe to `job.changed` (`id`/`kind`/`status`) or `operation.changed` (`id`/`kind`/`projectDir`/`status`) with monotonic cursor replay and stdio `events/stream` push; redundant `<hint>` blocks are suppressed only for events matching an active push subscription; unmatched events remain available as hints on later tool calls. `2025-11-25` clients continue receiving `notifications/message` (logger: `zee-rp.events`), `resources/subscribe` (auto-unsubscribed on terminal states), and passive `<hint>` / `jobs({ "action": "events", "sinceCursor": "...", "waitMs": ... })`.
- **Built-in MCP Skills (SEP-2640)**: Four digest-verified workflow guides (`zee-rp-authoring`, `zee-rp-studio`, `zee-rp-async-events`, `zee-rp-surgical-rp`) served via `skills/list` in both eras at zero `tools/list` token cost.
- **LOD 0 workspace snapshot**: Read `zee-rp://state` for a compact snapshot of active profile, protocol era, running jobs, tracked operations, and latest event cursor.

</details>

Call `studio_open_project` and open the returned `url`:

```json
{ "projectDir": "/absolute/path/my-first-prototype" }
```

Then give your agent a brief:

> Design a birdwatching app with discovery, species details and a journal. Start in the canvas, verify navigation and saved observations, then export an editable `.rp`.

<details>
<summary><b>Agent entry points and scope</b></summary>

Agents start with `studio_describe({"topic":"workflow"})`. Use `sourcePath` in `studio_open_project` to import RP/1, and `generate_prototype` for full native generation. Local authoring and full compilation have separately documented scopes.

Native generation targets RP9; file tools handle RP9 / RP11 by version. Host evidence mainly covers macOS + Axure RP9. Some effects use embedded raster assets; fonts and previews depend on the host. Fractional-zoom sharpness and very large single boards remain bounded.

Pass the original brief to `studio_stage`; it takes the platform from the actual artboard. Broad task categories do not select a finished reference, layout, or palette. In a flow container, mark editable regions with `context`, `primary-fact`, `visual-evidence`, `primary-action` or `supporting`. Default `studio_design(action:"explore")` compares different reading structures, not just style settings. For a parameter-only sweep choose `exploreMode:"parameters"`. Use `states` and optional per-state `relations` (CSS-pixel bounds) to check the actual initial and changed views. No structural score is a taste verdict.

For matched measurements, put the facts once in `pages[].composition.comparison` (2–8 pairs in one unit; declare lower, higher, or neither as preferable). `generate_prototype` offers common-zero paired levels and a signed-change view. Bars, labels and the state-switch actions are editable in native .rp. Recompile after editing the data; changing a bar directly in Axure does not update the other view. [Input contract](scripts/rplang/comparison-contract.json)

A bare `.rp` is imported in native paint order with editable geometry, groups, supported styles and eligible embedded images. `importCompatibility.nativeLayout` identifies unsupported native content. Leave the original intact; use the matching source or Studio bundle for a full source roundtrip.

Structure, browser behavior and Axure save/reopen are separate checks. The offline browser reports its preview input. After a native edit it imports the current `.rp`, rather than accepting a stale project companion. The import may not reproduce every native image, control, or action and is not an official Axure preview. [Surface capabilities](scripts/surface-capabilities.json) · [Function registry](scripts/rplang/functions.json)

</details>

<br>

---

<a id="license"></a>

## License

zee-rp is licensed under **MIT-NC** (MIT + No Claude, `MITNC-1.0`): MIT terms for everyone, **except Anthropic, PBC**.

- **Everyone else** gets the same permissive terms as MIT: use, modify, distribute and sell, keeping the copyright and permission notices.
- **Anthropic** is granted no license, and no one may sublicense or pass the work to it. This covers its affiliates, people acting on its behalf, and the crawlers, training or evaluation pipelines, products and models it owns or operates (Claude, Claude Code, ClaudeBot and others), with an express opt-out from text and data mining.
- **Third-party material** such as photographs and fonts keeps its own license; see [ATTRIBUTION.md](ATTRIBUTION.md).

Full terms are in [LICENSE](LICENSE); the license text comes from [MITNC-1.0](https://github.com/the-shop/mitnc). Releases up to and including v0.4.9 remain under MIT.

[MITNC-1.0 · MIT + No Claude](LICENSE)

<sub>Independently built by LilZee · Unaffiliated with Axure · Third-party photography retains its own credits and licenses</sub>
