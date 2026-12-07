#!/usr/bin/env python3
"""Ordinary RP/1 composition: native, causal visual mapping without business rewrites."""
import copy
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

from rp_language import LanguageError, ReferenceRuntime, compile_language
from rplang.studio_source import prepare_source


def fixture(mode=None):
    visual = {
        "scene": {"height": 144, "nodes": [
            {"type": "box", "id": "ruler", "name": "Native rail", "x": 12, "y": 52,
             "w": 240, "h": 6, "fill": "#BACDDC"},
            {"type": "label", "id": "legend", "name": "Scale caption", "text": "Distance in metres",
             "x": 12, "y": 2, "w": 220, "h": 24, "fontSize": 14, "color": "#384A57"},
            {"type": "box", "id": "subject", "name": "Subject position", "x": 12, "y": 36,
             "w": 16, "h": 32, "fill": "#0C4F73", "radius": 5},
            {"type": "box", "id": "band", "name": "Distance band", "x": 12, "y": 112,
             "w": 24, "h": 18, "fill": "#0C4F73"},
        ]},
        "from": "distance", "domain": [10, 70], "steps": 6,
        "bindings": [
            {"target": "subject", "channel": "x", "range": [12, 192]},
            {"target": "subject", "channel": "width", "range": [16, 46]},
            {"target": "band", "channel": "y", "range": [112, 52]},
            {"target": "band", "channel": "height", "range": [18, 48]},
        ],
    }
    if mode is not None:
        visual["mode"] = mode
    return {
        "language": "rp/1", "target": 9, "name": "Observatory",
        "pages": [
            {"id": "observe", "name": "Observatory", "canvas": {"w": 402, "h": 874}, "composition": {
                "title": "Plot observation", "blocks": [
                    {"role": "fact", "id": "conditions", "label": "Location", "text": "North window"},
                    {"role": "input", "id": "distance", "label": "Measured distance", "value": "28"},
                    {"role": "input", "id": "note", "label": "Log note", "value": ""},
                    {"role": "feedback", "id": "saved", "name": "Log status", "text": "Not recorded"},
                    {"role": "action", "id": "record", "label": "Record", "cases": [
                        {"label": "Record session", "else": True, "feedback": {"id": "saved", "text": "Observation recorded"}}
                    ]},
                    {"role": "action", "id": "details", "label": "Review details", "goto": "details"},
                ],
                "visual": visual,
            }},
            {"id": "details", "name": "Details", "canvas": {"w": 402, "h": 874}, "composition": {
                "title": "Details", "blocks": [{"role": "action", "id": "back", "label": "Back", "goto": "observe"}],
            }},
        ],
    }


def node(root, name):
    if root.get("name") == name:
        return root
    for child in root.get("children", []):
        found = node(child, name)
        if found is not None:
            return found
    return None


def geometry(root, target, state):
    panel = node(root, "panel-" + target)
    mark = next(s for s in panel["states"] if s["name"] == state)["root"]["children"][0]
    return panel["x"] + mark["x"], panel["y"] + mark["y"], mark["w"], mark["h"]


class VisualRelations(unittest.TestCase):
    def test_causal_ab_same_scene_only_live_geometry_follows_inputs(self):
        specs = [fixture(), fixture("frozen")]
        authored = copy.deepcopy(specs)
        variants = [compile_language(source) for source in specs]
        self.assertEqual(specs, authored)
        (live, _), (frozen, _) = variants
        lpage, fpage = live["pages"][0], frozen["pages"][0]
        self.assertEqual(lpage["root"], fpage["root"], "Identical first paint and editable structure")
        self.assertEqual(fpage["interactions"], [
            ix for ix in lpage["interactions"] if ix["sourceId"] != "observe/distance"
        ], "Frozen must differ only by the presentation subscription")
        subscription = next(ix for ix in lpage["interactions"] if ix["sourceId"] == "observe/distance")
        change = subscription["events"][0]
        self.assertEqual(change["event"], "OnTextChange")
        self.assertEqual(len(change["cases"]), 7)
        self.assertTrue(all([a["type"] for a in case["actions"]] == ["set-panel-state", "set-panel-state"]
                            for case in change["cases"]))
        self.assertEqual(live["pages"][1], frozen["pages"][1])
        self.assertEqual(geometry(lpage["root"], "subject", "v1"), (42, 36, 21, 32))
        self.assertEqual(geometry(lpage["root"], "subject", "v4"), (132, 36, 36, 32))
        self.assertEqual(geometry(lpage["root"], "band", "v1"), (12, 102, 24, 23))
        self.assertEqual(geometry(lpage["root"], "band", "v4"), (12, 72, 24, 38))

        for (spec_variant, ir), mode in zip(variants, ("live", "frozen")):
            with self.subTest(mode=mode):
                rt = ReferenceRuntime((spec_variant, ir))
                initial = rt.snapshot()
                self.assertEqual(initial["panels"], {"panel-subject": "v1", "panel-band": "v1"})
                rt.set_input("observe/note", "A separate value")
                self.assertEqual(rt.snapshot()["panels"], initial["panels"])
                for typed, level in [("57", 4), ("70", 6), ("10", 0), ("30", 2), ("71", 1), (" 57 ", 1), ("unknown", 1), ("28", 1)]:
                    rt.set_input("observe/distance", typed)
                    expected = f"v{level}" if mode == "live" else "v1"
                    self.assertEqual(rt.snapshot()["panels"], {"panel-subject": expected, "panel-band": expected})
                    self.assertEqual(rt.snapshot()["widgets"]["inp-distance"]["text"], typed)
                    self.assertEqual(rt.snapshot()["widgets"]["inp-note"]["text"], "A separate value")
                rt.trigger("observe/record")
                self.assertEqual(rt.snapshot()["widgets"]["txt-saved"]["text"], "Observation recorded")
                rt.trigger("observe/details")
                self.assertEqual(rt.current_page, "details")
                rt.trigger("details/back")
                self.assertEqual(rt.current_page, "observe")

    def test_explicit_positive_negative_and_fractional_values_have_exact_levels(self):
        source = fixture()
        comp = source["pages"][0]["composition"]
        comp["visual"].update({"domain": [-0.6, 0.6], "steps": 4,
                               "values": ["-0.6", "-0.3", "0", "0.3", "+0.30", "0.6"]})
        comp["blocks"][1]["value"] = "-0.3"
        rt = ReferenceRuntime(compile_language(source))
        self.assertEqual(rt.snapshot()["panels"]["panel-subject"], "v1")
        for entered, expected in [("0.3", "v3"), ("+0.30", "v3"), ("0.30", "v1"),
                                  ("0.6", "v4"), ("-0.6", "v0"), ("0", "v2")]:
            rt.set_input("observe/distance", entered)
            self.assertEqual(rt.snapshot()["panels"]["panel-subject"], expected)
            self.assertEqual(rt.snapshot()["widgets"]["inp-distance"]["text"], entered)

    def test_plain_branch_does_not_add_subscription_or_scene(self):
        spec = fixture()
        del spec["pages"][0]["composition"]["visual"]
        result, _ = compile_language(spec)
        page = result["pages"][0]
        self.assertIsNone(node(page["root"], "grp-CompositionVisualScene"))
        self.assertIsNone(node(page["root"], "panel-subject"))
        self.assertNotIn("observe/distance", [i["sourceId"] for i in page["interactions"]])
        self.assertEqual([i["sourceId"] for i in page["interactions"]], ["observe/record", "observe/details"])

    def test_shared_studio_source_preserves_native_input_and_cases(self):
        source = prepare_source(fixture())
        page = source["pages"][0]
        self.assertNotIn("composition", page)
        scene = node(page["root"], "关联画面")
        self.assertEqual([n["id"] for n in scene["children"]], ["ruler", "legend", "subject", "band"])
        self.assertEqual(scene["children"][1]["text"], "Distance in metres")
        field = node(page["root"], "Measured distance")
        self.assertEqual(field["value"], "28")
        self.assertEqual(list(field["on"]), ["change"])
        self.assertEqual(field["on"]["change"]["cases"][-1]["actions"][0]["state"], "v1")

    def test_rejects_dangling_source_wrong_target_collisions_and_overflow(self):
        checks = [
            ("not an input", lambda v: v.update({"from": "conditions"}), "/from"),
            ("invisible mark", lambda v: v["scene"]["nodes"][2].update({"fill": "transparent"}), "/bindings/0/target"),
            ("missing target", lambda v: v["bindings"][0].update({"target": "absent"}), "/bindings/0/target"),
            ("locked target", lambda v: v["bindings"][0].update({"target": "record"}), "/bindings/0/target"),
            ("other native type", lambda v: v["bindings"][0].update({"target": "legend"}), "/bindings/0/target"),
            ("geometry overflow", lambda v: v["bindings"][0].update({"range": [12, 333]}), "/scene/nodes/2"),
            ("business collision", lambda v: v["scene"]["nodes"][0].update({"id": "distance_label"}), "/scene/nodes/0/id"),
            ("known control collision", lambda v: v["scene"]["nodes"][0].update({"id": "record"}), "/scene/nodes/0/id"),
            ("not a numeric domain", lambda v: v.update({"domain": [True, 50]}), "/domain"),
            ("integer domain too wide", lambda v: v.update({"domain": [10, 999]}), "/domain"),
            ("domain requires listed values", lambda v: v.update({"domain": [10.3, 70]}), "/domain"),
            ("duplicate value", lambda v: v.update({"values": ["10", "10"]}), "/values/1"),
            ("outside domain", lambda v: v.update({"values": ["10", "71"]}), "/values/1"),
            ("noncanonical whitespace", lambda v: v.update({"values": ["10", " 70"]}), "/values/1"),
            ("no distinct reachable levels", lambda v: v.update({"values": ["10", "10.1"]}), "/values"),
            ("duplicate channel", lambda v: v["bindings"][1].update({"channel": "x"}), "/bindings/1/channel"),
            ("fake relation", lambda v: v["bindings"][0].update({"range": [20, 20]}), "/bindings/0/range"),
            ("invalid bool pixel", lambda v: v["scene"]["nodes"][0].update({"x": False}), "/scene/nodes/0/x"),
            ("unsafe state count", lambda v: v.update({"steps": 21}), "/steps"),
        ]
        for reason, corrupt, pointer in checks:
            with self.subTest(reason=reason), self.assertRaises(LanguageError) as error:
                source = fixture()
                corrupt(source["pages"][0]["composition"]["visual"])
                compile_language(source)
            self.assertEqual(error.exception.diagnostic["code"], "E_VISUAL_RELATION")
            self.assertEqual(error.exception.diagnostic["pointer"], "/pages/0/composition/visual" + pointer)

    def test_artwork_cannot_inject_actions_or_external_control_layout(self):
        for illegal in ("on", "onClick", "children", "rotation"):
            with self.subTest(illegal=illegal), self.assertRaises(LanguageError) as error:
                spec = fixture()
                spec["pages"][0]["composition"]["visual"]["scene"]["nodes"][2][illegal] = {}
                compile_language(spec)
            self.assertEqual(error.exception.diagnostic["code"], "E_PROPERTY")
            self.assertEqual(error.exception.diagnostic["pointer"],
                             "/pages/0/composition/visual/scene/nodes/2/" + illegal)


if __name__ == "__main__":
    unittest.main()
