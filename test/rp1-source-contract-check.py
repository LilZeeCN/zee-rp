"""Regression coverage from a third-party RP/1 authoring trial."""
from pathlib import Path
from tempfile import TemporaryDirectory
import sys
import unittest
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from proto_engine.audit import render_structure_overlay_png
from proto_engine.compiler import compile_spec_bundle, validate_node_schema
from proto_engine.layout import layout_node, measure_node
from rp_dsl import dsl_to_spec, spec_to_dsl
from rp_language import ReferenceRuntime, compile_language
from rp_workflow import diagnose_spec

HEADER = '''rp/1 target=9 name="Trial" domain=web theme=enterprise-light
model Task id=text title=text stage="enum(queue|done)"
dataset tasks model=Task
  - id="a" title="Alpha" stage="queue"
  - id="b" title="Beta" stage="done"
'''
PAGE = '''page #home [600x520] name="Tasks"
  column #body [fillxfill] padding=16 gap=8
'''
REPS = [
    '''    repeater #queue [fillx100] dataset=tasks key=id rowHeight=40 where="=item.stage == 'queue'"
      :template
        label #title [100x30] "=item.title"
''',
    '''    repeater #closed [fillx100] dataset=tasks key=id rowHeight=40 where="=item.stage == 'done'"
      :template
        label #title [100x30] "=item.title"
''',
]
ROW_CLICK = HEADER + 'var selected: text = ""\n' + PAGE + '''    data-table #clusters [fillx220] dataset=tasks key=id columns=[{"field":"title"}] rowOn={"click":[{"set":{"$selected":"=caller.title"}},{"goto":"details"}]}
page #details [600x520] name="Details"
  label #selected [200x40] "=var.selected"
'''


class SourceContract(unittest.TestCase):
    def test_aggregate_ambiguity_is_an_error_in_both_orders(self):
        for text in (''.join(REPS), ''.join(reversed(REPS))):
            source = HEADER + 'computed total op=count dataset=tasks\n' + PAGE + text
            spec, spans = dsl_to_spec(source, return_spans=True)
            result = diagnose_spec(spec, spans=spans, source_text=source)
            self.assertFalse(result["ok"], result)
            error = result["diagnostics"][0]
            self.assertEqual(error["code"], "E_COMPUTED_AMBIGUOUS")
            self.assertIn("home/queue", error["message"])
            self.assertIn("home/closed", error["message"])

    def test_explicit_views_and_unfiltered_owner(self):
        for text in (''.join(REPS), ''.join(reversed(REPS))):
            spec = dsl_to_spec(HEADER + '''computed queued op=count dataset=tasks repeater=queue
computed finished op=count repeater=home/closed
computed total op=count dataset=tasks scope=dataset
''' + PAGE + text + '''    repeater #owner [fillx100] dataset=tasks key=id rowHeight=40 pageSize=1
      :template
        label #title [100x30] "=item.title"
''')
            rt = ReferenceRuntime(compile_language(spec))
            self.assertEqual([rt.variables[k] for k in ("queued", "finished", "total")], [1, 1, 2])
        missing = dsl_to_spec(HEADER + 'computed total op=count dataset=tasks scope=dataset\n' + PAGE + ''.join(REPS))
        self.assertEqual(diagnose_spec(missing)["diagnostics"][0]["code"], "E_COMPUTED_DATASET_OWNER")

    def test_invariant_line_round_trips_and_compiles(self):
        source = ROW_CLICK.replace(PAGE, 'invariant stable expr="=var.selected == var.selected"' + chr(10) + PAGE)
        spec = dsl_to_spec(source)
        self.assertEqual(dsl_to_spec(spec_to_dsl(spec)), spec)
        self.assertIn("invariant stable", spec_to_dsl(spec))
        self.assertEqual(compile_language(spec)[1]["invariants"][0]["id"], "stable")

    def test_table_click_uses_the_second_row_not_first(self):
        spec = dsl_to_spec(ROW_CLICK)
        self.assertTrue(diagnose_spec(spec)["ok"])
        compiled = compile_language(spec)
        rt = ReferenceRuntime(compiled)
        trigger = next(ix["trigger"] for ix in compiled[1]["pages"][0]["interactions"]
                       if any(e["event"] == "OnClick" for e in ix["events"]))
        rt.trigger(trigger, row_index=1)
        self.assertEqual(rt.variables["selected"], "Beta")
        self.assertEqual(rt.current_page, "details")

    def test_shared_board_moves_one_card_from_either_declaration_order(self):
        source = Path(__file__).with_name("fixtures").joinpath("rp1-shared-board.rp1").read_text()
        for reverse in (False, True):
            spec = dsl_to_spec(source)
            self.assertEqual(dsl_to_spec(spec_to_dsl(spec)), spec)
            if reverse:
                page = spec["pages"][0]
                root = page["root"]
                board_columns = next(node for node in root["children"] if node["id"] == "columns")
                board_columns["children"].reverse()
            rt = ReferenceRuntime(compile_language(spec))
            lane_names = ("queue", "scheduled", "running", "done")

            def check(expected):
                self.assertEqual([rt.variables[name + "_n"] for name in lane_names] + [rt.variables["all_n"]], expected)
                lanes = {k: rt.resolve_trigger_name(k) for k in lane_names}
                physical = [rt.repeaters[native]["rows"] for native in lanes.values()]
                self.assertTrue(all(rows == physical[0] for rows in physical[1:]))
                self.assertEqual(len(physical[0]), expected[-1])
                return {k: [r["id"] for r in rt.visible_rows(v)] for k, v in lanes.items()}

            check([2, 2, 2, 3, 9])
            rt.trigger("queue/advance", row_index=1)
            self.assertEqual(check([1, 3, 2, 3, 9]), {
                "queue": ["t01"], "scheduled": ["t02", "t03", "t04"],
                "running": ["t05", "t06"], "done": ["t07", "t08", "t09"],
            })
            rt.trigger("filter")
            check([1, 1, 2, 3, 9])
            rt.trigger("clear")
            check([1, 3, 2, 3, 9])
            rt.trigger("create")
            check([1, 3, 2, 4, 10])
            rt.trigger("remove")
            check([1, 2, 2, 4, 9])

    def test_shared_views_do_not_silently_clone_across_pages(self):
        source = HEADER.replace("model=Task", "model=Task shared=true") + PAGE + REPS[0]
        source += 'page #other [600x520] name="Other"\n  column #root [fillxfill] padding=16 gap=8\n' + REPS[1]
        result = diagnose_spec(dsl_to_spec(source))
        self.assertEqual(result["diagnostics"][0]["code"], "E_SHARED_VIEW_SCOPE")

    def test_shared_views_reject_a_dynamic_base_predicate(self):
        src = HEADER.replace("model=Task", "model=Task shared=true") + 'var match: text = "queue"\n'
        src += PAGE + REPS[0].replace("item.stage == 'queue'", "item.stage == var.match")
        result = diagnose_spec(dsl_to_spec(src))
        self.assertEqual(result["diagnostics"][0]["code"], "E_SHARED_VIEW_SCOPE")

    def test_path_geometry_roundtrip_and_rejections(self):
        spec = dsl_to_spec(HEADER + PAGE + '    path #seam [100x60] stroke=#701234 '
                           'points={"subpaths":[{"closed":false,"points":[{"x":0,"y":10,"out":{"x":30,"y":0}},{"x":90,"y":40}]}]}\n')
        self.assertEqual(dsl_to_spec(spec_to_dsl(spec)), spec)
        self.assertTrue(diagnose_spec(spec)["ok"])
        geometry = spec["pages"][0]["root"]["children"][0]["points"]
        geometry["viewBox"] = {"x": 0, "y": 0, "w": 0, "h": 60}
        self.assertEqual(diagnose_spec(spec)["diagnostics"][0]["code"], "E_VECTOR")
        del geometry["viewBox"]
        geometry["subpaths"][0]["points"][0]["out"]["x"] = False
        self.assertEqual(diagnose_spec(spec)["diagnostics"][0]["code"], "E_TYPE")

    def test_hard_break_can_use_exact_width_but_not_overflow(self):
        from proto_engine.fonts import _measure_line_with_fallbacks, wrap_text
        line = "交回登记台前，请在衣物与纸签"
        width = _measure_line_with_fallbacks(line, 15, 400)[0]
        text = line + "\n两处都标上修补编号。"
        self.assertEqual(wrap_text(text, width, 15, 400, inset=2), text.splitlines())
        self.assertGreater(len(wrap_text(text, width - 1, 15, 400, inset=2)), 2)

    def test_zero_area_has_no_phantom_border(self):
        img = Image.new("RGB", (32, 32), "white")
        root = {"isGroup": True, "_x": 2, "_y": 3, "_w": 0, "_h": 1}
        zero_panel = {"name": "zero", "x": 0, "y": 0, "w": 4, "h": 0, "states": []}
        self.assertEqual(img.tobytes(), render_structure_overlay_png(img, root, [zero_panel]).tobytes())

    def test_real_schema_property_is_not_warned(self):
        warnings = []
        validate_node_schema({"type": "repeater", "name": "trial", "where": "=item.id == 'a'", "wher": True}, warnings)
        self.assertNotIn("Unknown property 'where'", "\n".join(warnings))
        self.assertIn("did you mean 'where'?", "\n".join(warnings))

    def test_flex_spacer_yields_to_fill_label(self):
        row = {"type": "box", "layout": "row", "w": 92, "h": 40, "children": [
            {"type": "label", "text": "Queue heading", "w": "fill", "h": 24},
            {"type": "box", "w": "fill", "h": 1, "flex": 1}]}
        measure_node(row)
        layout_node(row)
        a, spacer = row["children"]
        self.assertGreater(a["_w"], spacer["_w"])
        self.assertEqual(a["_w"] + spacer["_w"], 92)

    def test_panels_and_repeaters_audit_on_actual_host_and_report_clipping(self):
        scene = HEADER + PAGE + '''    column #dark [fillx300] fill="#121829" gap=8
      dynamic-panel #tabs [fillx72]
        :state default
          label #caption [250x28] "Light text" color="#F8FAFC"
      repeater #records [fillx68] dataset=tasks key=id rowHeight=44
        :template
          label #line [250x28] "=item.title" color="#F8FAFC"
'''
        for previews in (True, False):
            with TemporaryDirectory() as out:
                result = compile_spec_bundle(dsl_to_spec(scene), out, skip_previews=not previews)
                audit = result.get("audit", result)
                self.assertIn("WARN_REPEATER_CONTENT_OVERFLOW", str(audit), (audit.keys(), list(Path(out).iterdir())))
                self.assertNotIn("E_INVISIBLE_TEXT_CONTRAST", str(audit))
                self.assertIn("第 2 行起", str(audit))
        with TemporaryDirectory() as out:
            bad = compile_spec_bundle(dsl_to_spec(scene.replace('color="#F8FAFC"', 'color="#121829"')), out, skip_previews=True)
            self.assertIn("E_INVISIBLE_TEXT_CONTRAST", str(bad.get("audit", bad)))


if __name__ == "__main__":
    unittest.main()
