"""Exercise the public Draft 2020-12 source schema against the real compiler."""
import copy
import json
import os
import subprocess
from pathlib import Path
import re
import sys
import unittest
from unittest.mock import patch

from jsonschema import Draft202012Validator

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
from rp_language import LanguageError, ReferenceRuntime, compile_language
from rp_schema import authoring_token_catalog, language_schema
from rp_language_cli import read_source
from rp_dsl import dsl_to_spec
from rplang.composition import _lines


class SourceContractTests(unittest.TestCase):
    def test_generated_schema_is_current(self):
        self.assertEqual(language_schema(), json.loads((ROOT / "references/rp-language.schema.json").read_text()))

    def test_schema_serialization_does_not_depend_on_hashseed(self):
        command = [sys.executable, "-B", "-c",
                   "import sys; sys.path.insert(0, 'scripts'); from rp_schema import dump_language_schema; sys.stdout.write(dump_language_schema())"]
        results = [subprocess.check_output(command, cwd=ROOT,
                   env={**os.environ, "PYTHONHASHSEED": seed, "PYTHONIOENCODING": "utf-8"},
                   text=True) for seed in ("0", "1", "99")]
        self.assertEqual(results[0], results[1])
        self.assertEqual(results[0], results[2])
        self.assertEqual(json.loads(results[0]), language_schema())

    def test_generated_authoring_token_catalog_is_current(self):
        self.assertEqual(authoring_token_catalog(), json.loads((ROOT / "references/rp-authoring-tokens.json").read_text()))

    def test_composition_wrap_keeps_hard_breaks_and_does_not_shape_every_prefix(self):
        with patch("rplang.composition._estimate_visual_px", side_effect=lambda text, *_: 10 * len(text)) as estimate:
            self.assertEqual(_lines("节目清单\nEP12 已授权", 200, 14, 500), 2)
            self.assertEqual(estimate.call_count, 2)
            self.assertEqual(_lines("ABCDEFGH", 60, 14, 500), 2)
            self.assertEqual(_lines("等授权还未确认", 60, 14, 500), 2)

    def test_complete_documented_sources_compile(self):
        checked = 0
        for relative in ("SKILL.md", "references/rp-language.md"):
            path = ROOT / relative
            if not path.exists():
                continue
            doc = path.read_text(encoding="utf-8")
            for match in re.finditer(r"^```[^\n]*\n(.*?)^```\s*$", doc, re.M | re.S):
                body = match[1].strip()
                if body.startswith("rp/1 "):
                    with self.subTest(document=relative, source=body.splitlines()[0]):
                        compile_language(dsl_to_spec(body))
                    checked += 1
                elif body.startswith("{"):
                    try:
                        entry = json.loads(body)
                    except json.JSONDecodeError:
                        continue  # Field- and action-level excerpts are not projects.
                    if entry.get("language") == "rp/1" and isinstance(entry.get("pages"), list):
                        with self.subTest(document=relative):
                            compile_language(entry)
                        checked += 1
        for example in sorted((ROOT / "examples/rp-language").glob("*.rp1")):
            with self.subTest(example=example.name):
                compile_language(read_source(example))
            checked += 1
        self.assertGreater(checked, 0)

    def test_semantic_composition_fixtures_match_source_schema(self):
        validator = Draft202012Validator(language_schema())
        for source in (ROOT / "examples/composition").glob("*.json"):
            with self.subTest(source=source):
                spec = read_source(source)
                validator.validate(spec)
                compile_language(spec)

    def test_native_gesture_fixture_matches_source_schema(self):
        spec = read_source(ROOT / "examples/rp-language/native-gestures.rp1")
        validator = Draft202012Validator(language_schema())
        validator.validate(spec)
        compile_language(spec)
        validator = validator.evolve(schema={"$ref": "#/$defs/action", "$defs": language_schema()["$defs"]})
        action = {"type": "set-panel-state", "target": "carousel", "mode": "next"}
        self.assertTrue(validator.is_valid({**action, "repeatInterval": 450}))
        self.assertFalse(validator.is_valid({**action, "state": "first"}))
        self.assertFalse(validator.is_valid({**action, "repeatSkipFirst": True}))
        self.assertFalse(validator.is_valid({**action, "mode": "current", "loop": True}))

    def test_named_adaptive_view_action_resolves_id_and_base(self):
        spec = read_source(ROOT / "examples/rp-language/native-adaptive-switch.rp1")
        schema = language_schema()
        Draft202012Validator(schema).validate(spec)
        ir = compile_language(spec)[1]
        actions = [a for p in ir["pages"] for i in p["interactions"]
                   for e in i["events"] for c in e["cases"] for a in c["actions"]
                   if a["type"] == "set-adaptive-view"]
        self.assertEqual([a["view"] for a in actions], ["Compact 600", "base"])
        validator = Draft202012Validator({"$ref": "#/$defs/action", "$defs": schema["$defs"]})
        self.assertFalse(validator.is_valid({"type": "set-adaptive-view", "auto": True}))
        missing = copy.deepcopy(spec)
        missing["adaptiveViews"][0]["id"] = "unrelated"
        with self.assertRaisesRegex(LanguageError, "Unknown or ambiguous adaptive view"):
            compile_language(missing)

    def test_repeater_item_load_runs_in_the_owning_row(self):
        spec = read_source(ROOT / "examples/rp-language/native-repeater-itemload.rp1")
        Draft202012Validator(language_schema()).validate(spec)
        runtime = ReferenceRuntime(compile_language(spec))
        state = runtime.snapshot()
        self.assertEqual(state["variables"]["count"], 2)
        self.assertEqual(state["variables"]["last"], "乙")
        self.assertEqual(state["rowWidgets"]["rep"]["0"]["row_title"]["text"], "甲!")
        self.assertEqual(state["rowWidgets"]["rep"]["1"]["row_title"]["text"], "乙!")
        invalid = dsl_to_spec("rp/1 target=9\npage #page\n  button #bad [64x40] \"Bad\"\n    +onItemLoad [{\"type\":\"wait\",\"ms\":1}]")
        with self.assertRaisesRegex(LanguageError, "OnItemLoad requires a Repeater"):
            compile_language(invalid)

    def test_schema_and_compiler_acceptance(self):
        cases = [
            ("label", {"text": "Hello", "fontSize": 20}, True),
            ("label", {"text": "Hello", "rows": []}, False),
            ("label", {"text": "Hello", "columns": 2}, False),
            ("label", {"text": "Hello", "activeState": "a"}, False),
            ("box", {"text": "Sugar", "font": "22/600", "fontFamily": "Georgia"}, True),
            ("box", {"fontFamily": "Georgia"}, False),
            ("box", {"css": {"filter": "blur(2px)"}}, False),
            ("card", {"title": "Title", "titleFontSize": 22}, True),
            ("card", {"titleFontSize": 22}, False),
            ("card", {"fontSize": 22}, False),
        ]
        for flag in ["visible", "hidden"]:
            for value in [True, False, "false"]:
                cases.append(("label", {"text": "Visibility", flag: value}, isinstance(value, bool)))
        for alias, value in {"bg": "#112233", "background": "#112233", "textColor": "#112233", "fg": "#112233", "borderColor": "#112233", "borderWidth": 2, "rounded": 4, "borderRadius": 4}.items():
            cases.append(("label", {"text": "Alias", alias: value}, True))
        for marker, value in {"layout": "column", "padding": 12, "gap": 8, "justify": "start", "columns": 2}.items():
            cases.append(("box", {"text": "Container", marker: value, "fontSize": 20}, True))
            cases.append(("box", {"text": "Container", marker: value, "fontFamily": "Georgia"}, False))
        validator = Draft202012Validator(language_schema())
        for kind, props, expected in cases:
            with self.subTest(kind=kind, props=props):
                spec = {"language": "rp/1", "target": 9, "name": "Contract", "pages": [{"id": "home", "root": {"type": "box", "id": "root", "w": 500, "h": 500, "children": [{"type": kind, "id": "probe", "w": 250, "h": 80, **props}]}}]}
                self.assertEqual(validator.is_valid(spec), expected, list(validator.iter_errors(spec)))
                try:
                    compile_language(copy.deepcopy(spec))
                    accepted = True
                except Exception:
                    accepted = False
                self.assertEqual(accepted, expected)


if __name__ == "__main__":
    unittest.main()
