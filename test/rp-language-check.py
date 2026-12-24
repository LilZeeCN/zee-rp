#!/usr/bin/env python3
"""Semantic contract tests: identity, isolation, complete data, negative diagnostics."""
import copy
import json
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
from rp_language import (
    compile_language, LanguageError, Frontend,
    ReferenceRuntime, simulate_spec, explore_state_space,
    inspect_spec, explain_spec, patch_spec, complete_spec,
)


def fixture(name="booking"):
    return json.loads((ROOT / "examples/rp-language" / (name + ".json")).read_text())


def sugar_fixture():
    return {
        "language": "rp/1", "target": 9, "theme": "mobile-lowfi", "domain": "test",
        "variables": {"answer": {"type": "text", "value": "none"},
                      "count": {"type": "number", "value": 0},
                      "status": {"type": "text", "value": "variable stays unchanged"}},
        "pages": [{"id": "main", "name": "Sugar", "canvas": {"w": 600, "h": 640},
                   "root": {"type": "box", "id": "root", "layout": "column", "children": [
                       {"type": "input", "id": "title", "value": "Book", "w": 200, "h": 32},
                       {"type": "label", "id": "status", "w": "fill", "h": 24,
                        "text": {"fn": "concat", "args": ["已选：", {"variable": "answer"}]}},
                       {"type": "button", "id": "apply", "text": "应用", "w": 120, "h": 34},
                       {"type": "dynamic-panel", "id": "receipt", "w": 200, "h": 80,
                        "states": [{"id": sid, "root": {"type": "box", "id": "content", "children": []}}
                                   for sid in ("ready", "done")]},
                   ]}}],
    }


class LanguageContract(unittest.TestCase):
    def test_program_expansion_keeps_operator_literals_and_source_locations(self):
        from rplang.core import parse_inline_expr
        from rplang.native_program import lower_native_program
        for literal in ("+", "-", "(", ")", ".", "!"):
            condition = parse_inline_expr(f"$answer == {json.dumps(literal)}", "/when")
            self.assertEqual(condition["right"], literal)
        program = {"page": "main", "on": {"apply": {"click": [
            {"match": "$answer", "cases": {"+": [{"set": {"$count": 1}}]}},
            {"repeat": 2, "do": [{"set": {"$count": "=$count + 1"}}],
             "then": [{"set": {"@status": "=fixed($count, 2)"}}]},
        ]}}}
        original = sugar_fixture()
        lowered, summary = lower_native_program(original, program)
        self.assertEqual(summary["loopCount"], 1)
        self.assertTrue(all(c["sourcePointer"].startswith("/program") for c in summary["callbacks"].values()))
        self.assertEqual(original, sugar_fixture())
        runtime = ReferenceRuntime(compile_language(lowered))
        runtime.trigger("main/apply", "OnClick")
        self.assertEqual(runtime.variables["count"], 2)
        self.assertEqual(runtime.widgets[runtime.symbols_by_id["main/status"]["name"]]["text"], "2.00")

    def test_program_reports_routine_cycles_and_invalid_repeat_limits(self):
        from rplang.native_program import lower_native_program
        program = {"page": "main", "on": {"apply": {"click": [{"call": "check"}]}},
                   "routines": {"check": [{"call": "check"}]}}
        with self.assertRaises(LanguageError) as cycle:
            lower_native_program(sugar_fixture(), program)
        self.assertEqual(cycle.exception.diagnostic["code"], "E_PROGRAM_RECURSION")
        program["routines"]["check"] = [{"repeat": 1025, "limit": 1025, "do": [{"set": {"$count": 0}}]}]
        with self.assertRaises(LanguageError) as repeat:
            lower_native_program(sugar_fixture(), program)
        self.assertEqual(repeat.exception.diagnostic["pointer"], "/program/routines/check/0/limit")

    def test_program_task_errors_point_to_the_task_or_trigger(self):
        from rplang.native_program import lower_native_program
        program = {
            "page": "main",
            "tasks": {"job": {"locals": {"value": {"type": "text", "value": "initial"}},
                              "do": [{"wait": 10}, {"set": {"@status": "=$value"}}]}},
            "on": {"apply": {"click": [{"start": "job", "with": {"value": "updated"}}]}},
        }
        lowered, report = lower_native_program(sugar_fixture(), program)
        compile_language(lowered)
        self.assertEqual(report["tasks"], [{"name": "job", "policy": "restart"}])
        self.assertEqual(len(report["callbacks"]), 1)
        for key, value, code in [
            ("policy", "overlap", "E_PROGRAM_TASK_POLICY"),
            ("do", [{"cancel": "job"}], "E_PROGRAM_TASK_SCOPE"),
            ("do", [{"wait": -1}], "E_PROGRAM_TASK_WAIT"),
        ]:
            with self.subTest(value=value):
                bad = copy.deepcopy(program)
                bad["tasks"]["job"][key] = value
                with self.assertRaises(LanguageError) as rejected:
                    lower_native_program(sugar_fixture(), bad)
                self.assertEqual(rejected.exception.diagnostic["code"], code)
                self.assertTrue(rejected.exception.diagnostic["pointer"].startswith("/program/tasks/job/"))
        program["on"]["apply"]["click"][0]["with"] = {"unexpected": "x"}
        with self.assertRaises(LanguageError) as rejected:
            lower_native_program(sugar_fixture(), program)
        self.assertEqual(rejected.exception.diagnostic["pointer"], "/program/on/apply/click/0/with")

    def test_native_timers_and_gestures_in_reference_runtime(self):
        from rp_language_cli import read_source
        spec = read_source(ROOT / "examples/rp-language/native-gestures.rp1")
        steps = [
            {"target": "start"}, {"advanceMs": 449}, {"advanceMs": 1},
            {"target": "stop"}, {"advanceMs": 900}, {"target": "start"}, {"advanceMs": 450},
            {"target": "stop"}, {"target": "carousel", "event": "swipeleft"},
            {"target": "carousel", "event": "swiperight"},
            {"target": "horizontal", "event": "drag", "dx": 90, "dy": 40},
            {"target": "horizontal", "event": "dragdrop"},
            {"target": "vertical", "event": "OnDrag", "dx": 90, "dy": 40},
            {"target": "vertical", "event": "OnDragDrop"},
            {"input": "limited", "value": "🙂🙂🙂🙂"}, {"input": "styled", "value": "ABCDE"},
        ]
        rt = ReferenceRuntime(spec)
        name = rt.resolve_trigger_name
        states = [entry["state"] for entry in simulate_spec(spec, steps)["trace"]]
        self.assertEqual([state["panels"][name("carousel")] for state in states[:11]],
                         ["first", "first", "first", "second", "second", "second", "second",
                          "third", "third", "first", "third"])
        for index, widget, xy in [(11, "horizontal", (90, 0)), (12, "horizontal", (0, 0)),
                                  (13, "vertical", (0, 40)), (14, "vertical", (0, 0))]:
            snapshot = states[index]["widgets"][name(widget)]
            self.assertEqual((snapshot["dx"], snapshot["dy"]), xy)
        self.assertEqual(states[-1]["widgets"][name("limited")]["text"], "🙂🙂🙂")
        self.assertEqual(states[-1]["widgets"][name("styled")]["text"], "ABC")

    def test_native_gesture_and_timer_diagnostics(self):
        spec = sugar_fixture()
        owner = spec["pages"][0]["root"]["children"][2]
        owner["onSwipeLeft"] = [{"type": "set-panel-state", "target": "receipt", "mode": "next"}]
        self.reject(spec, "E_EVENT_TARGET")
        owner.pop("onSwipeLeft")
        owner["onClick"] = [{"type": "move", "target": "receipt", "mode": "drag-x"}]
        self.reject(spec, "E_EVENT_TARGET")
        owner["onClick"] = [{"type": "set-panel-state", "target": "receipt", "mode": "current", "repeatInterval": 10}]
        self.reject(spec, "E_STATE")
        owner["onClick"] = [{"type": "set-panel-state", "target": "receipt", "mode": "next", "repeatInterval": 0}]
        self.reject(spec, "E_STATE")
        owner.pop("onClick")
        spec["pages"][0]["root"]["children"][0]["maxLength"] = True
        self.reject(spec, "E_INPUT")

    def test_strict_comparison_spelling_preserves_literals_and_type_checks(self):
        spec = sugar_fixture()
        spec["pages"][0]["root"]["children"][2]["onClick"] = {"cases": [
            {"when": "=$count === 0", "actions": [{"set": {"$count": 1, "@status": "literal === and !=="}}]},
            {"when": "=$count !== 0", "actions": [{"set": {"$count": 2}}]},
        ]}
        rt = ReferenceRuntime(compile_language(spec))
        rt.trigger("apply", "click")
        self.assertEqual(rt.variables["count"], 1)
        self.assertEqual(rt.widgets[rt.resolve_trigger_name("status")]["text"], "literal === and !==")
        rt.trigger("apply", "click")
        self.assertEqual(rt.variables["count"], 2)
        spec["pages"][0]["root"]["children"][2]["onClick"]["cases"][0]["when"] = "=$count === '0'"
        self.reject(spec, "E_TYPE")

    def reject(self, spec, code, pointer=None):
        with self.assertRaises(LanguageError) as result:
            compile_language(spec)
        diagnostic = result.exception.diagnostic
        self.assertEqual(diagnostic["code"], code)
        if pointer is not None:
            self.assertEqual(diagnostic["pointer"], pointer)

    def test_five_business_specs(self):
        for name in ("booking", "approval", "inventory", "survey", "course"):
            with self.subTest(name=name):
                lowered, ir = compile_language(fixture(name))
                self.assertTrue(ir["symbols"])
                self.assertEqual(len(ir["pages"]), len(lowered["pages"]))
                self.assertEqual(ir["target"], 9)

    def test_reproducible_ir(self):
        self.assertEqual(compile_language(fixture())[1], compile_language(fixture())[1])

    def test_explicit_identity_survives_rename_and_sibling_insertion(self):
        spec = fixture()
        before = {s["id"]: s["name"] for s in compile_language(spec)[1]["symbols"]}
        spec["pages"][0]["root"]["children"][0]["name"] = "改名的显示标签"
        spec["pages"][0]["root"]["children"].insert(0, {"type": "label", "id": "extra", "text": "额外说明"})
        after = {s["id"]: s["name"] for s in compile_language(spec)[1]["symbols"]}
        self.assertTrue(all(after[key] == value for key, value in before.items()))

    def test_keyed_identity_survives_dataset_reorder(self):
        spec = fixture()
        before = {s["id"]: s["name"] for s in compile_language(spec)[1]["symbols"]}
        spec["datasets"]["rooms"]["rows"].reverse()
        after = {s["id"]: s["name"] for s in compile_language(spec)[1]["symbols"]}
        self.assertEqual(before, after)

    def test_display_names_do_not_change_identity_hash_or_interactions(self):
        spec = sugar_fixture()
        spec['pages'][0]['root']['children'][2]['onClick'] = {'type': 'set-variable', 'variable': 'answer', 'value': 'ok'}
        before, before_ir = compile_language(spec)
        for i, name in enumerate((' 搜索\r\n输入框 ', '重复名', '重复名', '★ !')):
            spec['pages'][0]['root']['children'][i]['name'] = name
        after, after_ir = compile_language(spec)
        self.assertEqual(before, after)
        self.assertEqual(before_ir['semanticHash'], after_ir['semanticHash'])
        self.assertEqual([s['name'] for s in before_ir['symbols']], [s['name'] for s in after_ir['symbols']])
        displays = {s['id']: s['display'] for s in after_ir['symbols']}
        self.assertEqual(displays['main/title'], '搜索 输入框')
        self.assertEqual(displays['main/receipt'], '★ !')
        spec['pages'][0]['root']['name'] = ' \r\n '
        _, blank_ir = compile_language(spec)
        root = next(s for s in blank_ir['symbols'] if s['id'] == 'main/root')
        self.assertEqual(root['display'], root['name'])

    def test_component_instances_do_not_share_targets(self):
        spec = fixture("course")
        component = spec["components"]["Course"]["root"]
        component["children"][-1]["on"]["click"] = [{"type": "set-text", "target": {"ref": "title"}, "text": "已选"}]
        lowered, _ = compile_language(spec)
        interactions = lowered["pages"][0]["interactions"]
        targets = [ix["events"][0]["cases"][0]["actions"][0]["target"] for ix in interactions]
        self.assertEqual(len(targets), 2)
        self.assertEqual(len(set(targets)), 2)

    def test_binding_copies_every_declared_field(self):
        lowered, _ = compile_language(fixture())
        cases = lowered["pages"][1]["interactions"][-1]["events"][0]["cases"]
        self.assertEqual(len(cases), 2)
        self.assertEqual([a["text"] for a in cases[1]["actions"]],
                         ["创新楼会议室 B", "八人间", "三层南区，配备投影。"])
        self.assertTrue(all("condition" not in case for case in cases))

    def test_unknown_property(self):
        spec = fixture()
        spec["pages"][0]["root"]["fontSize"] = 14
        self.reject(spec, "E_PROPERTY", "/pages/0/root/fontSize")

    def test_wrong_value_type(self):
        spec = fixture()
        spec["pages"][0]["root"]["gap"] = "large"
        self.reject(spec, "E_TYPE", "/pages/0/root/gap")

    def test_unknown_field(self):
        spec = fixture()
        spec["components"]["RoomCard"]["root"]["children"][0]["text"] = {"$": "item.titel"}
        self.reject(spec, "E_DATA_FIELD")

    def test_missing_record_field(self):
        spec = fixture()
        del spec["datasets"]["rooms"]["rows"][1]["description"]
        self.reject(spec, "E_FIELD_MISSING", "/datasets/rooms/rows/1/description")

    def test_wrong_record_field_type(self):
        spec = fixture()
        spec["datasets"]["rooms"]["rows"][1]["title"] = 42
        self.reject(spec, "E_TYPE", "/datasets/rooms/rows/1/title")

    def test_duplicate_id(self):
        spec = fixture()
        spec["pages"][0]["root"]["children"].append(copy.deepcopy(spec["pages"][0]["root"]["children"][0]))
        self.reject(spec, "E_DUPLICATE_ID")

    def test_duplicate_record_key(self):
        spec = fixture()
        spec["datasets"]["rooms"]["rows"][1]["id"] = "room-a"
        self.reject(spec, "E_DATA_KEY")

    def test_unknown_component(self):
        spec = fixture()
        spec["pages"][0]["root"]["children"][1]["template"]["component"] = "Unknown"
        self.reject(spec, "E_COMPONENT")

    def test_missing_component_argument(self):
        spec = fixture()
        spec["pages"][0]["root"]["children"][1]["template"]["args"] = {}
        self.reject(spec, "E_ARGUMENT")

    def test_component_cycle(self):
        spec = fixture()
        spec["components"]["RoomCard"]["root"] = {"type": "use", "id": "cycle", "component": "RoomCard", "args": {"item": {"$": "item"}}}
        self.reject(spec, "E_COMPONENT_CYCLE")

    def test_unknown_target(self):
        spec = fixture("survey")
        spec["pages"][0]["on"]["load"][0]["target"] = {"ref": "absent"}
        self.reject(spec, "E_REFERENCE", "/pages/0/on/load/0/target")

    def test_unknown_theme_and_color_are_not_silently_replaced(self):
        spec = fixture()
        spec["theme"] = "mobile-unknown"
        self.reject(spec, "E_THEME", "/theme")
        spec = fixture()
        spec["pages"][0]["root"]["fill"] = "$missing"
        self.reject(spec, "E_COLOR", "/pages/0/root/fill")

    def test_binding_default_is_visible_in_compiled_source(self):
        lowered, _ = compile_language(fixture())
        self.assertEqual(lowered["pages"][1]["root"]["children"][1]["text"], "图书馆研讨室 A")

    def test_compile_does_not_mutate_source(self):
        spec = fixture()
        before = copy.deepcopy(spec)
        compile_language(spec)
        self.assertEqual(spec, before)

    def test_wrong_target_type(self):
        spec = fixture("survey")
        spec["pages"][0]["on"]["load"][0]["target"] = {"ref": "root"}
        self.reject(spec, "E_TARGET_TYPE")

    def test_widget_actions_cannot_cross_pages(self):
        spec = fixture()
        spec["pages"][0]["on"] = {"load": [{"type": "set-text", "target": {"ref": "detail/title"}, "text": "bad"}]}
        self.reject(spec, "E_ACTION_SCOPE")

    def test_unknown_action(self):
        spec = fixture("survey")
        spec["pages"][0]["on"]["load"][0]["type"] = "teleport"
        self.reject(spec, "E_ACTION")

    def test_native_input_events_only(self):
        spec = fixture("survey")
        spec["pages"][0]["root"]["children"][0]["on"] = {"change": [{"type": "wait", "ms": 1}]}
        self.reject(spec, "E_EVENT_TARGET")

    def test_variable_type(self):
        spec = fixture("survey")
        spec["variables"]["answer"]["value"] = True
        self.reject(spec, "E_TYPE")

    def test_duplicate_variable_case(self):
        spec = fixture("survey")
        spec["variables"]["Answer"] = {"type": "text", "value": "none"}
        self.reject(spec, "E_VARIABLE")

    def test_bad_binding_default(self):
        spec = fixture()
        spec["variables"]["selectedItem"]["value"] = "missing"
        self.reject(spec, "E_BINDING_DEFAULT")

    def test_binding_cannot_reference_missing_field(self):
        spec = fixture()
        spec["pages"][1]["bindings"][0]["targets"]["category"] = "categoryTypo"
        self.reject(spec, "E_DATA_FIELD")

    def test_state_must_belong_to_target_panel(self):
        spec = fixture()
        spec["pages"][2]["root"]["children"][2]["states"][0]["root"]["children"][-1]["on"]["click"]["cases"][1]["actions"][1]["state"] = "missing"
        self.reject(spec, "E_STATE")

    def test_comparison_type_mismatch(self):
        spec = fixture("survey")
        spec["pages"][0]["root"]["children"][-1]["on"]["click"]["cases"][0]["when"]["right"] = 1
        self.reject(spec, "E_TYPE")

    def test_unsupported_target_version(self):
        spec = fixture()
        spec["target"] = 11
        self.reject(spec, "E_TARGET_UNSUPPORTED", "/target")

    def test_ai_native_sugar_desugaring(self):
        standard = sugar_fixture()
        standard["pages"][0]["root"]["children"][2]["on"] = {"click": {"cases": [{"actions": [
            {"type": "set-variable", "variable": "answer", "value": "yes"},
            {"type": "set-text", "target": {"ref": "status"}, "text": "完成"},
            {"type": "set-variable", "variable": "count", "value": 1},
            {"type": "set-panel-state", "target": {"ref": "receipt"}, "state": "done"},
            {"type": "show", "target": {"ref": "status"}},
            {"type": "hide", "target": {"ref": "status"}},
            {"type": "toggle", "target": {"ref": "status"}},
        ]}]}}
        sugar = copy.deepcopy(standard)
        children = sugar["pages"][0]["root"]["children"]
        children[1]["text"] = "已选：${$answer}"
        button = children[2]
        button["button"] = button.pop("id")
        del button["type"], button["on"]
        button["onClick"] = [
            {"set": {"$answer": "yes", "@status": "完成"}},
            {"set-variable": "count", "value": 1},
            {"state": ["receipt", "done"]},
            {"show": "status"}, {"hide": "status"}, {"toggle": "status"},
        ]
        before = copy.deepcopy(sugar)
        self.assertEqual(compile_language(sugar), compile_language(standard))
        self.assertEqual(sugar, before)
        frontend = Frontend(standard)
        frontend.compile()
        self.assertEqual(frontend.action({"set": {"$answer": "yes", "@status": "完成"}}, "main", "/action"),
                         [frontend.action(a, "main", "/action") for a in
                          standard["pages"][0]["root"]["children"][2]["on"]["click"]["cases"][0]["actions"][:2]])

    def test_ai_native_action_aliases(self):
        aliases = [
            ({"set": {"$answer": "yes"}}, {"type": "set-variable", "variable": "answer", "value": "yes"}),
            ({"set-variable": "answer", "value": "yes"}, {"type": "set-variable", "variable": "answer", "value": "yes"}),
            ({"set": {"@status": "ok"}}, {"type": "set-text", "target": {"ref": "status"}, "text": "ok"}),
            ({"set": {"status": "ok"}}, {"type": "set-text", "target": {"ref": "status"}, "text": "ok"}),
            ({"state": ["receipt", "done"]}, {"type": "set-panel-state", "target": {"ref": "receipt"}, "state": "done"}),
            ({"set-state": ["receipt", "done"]}, {"type": "set-panel-state", "target": {"ref": "receipt"}, "state": "done"}),
            *[({kind: "status"}, {"type": kind, "target": {"ref": "status"}}) for kind in ("show", "hide", "toggle")],
        ]
        frontend = Frontend(sugar_fixture())
        frontend.compile()
        for alias, action in aliases:
            with self.subTest(alias=alias, form="direct"):
                self.assertEqual(frontend.action(alias, "main", "/action"), frontend.action(action, "main", "/action"))
            for form in ("single", "array", "cases"):
                with self.subTest(alias=alias, form=form):
                    standard, sugar = sugar_fixture(), sugar_fixture()
                    standard["pages"][0]["root"]["children"][2]["on"] = {"click": [action]}
                    value = alias if form == "single" else [alias] if form == "array" else {"cases": [{"actions": [alias]}]}
                    sugar["pages"][0]["root"]["children"][2]["on"] = {"click": value}
                    self.assertEqual(compile_language(sugar), compile_language(standard))

    def test_ai_native_event_shorthands(self):
        for shorthand, event, index in (
            ("onClick", "click", 2), ("onChange", "change", 0),
            ("onMouseOver", "mouseover", 2), ("onMouseOut", "mouseout", 2),
            ("onFocus", "focus", 0), ("onBlur", "blur", 0), ("onStateChange", "statechange", 3),
        ):
            with self.subTest(event=shorthand):
                standard = sugar_fixture()
                node = standard["pages"][0]["root"]["children"][index]
                node["on"] = {"mouseout" if event == "click" else "click": [{"type": "wait", "ms": 1}]}
                sugar = copy.deepcopy(standard)
                node["on"][event] = [{"type": "wait", "ms": 2}]
                sugar["pages"][0]["root"]["children"][index][shorthand] = {"type": "wait", "ms": 2}
                self.assertEqual(compile_language(sugar), compile_language(standard))
        standard, sugar = sugar_fixture(), sugar_fixture()
        standard["pages"][0]["on"] = {"load": [{"type": "set-variable", "variable": "count", "value": 1}]}
        sugar["pages"][0]["on"] = {"load": {"set-variable": "count", "value": 1}}
        self.assertEqual(compile_language(sugar), compile_language(standard))

    def test_ai_native_conditional_actions(self):
        standard = sugar_fixture()
        standard["pages"][0]["root"]["children"][2]["on"] = {"click": {"cases": [
            {"when": {"op": "!=", "left": {"widget": {"ref": "title"}}, "right": ""},
             "actions": [{"type": "set-variable", "variable": "answer", "value": "yes"},
                         {"type": "set-panel-state", "target": {"ref": "receipt"}, "state": "done"}]},
            {"else": True, "actions": [{"type": "set-text", "target": {"ref": "status"}, "text": "请输入书名"}]},
        ]}}
        sugar = copy.deepcopy(standard)
        button = sugar["pages"][0]["root"]["children"][2]
        button["onClick"] = {"cases": [
            {"when": "@title != ''", "actions": [{"set": {"$answer": "yes"}}, {"set-state": ["receipt", "done"]}]},
            {"else": True, "actions": [{"set": {"status": "请输入书名"}}]},
        ]}
        del button["on"]
        self.assertEqual(compile_language(sugar), compile_language(standard))

    def test_ai_native_sugar_diagnostics(self):
        for action, code in (
            ({"set": {}}, "E_ACTION"), ({"set": []}, "E_ACTION"),
            ({"set": {"$answer": "yes"}, "typo": True}, "E_PROPERTY"),
            ({"set": {"$missing": "yes"}}, "E_VARIABLE"),
            ({"set-variable": "count", "value": "bad"}, "E_TYPE"),
            ({"set-variable": "answer", "value": "yes", "typo": True}, "E_PROPERTY"),
            ({"set": {"@missing": "ok"}}, "E_REFERENCE"),
            ({"set": {"receipt": "ok"}}, "E_TARGET_TYPE"),
            ({"set-state": ["receipt", "missing"]}, "E_STATE"),
            ({"state": ["receipt"]}, "E_ACTION"),
            ({"show": "status", "typo": True}, "E_PROPERTY"),
            ({"type": "wait", "ms": 1, "show": "status"}, "E_PROPERTY"),
        ):
            with self.subTest(action=action):
                spec = sugar_fixture()
                spec["pages"][0]["root"]["children"][2]["onClick"] = action
                self.reject(spec, code)

    def test_ai_native_event_conflicts(self):
        for declarations in (None, [], "bad"):
            with self.subTest(on=declarations):
                spec = sugar_fixture()
                button = spec["pages"][0]["root"]["children"][2]
                button.update(on=declarations, onClick={"show": "status"})
                self.reject(spec, "E_EVENT", "/pages/0/root/children/2/on")
        for event in ("click", "OnClick"):
            with self.subTest(event=event):
                spec = sugar_fixture()
                button = spec["pages"][0]["root"]["children"][2]
                button.update(on={event: [{"hide": "status"}]}, onClick={"show": "status"})
                self.reject(spec, "E_EVENT", "/pages/0/root/children/2/onClick")
        for event in ("onChange", "onStateChange"):
            with self.subTest(event=event):
                spec = sugar_fixture()
                spec["pages"][0]["root"]["children"][2][event] = {"type": "wait", "ms": 1}
                self.reject(spec, "E_EVENT_TARGET", "/pages/0/root/children/2/on")

    def test_lexical_item_binding_and_repeater_shadowing(self):
        spec = fixture("booking")
        spec["components"]["RoomCard"]["root"]["children"][0]["text"] = "${item.title} (${param.item.category})"
        lowered, _ = compile_language(spec)
        first_card = lowered["pages"][0]["root"]["children"][1]["children"][0]
        self.assertEqual(first_card["children"][0]["text"], "图书馆研讨室 A (四人间)")

    def test_semantic_business_macros(self):
        spec = {
            "language": "rp/1", "target": 9, "theme": "enterprise-light", "domain": "web",
            "datasets": {"books": [{"id": "b1", "title": "编译原理", "cat": "CS"}, {"id": "b2", "title": "操作系统", "cat": "CS"}]},
            "pages": [{"id": "console", "root": {"column": "root", "children": [
                {"type": "data-table", "id": "tbl", "dataset": "books", "columns": [
                    {"header": "编号", "field": "id", "w": 80},
                    {"header": "书名", "field": "title", "flex": 1},
                ]},
                {"type": "searchable-list", "id": "slist", "dataset": "books", "searchField": "title",
                 "filters": ["全部", "CS"], "template": {"label": "rowTitle", "text": "${item.title}"}},
                {"type": "form-card", "id": "fcard", "title": "新增", "fields": [{"id": "inpTitle", "label": "书名"}], "submitText": "保存"},
                {"type": "kv-list", "id": "kv", "items": [{"label": "馆藏", "value": "2 册"}]},
            ]}}],
        }
        lowered, ir = compile_language(spec)
        sym_ids = {s["id"] for s in ir["symbols"]}
        self.assertIn("console/tbl", sym_ids)
        self.assertIn("console/slist", sym_ids)
        self.assertIn("console/fcard", sym_ids)
        self.assertIn("console/kv", sym_ids)

    def test_reference_runtime_and_simulate_spec(self):
        spec = json.loads((ROOT / "examples/rp-language/runtime-inventory.json").read_text())
        sim = simulate_spec(spec, [
            {"target": "increment", "event": "click"},
            {"input": "newId", "value": "9"},
            {"input": "newTitle", "value": "新设备"},
            {"input": "newQty", "value": "99"},
            {"target": "add", "event": "click"},
        ])
        self.assertEqual(sim["final"]["variables"]["count"], 1)
        rep_rows = next(iter(sim["final"]["repeaters"].values()))
        self.assertTrue(any(r["id"] == "9" and r["title"] == "新设备" and r["qty"] == 99 for r in rep_rows))

    def test_bounded_state_space_path_explorer(self):
        report = explore_state_space(fixture("booking"), max_depth=3, max_states=16)
        self.assertGreaterEqual(report["statesExplored"], 2)
        self.assertEqual(report["coverage"]["pages"]["total"], 3)
        self.assertGreaterEqual(report["coverage"]["pages"]["covered"], 2)
        self.assertIn("detail", report["shortestPaths"]["pages"])
        self.assertTrue(report["shortestPaths"]["pages"]["detail"])

    def test_inspect_explain_patch_and_complete_engine(self):
        spec = sugar_fixture()
        spec["pages"][0]["root"]["children"][2]["onClick"] = [
            {"set": {"$answer": "${@title}"}},
            {"state": ["receipt", "done"]},
        ]
        inspected = inspect_spec(spec)
        self.assertTrue(inspected["dependencies"]["variables"]["answer"]["writers"])
        explained = explain_spec(spec, "main/status")
        self.assertEqual(explained["symbol"]["id"], "main/status")
        self.assertIn("main/status", explained["scopeChain"])
        patched = patch_spec(
            spec,
            [{"op": "replace", "path": "/pages/0/root/children/2/text", "oldValue": "应用", "value": "立即提交"}],
            expected_hash=inspected["semanticHash"],
        )
        self.assertNotEqual(patched["diff"]["beforeHash"], patched["diff"]["afterHash"])
        with self.assertRaises(LanguageError) as err:
            patch_spec(spec, [{"op": "replace", "path": "/pages/0/root/children/2/text", "value": "x"}], expected_hash="stale")
        self.assertEqual(err.exception.diagnostic["code"], "E_PATCH_CONFLICT")
        comp = complete_spec(spec, "/pages/0/root/children/2")
        self.assertIn("$answer", comp["variables"])
        self.assertIn("@title", comp["widgets"])
        self.assertIn("receipt", comp["panelStates"])

    def test_when_mutual_exclusion_space_sharing(self):
        import proto
        spec = {
            "language": "rp/1",
            "target": 9,
            "theme": "enterprise-light",
            "domain": "web",
            "datasets": {
                "nodes": [
                    {"id": "n1", "name": "核心网关 A", "status": "就绪"},
                    {"id": "n2", "name": "边缘网关 B", "status": "隔离"},
                ]
            },
            "pages": [
                {
                    "id": "cluster",
                    "name": "集群节点列表",
                    "canvas": {"w": 480, "h": 360},
                    "root": {
                        "column": "main",
                        "w": 480,
                        "h": 360,
                        "padding": 16,
                        "gap": 12,
                        "fill": "$bg",
                        "children": [
                            {
                                "type": "repeater",
                                "id": "nodeList",
                                "dataset": "nodes",
                                "w": 240,
                                "h": 120,
                                "rowHeight": 48,
                                "rowGap": 8,
                                "template": {
                                    "row": "itemRow",
                                    "w": 240,
                                    "h": 48,
                                    "padding": 8,
                                    "gap": 8,
                                    "fill": "$surface",
                                    "stroke": "$line",
                                    "radius": 6,
                                    "children": [
                                        {
                                            "label": "nodeName",
                                            "text": "${item.name}",
                                            "w": 136,
                                            "h": 32,
                                        },
                                        {
                                            "button": "btnIsolate",
                                            "text": "隔离",
                                            "w": 72,
                                            "h": 32,
                                            "variant": "danger",
                                            "when": "[[Item.status == '就绪']]",
                                        },
                                        {
                                            "button": "btnReady",
                                            "text": "就绪",
                                            "w": 72,
                                            "h": 32,
                                            "variant": "primary",
                                            "when": "[[Item.status != '就绪']]",
                                        },
                                    ],
                                },
                            },
                            {
                                "row": "statusBanner",
                                "h": 40,
                                "padding": 4,
                                "gap": 8,
                                "children": [
                                    {
                                        "type": "when",
                                        "id": "whenBanner",
                                        "condition": {"left": "就绪", "op": "==", "right": "就绪"},
                                        "then": {"badge": "bdgOk", "text": "正常", "w": 64, "h": 24},
                                        "else": {"badge": "bdgErr", "text": "异常", "w": 80, "h": 24},
                                    },
                                    {
                                        "button": "btnIndependentA",
                                        "text": "A",
                                        "w": 48,
                                        "h": 28,
                                        "when": {"left": "1", "op": "==", "right": "1"},
                                    },
                                    {
                                        "button": "btnIndependentB",
                                        "text": "B",
                                        "w": 48,
                                        "h": 28,
                                        "when": {"left": "2", "op": "==", "right": "2"},
                                    },
                                ],
                            },
                        ],
                    },
                }
            ],
        }
        lowered, _ = compile_language(spec)
        rep_tpl = lowered["pages"][0]["root"]["children"][0]["template"]
        btn_iso = rep_tpl["children"][1]
        btn_rdy = rep_tpl["children"][2]
        self.assertIsNotNone(btn_iso.get("_when_group"))
        self.assertEqual(btn_iso.get("_when_group"), btn_rdy.get("_when_group"))
        self.assertNotEqual(btn_iso.get("_when_branch"), btn_rdy.get("_when_branch"))
        self.assertEqual(btn_iso.get("_row_visibles"), [True, False])
        self.assertEqual(btn_rdy.get("_row_visibles"), [False, True])

        banner_children = lowered["pages"][0]["root"]["children"][1]["children"]
        when_box_children = banner_children[0]["children"]
        self.assertEqual(when_box_children[0].get("_when_group"), when_box_children[1].get("_when_group"))
        # Independent non-exclusive when conditions must NOT share a slot
        self.assertIsNone(banner_children[1].get("_when_group"))
        self.assertIsNone(banner_children[2].get("_when_group"))

        theme = proto.THEMES["enterprise-light"]
        root = proto.expand_declarative_tree(lowered["pages"][0]["root"], prefix="cluster")
        proto.ensure_unique_names(root, scope_prefix="cluster")
        proto.measure_node(root, available_w=480)
        proto.layout_node(root, 0, 0, 480, 360)
        emitted = proto.emit_tree_to_axvg(root, theme, include_dynamic_panel_placeholders=True)
        audit = proto.audit_prototype(root, emitted, lowered, strict_audit=False)
        self.assertTrue(audit["gates"]["no_container_overflow"], audit["failures"])
        self.assertTrue(audit["gates"]["no_box_overlap"], audit["failures"])
        self.assertTrue(audit["gates"]["no_text_overlap"], audit["failures"])
        self.assertTrue(audit["ok"], audit["failures"])

        exp_tpl = root["children"][0]["template"]
        proto.measure_node(exp_tpl, available_w=240)
        proto.layout_node(exp_tpl, 0, 0, 240, 48)
        emitted_tpl = proto.emit_tree_to_axvg(exp_tpl, theme, include_dynamic_panel_placeholders=True, canvas_background=False)
        audit_tpl = proto.audit_prototype(exp_tpl, emitted_tpl, {"domain": "web", "theme": "enterprise-light", "auditScope": "container-local"}, strict_audit=False)
        self.assertTrue(audit_tpl["gates"]["no_container_overflow"], audit_tpl["failures"])
        self.assertTrue(audit_tpl["gates"]["no_box_overlap"], audit_tpl["failures"])
        self.assertTrue(audit_tpl["gates"]["no_text_overlap"], audit_tpl["failures"])
        self.assertEqual(exp_tpl["children"][1]["_x"], exp_tpl["children"][2]["_x"])
        self.assertEqual(exp_tpl["children"][1]["_y"], exp_tpl["children"][2]["_y"])
        # Non-mutually-exclusive buttons in statusBanner must have distinct x coordinates
        exp_banner = root["children"][1]
        exp_when_box = exp_banner["children"][0]
        self.assertEqual(exp_when_box["_w"], 80)  # max(64, 80) instead of 64 + 6 + 80 = 150
        self.assertEqual(exp_when_box["children"][0]["_x"], exp_when_box["children"][1]["_x"])
        self.assertNotEqual(exp_banner["children"][1]["_x"], exp_banner["children"][2]["_x"])

    def test_citu_feedback_and_efficiency_roadmap_upgrades(self) -> None:
        # 1. visible:false / hidden:true + paragraph set-text + cross-panel @panel/state/widget + mobile macros + device preset
        spec = {
            "language": "rp/1",
            "target": 9,
            "domain": "mobile",
            "device": "iphone-17",
            "pages": [
                {
                    "id": "home",
                    "name": "词途首页",
                    "root": {
                        "column": "root",
                        "w": 402,
                        "h": 874,
                        "padding": 16,
                        "gap": 12,
                        "children": [
                            {
                                "type": "nav-bar",
                                "id": "topNav",
                                "title": "今日复习",
                                "backText": "返回",
                                "backPage": "home",
                                "rightText": "设置",
                            },
                            {
                                "type": "progress-bar",
                                "id": "studyProg",
                                "value": 45,
                                "max": 100,
                                "label": "学习进度 45%",
                            },
                            {
                                "paragraph": "meaningPara",
                                "name": "释义段落",
                                "text": "初始释义内容",
                                "w": 370,
                                "h": 48,
                            },
                            {
                                "panel": "cardDeck",
                                "name": "卡片面板",
                                "w": 370,
                                "h": 140,
                                "states": [
                                    {
                                        "id": "front",
                                        "name": "正面",
                                        "root": {
                                            "column": "frontRoot",
                                            "w": 370,
                                            "h": 140,
                                            "padding": 12,
                                            "gap": 8,
                                            "children": [
                                                {
                                                    "label": "wordTitle",
                                                    "name": "单词标题",
                                                    "text": "serendipity",
                                                    "w": 300,
                                                    "h": 28,
                                                },
                                                {
                                                    "button": "flipBtn",
                                                    "name": "翻面按钮",
                                                    "text": "查看背面",
                                                    "w": 120,
                                                    "h": 36,
                                                    "onClick": [
                                                        {"set": {"@cardDeck/back/backNote": "已翻开释义", "@meaningPara": "意外发现珍奇事物的本领"}},
                                                        {"show": "@toastOverlay"},
                                                    ],
                                                },
                                            ],
                                        },
                                    },
                                    {
                                        "id": "back",
                                        "name": "背面",
                                        "root": {
                                            "column": "backRoot",
                                            "w": 370,
                                            "h": 140,
                                            "padding": 12,
                                            "gap": 8,
                                            "children": [
                                                {
                                                    "paragraph": "backNote",
                                                    "name": "背面说明",
                                                    "text": "待揭晓",
                                                    "w": 300,
                                                    "h": 48,
                                                }
                                            ],
                                        },
                                    },
                                ],
                            },
                            {
                                "box": "toastOverlay",
                                "name": "打卡浮层",
                                "x": 24,
                                "y": 180,
                                "w": 320,
                                "h": 80,
                                "visible": False,
                                "fill": "#1E293B",
                                "children": [
                                    {
                                        "label": "toastMsg",
                                        "name": "浮层文案",
                                        "text": "已记录学习状态",
                                        "w": 260,
                                        "h": 28,
                                        "color": "#FFFFFF",
                                    }
                                ],
                            },
                            {
                                "type": "tab-bar",
                                "id": "bottomTabs",
                                "active": "home",
                                "items": [
                                    {"id": "home", "label": "词库", "icon": "📘", "page": "home"},
                                    {"id": "review", "label": "复习", "icon": "🎯", "page": "home"},
                                ],
                            },
                        ],
                    },
                }
            ],
        }
        lowered, ir = compile_language(spec)
        page0 = lowered["pages"][0]
        self.assertEqual(page0["canvas"], {"w": 402, "h": 874})
        self.assertEqual(page0["device"], "iphone-17")
        # Initial invisibility belongs to the editable widget, not synthetic OnLoad actions.
        toast = next(node for node in page0["root"]["children"] if node.get("name") == "grp-toastOverlay")
        self.assertIs(toast.get("hidden"), True)
        self.assertIs(toast.get("visible"), False)
        onload_events = [
            ev
            for ix in page0.get("interactions", [])
            for ev in ix.get("events", [])
            if ev.get("event") == "OnLoad"
        ]
        self.assertFalse(any(
            act.get("type") == "hide" and "toastOverlay" in str(act.get("target"))
            for ev in onload_events
            for case in ev.get("cases", [])
            for act in case.get("actions", [])
        ))
        # Check ReferenceRuntime respects visible: False and paragraph set-text + cross-panel set-text
        rt = ReferenceRuntime((lowered, ir))
        toast_name = rt.resolve_trigger_name("toastOverlay")
        meaning_name = rt.resolve_trigger_name("meaningPara")
        back_name = rt.resolve_trigger_name("backNote")
        self.assertFalse(rt.widgets[toast_name]["visible"])
        rt.trigger("flipBtn", "click")
        self.assertTrue(rt.widgets[toast_name]["visible"])
        self.assertEqual(rt.widgets[meaning_name]["text"], "意外发现珍奇事物的本领")
        self.assertEqual(rt.widgets[back_name]["text"], "已翻开释义")

        # Check audit_prototype does not report false overlap for visible: False overlay
        import proto
        theme = proto.THEMES["enterprise-light"]
        root = proto.expand_declarative_tree(page0["root"], prefix="home")
        proto.ensure_unique_names(root, scope_prefix="home")
        proto.measure_node(root, available_w=402)
        proto.layout_node(root, 0, 0, 402, 874)
        emitted = proto.emit_tree_to_axvg(root, theme, include_dynamic_panel_placeholders=True)
        audit = proto.audit_prototype(root, emitted, page0, strict_audit=False)
        self.assertTrue(audit["gates"]["no_box_overlap"], audit["failures"])
        self.assertTrue(audit["gates"]["no_text_overlap"], audit["failures"])

        # 2. Diagnostic quality: E_NODE_TYPE before E_PROPERTY / E_IDENTIFIER, no internal _-prefixed suggestions, cross-scope hint
        with self.assertRaises(LanguageError) as ctx_type:
            compile_language({
                "language": "rp/1", "target": 9,
                "pages": [{"id": "p1", "root": {"column": "root", "w": 400, "h": 400, "children": [
                    {"type": "rect", "id": "bad-id-1", "bogusProp": 123}
                ]}}],
            })
        self.assertEqual(ctx_type.exception.diagnostic["code"], "E_NODE_TYPE")

        with self.assertRaises(LanguageError) as ctx_prop:
            compile_language({
                "language": "rp/1", "target": 9,
                "pages": [{"id": "p1", "root": {"column": "root", "w": 400, "h": 400, "children": [
                    {"label": "lbl", "text": "hi", "w": 100, "h": 28, "extraField": 1}
                ]}}],
            })
        self.assertEqual(ctx_prop.exception.diagnostic["code"], "E_PROPERTY")
        self.assertNotIn("_", ctx_prop.exception.diagnostic["message"])

        with self.assertRaises(LanguageError) as ctx_ref:
            compile_language({
                "language": "rp/1", "target": 9,
                "pages": [{"id": "p1", "root": {"column": "root", "w": 400, "h": 400, "children": [
                    {"panel": "pnl", "w": 200, "h": 100, "states": [
                        {"id": "s1", "root": {"column": "s1Root", "w": 200, "h": 100, "children": [
                            {"label": "nestedTarget", "text": "in panel", "w": 120, "h": 28}
                        ]}}
                    ]},
                    {"button": "btn", "text": "go", "w": 100, "h": 36, "onClick": [
                        {"type": "set-text", "target": "nestedTarget", "value": "updated"}
                    ]},
                ]}}],
            })
        self.assertEqual(ctx_ref.exception.diagnostic["code"], "E_REFERENCE")
        self.assertIn("pnl.s1.nestedTarget", ctx_ref.exception.diagnostic["message"])

    def progress_runtime(self, value, *, variables=None, actions=None, next_page=False, percent=False):
        controls = [{"button": "update", "text": "更新", "onClick": actions or {"set": {"$done": 3}}}]
        bar = {"type": "progress-bar", "id": "progress", "value": value, "max": 10, "w": 320}
        if percent:
            bar["percent"] = bar.pop("value")
        spec = {"language": "rp/1", "target": 9,
                "variables": variables or {"done": {"type": "number", "value": 2}},
                "pages": [{"id": "home", "root": {"column": "root", "children": controls + ([] if next_page else [bar])}}]}
        if next_page:
            spec["pages"][0]["root"]["children"][0]["onClick"] = [{"set": {"$done": 3}}, {"goto": "result"}]
            spec["pages"][0]["root"]["children"].append({"button": "clear", "text": "清零",
                "onClick": [{"set": {"$done": 0}}, {"goto": "result"}]})
            spec["pages"].append({"id": "result", "root": {"column": "root", "children": [bar,
                {"button": "back", "text": "返回", "onClick": {"goto": "home"}}]}})
        return ReferenceRuntime(compile_language(spec))

    def test_progress_refreshes_on_page_entry(self):
        rt = self.progress_runtime({"variable": "done"}, next_page=True)
        rt.trigger("update", "click")
        self.assertEqual(rt.current_page, "result")
        self.assertEqual(rt.panels[rt.resolve_trigger_name("progress_fill")]["current"], "s30")
        rt.trigger("back", "click")
        rt.trigger("clear", "click")
        self.assertEqual(rt.panels[rt.resolve_trigger_name("progress_fill")]["current"], "s0")

    def test_progress_refresh_uses_complete_expression_and_all_dependencies(self):
        rt = self.progress_runtime(
            {"op": "+", "left": {"variable": "done"}, "right": {"variable": "bonus"}},
            variables={"done": {"type": "number", "value": 2}, "bonus": {"type": "number", "value": 1}},
            actions={"set": {"$bonus": 2}})
        name = rt.resolve_trigger_name("progress_fill")
        self.assertEqual(rt.panels[name]["current"], "s30")
        rt.trigger("update", "click")
        self.assertEqual(rt.panels[name]["current"], "s40")

    def test_progress_text_variable_refresh_converts_to_number(self):
        for percent, initial, updated in [(False, "2", "3"), (True, "20", "30")]:
            with self.subTest(percent=percent):
                rt = self.progress_runtime("$done", percent=percent,
                    variables={"done": {"type": "text", "value": initial}},
                    actions={"set": {"$done": updated}})
                rt.trigger("update", "click")
                self.assertEqual(rt.panels[rt.resolve_trigger_name("progress_fill")]["current"], "s30")

    def test_progress_compilations_are_isolated(self):
        first = self.progress_runtime("$done")
        again = self.progress_runtime("$done")
        self.assertEqual(first.pages_by_slug, again.pages_by_slug)
        rt = self.progress_runtime({"variable": "other"},
                                   variables={"other": {"type": "number", "value": 2}},
                                   actions={"set": {"$other": 3}})
        rt.trigger("update", "click")
        self.assertEqual(rt.panels[rt.resolve_trigger_name("progress_fill")]["current"], "s30")

    def test_retest_round2_phone_shell_progress_var_and_multiline_paragraph(self):
        import proto
        spec = {
            "language": "rp/1",
            "target": 9,
            "variables": {"done": "20"},
            "pages": [{
                "id": "home",
                "name": "今日",
                "device": "iphone-17",
                "root": {
                    "type": "phone-shell",
                    "id": "shell",
                    "title": "知序 · 考研复习",
                    "time": "10:23",
                    "statusRight": "Wi-Fi",
                    "darkIsland": False,
                    "showHomeIndicator": False,
                    "children": [
                        {"type": "nav-bar", "id": "nav", "title": "导航标题", "backText": "返回", "onBack": {"set": {"@meaning": "已返回"}}},
                        {"type": "progress-bar", "id": "prog", "label": "今日进度", "value": {"variable": "done"}},
                        {"paragraph": "meaning", "text": "旧段落第一行。\n旧段落第二行。\n旧段落第三行。", "w": 354, "h": 96, "fontSize": 16},
                        {"button": "btnUpdate", "text": "替换整段", "w": 354, "h": 44, "onClick": {"set": {"@meaning": "新段落只有这一行。"}}},
                    ],
                },
            }],
        }
        lowered, ir = compile_language(spec)
        page0 = lowered["pages"][0]
        theme = proto.THEMES["enterprise-light"]
        root = proto.expand_declarative_tree(page0["root"], prefix="home")
        proto.ensure_unique_names(root, scope_prefix="home")
        proto.measure_node(root, available_w=402)
        proto.layout_node(root, 0, 0, 402, 874)
        emitted = proto.emit_tree_to_axvg(root, theme, include_dynamic_panel_placeholders=True)
        emitted = proto.compose_device_shell(emitted, "home", shell_name="iphone-17")
        children = emitted["flatChildren"]
        meaning_items = [it for it in children if "meaning" in str(it.get("name", ""))]
        self.assertEqual(len(meaning_items), 1)
        self.assertEqual(meaning_items[0]["kind"], "text")
        self.assertTrue(meaning_items[0].get("wrap"))
        self.assertIn("旧段落第三行。", meaning_items[0]["text"])
        island_items = [it for it in children if "dynamic-island" in str(it.get("name", ""))]
        home_ind_items = [it for it in children if "home-indicator" in str(it.get("name", ""))]
        self.assertEqual(len(island_items), 0)
        self.assertEqual(len(home_ind_items), 0)
        prog_bar = [it for it in children if "prog_fill" in str(it.get("name", ""))]
        self.assertEqual(len(prog_bar), 1)
        self.assertGreater(prog_bar[0]["w"], 50)

    def test_spatial_panel_state_isover_and_bounded_move_contracts(self):
        from rp_language_cli import read_source
        spec = read_source(ROOT / "examples/rp-language/carousel-slider-captcha.rp1")
        lowered, ir = compile_language(spec)
        self.assertEqual(ir["irVersion"], 2)
        self.assertGreater(len(lowered["pages"][0]["interactions"]), 0)

        # Negative validation checks for new move, bounds, and spatial accessors
        bad = sugar_fixture()
        root_children = bad["pages"][0]["root"]["children"]
        root_children[2]["onClick"] = [{"type": "set-text", "target": "status", "text": "=@apply.state"}]
        self.reject(bad, "E_TARGET_TYPE")

        bad = sugar_fixture()
        bad["pages"][0]["root"]["children"][2]["onClick"] = [{"type": "move", "target": "receipt", "mode": "locationBeforeDrag", "bounds": {"left": 0}}]
        self.reject(bad, "E_ACTION")

        bad = sugar_fixture()
        bad["pages"][0]["root"]["children"][2]["onClick"] = [{"type": "move", "target": "receipt", "mode": "drag-x", "x": 10}]
        self.reject(bad, "E_ACTION")

        bad = sugar_fixture()
        bad["pages"][0]["root"]["children"][2]["onClick"] = [{"type": "move", "target": "receipt", "mode": "withThis"}]
        self.reject(bad, "E_EVENT_TARGET")

        bad = sugar_fixture()
        bad["pages"][0]["root"]["children"][2]["onClick"] = [{"type": "move", "target": "receipt", "mode": "location", "x": 10, "bounds": {}}]
        self.reject(bad, "E_ACTION")

    def test_indented_dsl_macros_verify_and_decompile_spatial(self):
        from rp_dsl import dsl_to_spec, spec_to_dsl
        from rp_decompile import _normalize_lifted_expr, _lift_human_action_ex
        # 1) Indented zero-JSON events, carousel + slider-captcha macros, and top-level verify:
        dsl_text = "\n".join([
            'rp/1 target=9 name="宏与缩进DSL测试" domain=web theme=enterprise-light',
            'page #home name="首页" canvas=[440,600]',
            '  box #root [440x600] layout=stack fill=#FFFFFF',
            '    carousel #auto_banner [400x160] x=20 y=20 slides=["s1","s2","s3"] interval=2500 indicator=true',
            '    slider-captcha #puzzle [360x240] x=20 y=210 targetX=200 tolerance=2',
            '    button #btn_pos x=20 y=460 w=120 h=36 text="检测"',
            '      +onClick:',
            '        if isOver(@puzzle_piece, @puzzle_target):',
            '          set puzzle_status = "已到位"',
            '        else:',
            '          move puzzle_piece to x=20 y=256 duration=0',
            'verify:',
            '  expect #auto_banner_panel panelState=s1',
            '  drag #puzzle_thumb dx=200 dy=0',
            '  expect #puzzle_status text="验证成功"',
        ])
        parsed = dsl_to_spec(dsl_text)
        self.assertEqual(len(parsed.get("verify", [])), 3)
        roundtrip_dsl = spec_to_dsl(parsed)
        self.assertIn("verify:", roundtrip_dsl)
        reparsed = dsl_to_spec(roundtrip_dsl)
        self.assertEqual(reparsed["verify"], parsed["verify"])
        lowered, ir = compile_language(parsed)
        self.assertEqual(ir["irVersion"], 2)
        self.assertTrue(len(lowered["pages"][0].get("interactions", [])) >= 1)

        # Negative validation for carousel macro missing or single slide
        bad_dsl = '\n'.join([
            'rp/1 target=9 name="坏轮播"',
            'page #home name="首页"',
            '  box #root [400x300] layout=stack',
            '    carousel #c1 [300x120] interval=2000',
        ])
        self.reject(dsl_to_spec(bad_dsl), "E_TYPE")
        bad_dsl2 = '\n'.join([
            'rp/1 target=9 name="单张轮播"',
            'page #home name="首页"',
            '  box #root [400x300] layout=stack',
            '    carousel #c1 [300x120] slides=["only_one"]',
        ])
        self.reject(dsl_to_spec(bad_dsl2), "E_PROPERTY_REQUIRED")

        # 2) Decompile lifting: unwrap coercions & lift bounded move + axis expressions
        name_map = {"thumb-aaaa1111": "thumb", "track-bbbb2222": "track", "banner-cccc3333": "banner", "slot-dddd4444": "slot"}
        norm_expr, err = _normalize_lifted_expr(
            "[[((IsOver(@thumb-aaaa1111, @slot-dddd4444)).toString().toLowerCase()=='true')]]",
            name_map,
        )
        self.assertIsNone(err)
        self.assertEqual(norm_expr, "=isOver(@thumb, @slot)")
        lifted_move, merr = _lift_human_action_ex({
            "type": "move",
            "human": "跟随水平拖动 thumb-aaaa1111（0ms，有边界限制）",
            "rp1": {
                "type": "move",
                "target": "thumb-aaaa1111",
                "mode": "drag-x",
                "bounds": {
                    "left": "[[((@track-bbbb2222.left)*1)]]",
                    "right": "[[((@track-bbbb2222.right)*1)]]",
                },
            },
        }, name_map)
        self.assertIsNone(merr)
        self.assertEqual(lifted_move["target"], "thumb")
        self.assertEqual(lifted_move["bounds"]["left"], "=@track.left")
        self.assertEqual(lifted_move["bounds"]["right"], "=@track.right")

        lifted_loc, lerr = _lift_human_action_ex({
            "type": "set-position",
            "human": "移动到 thumb-aaaa1111 x=[[@slot-dddd4444.x]] y=200（0ms）",
            "rp1": {"type": "move", "target": "thumb-aaaa1111", "mode": "location", "x": "[[((@slot-dddd4444.x)*1)]]", "y": 200},
        }, name_map)
        self.assertIsNone(lerr)
        self.assertEqual(lifted_loc["x"], "=@slot.x")
        self.assertEqual(lifted_loc["y"], 200)

    def test_set_panel_state_shorthand_with_to_and_current(self):
        from rp_dsl import dsl_to_spec
        dsl = "\n".join([
            'rp/1 target=9 name="PanelShorthand"',
            'page #home name="首页"',
            '  box #root [360x400] layout=column gap=12 padding=16',
            '    panel #dp [320x120]',
            '      state #s1',
            '        label #l1 [200x28] "态一"',
            '      state #s2',
            '        label #l2 [200x28] "态二"',
            '    button #b1 [140x40] "停止"',
            '      +onClick:',
            '        setPanelState dp to current',
            '    button #b2 [140x40] "切态二"',
            '      +onClick:',
            '        setPanelState dp to s2',
        ])
        parsed = dsl_to_spec(dsl)
        lowered, _ = compile_language(parsed)
        self.assertEqual(len(lowered["pages"]), 1)
        buttons = parsed["pages"][0]["root"]["children"]
        self.assertEqual(buttons[1]["onClick"], [{"type": "set-panel-state", "target": "dp", "mode": "current"}])
        self.assertEqual(buttons[2]["onClick"], [{"type": "set-panel-state", "target": "dp", "state": "s2"}])
        actions = [
            act
            for ix in lowered["pages"][0].get("interactions", [])
            for ev in ix.get("events", [])
            for case in ev.get("cases", [])
            for act in case.get("actions", [])
        ]
        self.assertEqual(len(actions), 2)
        self.assertEqual(actions[0]["stateMode"], "current")
        self.assertEqual(actions[1]["state"], "s2")

    def test_textarea_and_multiline_input(self):
        from rp_dsl import dsl_to_spec
        dsl = "\n".join([
            'rp/1 target=9 name="TextareaSupport"',
            'page #home name="首页"',
            '  box #root [360x500] layout=column gap=12 padding=16',
            '    textarea #ta1 [320x96] value="初始" placeholder="输入说明" fill="#FFFFFF" stroke="#CBD5E1" radius=6',
            '      +onChange:',
            '        set preview = "输入=${@ta1}"',
            '    input #ta2 [320x96] multiline=true value="二号"',
            '    label #preview [320x28] "初始预览"',
            '    button #btn_reset [160x40] "写入多行"',
            '      +onClick:',
            '        set ta1 = "第一行"',
        ])
        parsed = dsl_to_spec(dsl)
        lowered, ir = compile_language(parsed)
        syms = {s["id"]: s for s in ir["symbols"]}
        self.assertEqual(syms["home/ta1"]["kind"], "textarea")
        self.assertEqual(syms["home/ta2"]["kind"], "textarea")
        self.assertEqual(lowered["pages"][0]["root"]["children"][0]["type"], "textarea")
        self.assertEqual(lowered["pages"][0]["root"]["children"][1]["type"], "textarea")

        rt = ReferenceRuntime((lowered, ir))
        rt.set_input("home/ta1", "第一行\n第二行")
        self.assertEqual(rt.snapshot()["widgets"][syms["home/preview"]["name"]]["text"], "输入=第一行\n第二行")
        rt.trigger("home/btn_reset", "click")
        self.assertEqual(rt.snapshot()["widgets"][syms["home/ta1"]["name"]]["text"], "第一行")

        bad_dsl = "\n".join([
            'rp/1 target=9 name="BadMultilineMaxLen"',
            'page #home name="首页"',
            '  box #root [360x300] layout=column gap=12 padding=16',
            '    input #bad [300x80] multiline=true maxLength=10',
        ])
        with self.assertRaises(LanguageError) as ctx:
            compile_language(dsl_to_spec(bad_dsl))
        self.assertEqual(ctx.exception.diagnostic["code"], "E_PROPERTY")

    def test_nested_if_elif_else_desugaring(self):
        from rp_dsl import dsl_to_spec
        dsl = "\n".join([
            'rp/1 target=9 name="NestedIf"',
            'var a: number = 1',
            'var b: number = 0',
            'var c: number = 0',
            'page #home name="首页"',
            '  box #root [360x400] layout=column gap=12 padding=16',
            '    label #out [320x28] "未触发"',
            '    button #eval_complete [160x40] "完整三层"',
            '      +onClick:',
            '        if var.a == 1',
            '          if var.b == 1',
            '            if var.c == 1',
            '              set out = "a1b1c1"',
            '            else',
            '              set out = "a1b1c0"',
            '          elif var.b == 2',
            '            set out = "a1b2"',
            '          else',
            '            set out = "a1b0"',
            '        else',
            '          if var.c == 1',
            '            set out = "a0c1"',
            '          else',
            '            set out = "a0c0"',
            '    button #eval_incomplete [160x40] "不完整内层"',
            '      +onClick:',
            '        if var.a == 1',
            '          if var.b == 1',
            '            set out = "inc_a1b1"',
            '        elif var.c == 1',
            '          set out = "inc_notA_c1"',
            '        else',
            '          set out = "inc_else"',
        ])
        parsed = dsl_to_spec(dsl)
        lowered, ir = compile_language(parsed)
        out_name = next(s["name"] for s in ir["symbols"] if s["id"] == "home/out")

        def run_combo(btn_id, a_val, b_val, c_val):
            rt = ReferenceRuntime((lowered, ir))
            rt.variables["a"] = a_val
            rt.variables["b"] = b_val
            rt.variables["c"] = c_val
            rt.trigger(btn_id, "click")
            return rt.snapshot()["widgets"][out_name]["text"]

        self.assertEqual(run_combo("home/eval_complete", 1, 1, 1), "a1b1c1")
        self.assertEqual(run_combo("home/eval_complete", 1, 1, 0), "a1b1c0")
        self.assertEqual(run_combo("home/eval_complete", 1, 2, 0), "a1b2")
        self.assertEqual(run_combo("home/eval_complete", 1, 0, 1), "a1b0")
        self.assertEqual(run_combo("home/eval_complete", 0, 1, 1), "a0c1")
        self.assertEqual(run_combo("home/eval_complete", 0, 1, 0), "a0c0")

        # Incomplete inner if: a==1 && b==0 must NOT fall into elif or outer else
        self.assertEqual(run_combo("home/eval_incomplete", 1, 1, 0), "inc_a1b1")
        self.assertEqual(run_combo("home/eval_incomplete", 1, 0, 1), "未触发")
        self.assertEqual(run_combo("home/eval_incomplete", 1, 0, 0), "未触发")
        self.assertEqual(run_combo("home/eval_incomplete", 0, 0, 1), "inc_notA_c1")
        self.assertEqual(run_combo("home/eval_incomplete", 0, 0, 0), "inc_else")

        # Tier 2: mixed prelude action + if/elif/else + sequential if + trailing action + optional ':'
        # Compiles to native IsNewIfGroup groups with ZERO extra variables and ZERO hidden widgets.
        mixed_dsl = "\n".join([
            'rp/1 target=9 name="MixedControlFlow"',
            'var n: number = 0',
            'var badge: text = "none"',
            'var clicks: number = 0',
            'page #home name="首页"',
            '  box #root [360x400] layout=column gap=12 padding=16',
            '    label #out [320x28] "init"',
            '    label #vip [320x28] "普通"',
            '    button #btn_step [160x40] "加一"',
            '      +onClick:',
            '        set $n = var.n + 1',
            '        if var.n >= 2:',
            '          set out = "达标"',
            '        else:',
            '          set out = "未达标"',
            '        if var.n >= 3:',
            '          set $badge = "VIP"',
            '          set vip = "VIP"',
            '        set $clicks = var.clicks + 1',
        ])
        mixed_spec = dsl_to_spec(mixed_dsl)
        mixed_lowered, mixed_ir = compile_language(mixed_spec)
        self.assertEqual(set(mixed_ir["variables"].keys()), {"n", "badge", "clicks"})
        btn_ix = next(ix for ix in mixed_ir["pages"][0]["interactions"] if ix["trigger"].startswith("btn-btn_step"))
        click_cases = btn_ix["events"][0]["cases"]
        self.assertTrue(len(click_cases) >= 4)
        self.assertTrue(click_cases[0]["isNewIfGroup"])
        self.assertTrue(click_cases[1]["isNewIfGroup"])
        self.assertFalse(click_cases[2]["isNewIfGroup"])
        self.assertTrue(click_cases[3]["isNewIfGroup"])

        mixed_out = next(s["name"] for s in mixed_ir["symbols"] if s["id"] == "home/out")
        mixed_vip = next(s["name"] for s in mixed_ir["symbols"] if s["id"] == "home/vip")
        rt_mix = ReferenceRuntime((mixed_lowered, mixed_ir))
        rt_mix.trigger("home/btn_step", "click")
        self.assertEqual(rt_mix.variables["n"], 1)
        self.assertEqual(rt_mix.variables["clicks"], 1)
        self.assertEqual(rt_mix.snapshot()["widgets"][mixed_out]["text"], "未达标")
        self.assertEqual(rt_mix.snapshot()["widgets"][mixed_vip]["text"], "普通")
        rt_mix.trigger("home/btn_step", "click")
        self.assertEqual(rt_mix.variables["n"], 2)
        self.assertEqual(rt_mix.snapshot()["widgets"][mixed_out]["text"], "达标")
        self.assertEqual(rt_mix.snapshot()["widgets"][mixed_vip]["text"], "普通")
        rt_mix.trigger("home/btn_step", "click")
        self.assertEqual(rt_mix.variables["n"], 3)
        self.assertEqual(rt_mix.variables["clicks"], 3)
        self.assertEqual(rt_mix.variables["badge"], "VIP")
        self.assertEqual(rt_mix.snapshot()["widgets"][mixed_vip]["text"], "VIP")

        # Tier 3: inside branch, prelude action mutates variable tested by outer condition + nested if/else + tail
        tier3_dsl = "\n".join([
            'rp/1 target=9 name="BranchMutationSafety"',
            'var a: number = 2',
            'var done: number = 0',
            'page #home name="首页"',
            '  box #root [360x400] layout=column gap=12 padding=16',
            '    label #out [320x28] "init"',
            '    button #btn_dec [160x40] "扣减"',
            '      +onClick:',
            '        if var.a > 0:',
            '          set $a = var.a - 1',
            '          if var.a == 0:',
            '            set out = "归零"',
            '          else:',
            '            set out = "剩余"',
            '          set $done = 1',
            '        else:',
            '          set $done = -1',
            '          set out = "本来0"',
        ])
        t3_lowered, t3_ir = compile_language(dsl_to_spec(tier3_dsl))
        t3_out = next(s["name"] for s in t3_ir["symbols"] if s["id"] == "home/out")
        rt_t3 = ReferenceRuntime((t3_lowered, t3_ir))
        rt_t3.trigger("home/btn_dec", "click")
        self.assertEqual(rt_t3.variables["a"], 1)
        self.assertEqual(rt_t3.variables["done"], 1)
        self.assertEqual(rt_t3.snapshot()["widgets"][t3_out]["text"], "剩余")
        rt_t3.trigger("home/btn_dec", "click")
        self.assertEqual(rt_t3.variables["a"], 0)
        self.assertEqual(rt_t3.variables["done"], 1)
        self.assertEqual(rt_t3.snapshot()["widgets"][t3_out]["text"], "归零")
        rt_t3.trigger("home/btn_dec", "click")
        self.assertEqual(rt_t3.variables["a"], 0)
        self.assertEqual(rt_t3.variables["done"], -1)
        self.assertEqual(rt_t3.snapshot()["widgets"][t3_out]["text"], "本来0")

        # Tier 4: wait before conditional -> hoisted continuation label + raise-event
        tier4_dsl = "\n".join([
            'rp/1 target=9 name="WaitContinuation"',
            'var ok: number = 1',
            'page #home name="首页"',
            '  box #root [360x400] layout=column gap=12 padding=16',
            '    label #out [320x28] "idle"',
            '    button #btn_run [160x40] "执行"',
            '      +onClick:',
            '        set out = "loading"',
            '        wait 300ms',
            '        if var.ok == 1:',
            '          set out = "done"',
            '        else:',
            '          set out = "fail"',
        ])
        t4_lowered, t4_ir = compile_language(dsl_to_spec(tier4_dsl))
        self.assertTrue(any(
            act.get("type") == "raise-event"
            for ix in t4_ir["pages"][0]["interactions"]
            for ev in ix["events"]
            for c in ev["cases"]
            for act in c["actions"]
        ))
        t4_out = next(s["name"] for s in t4_ir["symbols"] if s["id"] == "home/out")
        rt_t4 = ReferenceRuntime((t4_lowered, t4_ir))
        rt_t4.trigger("home/btn_run", "click")
        self.assertEqual(rt_t4.snapshot()["widgets"][t4_out]["text"], "done")
        rt_t4.variables["ok"] = 0
        rt_t4.trigger("home/btn_run", "click")
        self.assertEqual(rt_t4.snapshot()["widgets"][t4_out]["text"], "fail")

        # JSON AST direct authoring: mixed action + cases + trailing action validates against schema too
        from jsonschema import Draft202012Validator
        from rp_schema import language_schema
        json_mixed = {
            "language": "rp/1",
            "target": 9,
            "name": "JsonMixed",
            "variables": {"n": {"type": "number", "value": 0}},
            "pages": [{
                "id": "home",
                "name": "首页",
                "root": {
                    "type": "box",
                    "id": "root",
                    "layout": "column",
                    "w": 360,
                    "h": 300,
                    "children": [
                        {"type": "label", "id": "out", "text": "init", "w": 300, "h": 28},
                        {"type": "button", "id": "b", "text": "Go", "w": 160, "h": 40, "on": {"click": [
                            {"set": {"$n": "=var.n + 1"}},
                            {"cases": [
                                {"when": "=var.n >= 2", "actions": [{"type": "set-text", "target": "out", "text": "high"}]},
                                {"else": True, "actions": [{"type": "set-text", "target": "out", "text": "low"}]},
                            ]},
                        ]}},
                    ],
                },
            }],
        }
        Draft202012Validator(language_schema()).validate(json_mixed)
        jm_lowered, jm_ir = compile_language(json_mixed)
        jm_out = next(s["name"] for s in jm_ir["symbols"] if s["id"] == "home/out")
        rt_jm = ReferenceRuntime((jm_lowered, jm_ir))
        rt_jm.trigger("home/b", "click")
        self.assertEqual(rt_jm.snapshot()["widgets"][jm_out]["text"], "low")
        rt_jm.trigger("home/b", "click")
        self.assertEqual(rt_jm.snapshot()["widgets"][jm_out]["text"], "high")


if __name__ == "__main__":
    unittest.main(verbosity=2)
