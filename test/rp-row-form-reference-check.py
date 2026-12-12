"""Native-form row references: stable identity, scope and refresh parity."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from rp_language import LanguageError, ReferenceRuntime, explore_state_space, simulate_spec


def action(target, text):
    return {"type": "set-text", "target": target, "text": text}


def control(kind, id_, **props):
    return {"type": kind, "id": id_, **props}


def button(id_, actions):
    return control("button", id_, text=id_, onClick=actions)


def spec():
    return {
        "language": "rp/1", "target": 9, "domain": "web",
        "models": {"Row": {"id": "text", "name": "text"}},
        "datasets": {"rows": {"model": "Row", "rows": [
            {"id": "a", "name": "Alpha"}, {"id": "b", "name": "Beta"}]}},
        "pages": [{"id": "p", "canvas": [800, 560], "root": {
            "type": "column", "id": "root", "children": [
                control("input", "outside", value="regular", onChange=[action("regular_result", "=@outside.value")]),
                control("label", "regular_result", text="untouched"),
                control("radio", "outside_radio", text="not a row", group="choice", checked=True),
                control("repeater", "rep", dataset="rows", key="id", rowHeight=120, w=640, h=240,
                    template=control("box", "entry", layout="stack", children=[
                        control("label", "whose", text="=item.id", w=90, h=28),
                        control("label", "status", text="=item.name", w=260, h=28),
                        control("checkbox", "mark", text="Mark", checked=False,
                            onChange=[action("status", '=concat(item.id, ":", text(@mark.checked))')]),
                        control("radio", "choice_a", group="choice", checked=True, text="A",
                            onChange=[action("radio_feedback", '=concat(item.id, ":", text(@choice_a.checked))')]),
                        control("radio", "choice_b", group="choice", checked=False, text="B"),
                        control("label", "radio_feedback", text="=item.id", w=90, h=28),
                        control("input", "name", value="=item.name", maxLength=20,
                            onChange=[action("status", '=@name.value')]),
                        control("input", "frozen", value="keep", readOnly=True),
                        control("textarea", "notes", value="initial"),
                        control("combobox", "pick", options=["A", "B"], selectedIndex=0,
                            onChange=[action("status", '=concat(item.id, ":", @pick.value)')]),
                        control("listbox", "many", options=["A", "B", "C"], multiple=True, selectedIndices=[0, 2]),
                        button("block", [{"type": "disable", "target": "name"}, {"type": "hide", "target": "status"}]),
                        button("save", [{"type": "data-update", "target": "rep",
                            "where": "=item.id == caller.id", "set": {"name": "=@name.value"}}]),
                    ])),
                button("descending", [{"type": "data-sort", "target": "rep", "column": "id", "direction": "descending"}]),
                button("second", [{"type": "data-filter", "target": "rep", "name": "second", "where": '=item.id == "b"'}]),
                button("all", [{"type": "data-clear-filter", "target": "rep"}]),
            ]}}]}


class FormScopeTests(unittest.TestCase):
    def setUp(self):
        self.r = ReferenceRuntime(spec())

    def row(self, n, id_):
        return self.r.read_widget_state("p/rep/item/" + id_, n)

    def test_ambiguous_and_conflicting_addressing_fails_before_changes(self):
        before = self.r.execution_state()
        for fn in (lambda: self.r.trigger("p/rep/item/mark"), lambda: self.r.set_input("name", "x")):
            with self.assertRaises(LanguageError) as error:
                fn()
            self.assertEqual(error.exception.diagnostic["code"], "E_ROW_AMBIGUOUS")
        with self.assertRaises(LanguageError) as error:
            self.r.set_input("rep[1]/name", "x", row_index=0)
        self.assertEqual(error.exception.diagnostic["code"], "E_ROW_SCOPE")
        self.assertEqual(self.r.execution_state(), before)

    def test_inputs_controls_widget_reads_and_writes_stay_local(self):
        self.assertEqual(self.row(0, "name")["text"], "Alpha")
        self.assertEqual(self.row(1, "name")["text"], "Beta")
        self.r.trigger("p/rep/item[1]/mark")
        self.assertTrue(self.row(1, "mark")["checked"])
        self.assertFalse(self.row(0, "mark")["checked"])
        self.assertEqual(self.row(1, "status")["text"], "b:true")
        self.assertEqual(self.row(0, "status")["text"], "Alpha")
        self.r.set_input("name", "Changed", row_index=1)
        self.assertEqual(self.row(1, "status")["text"], "Changed")
        self.assertEqual(self.row(0, "name")["text"], "Alpha")
        self.r.set_input("notes[1]", "first\nsecond")
        self.assertEqual(self.row(1, "notes")["text"], "first\nsecond")
        self.assertEqual(self.row(0, "notes")["text"], "initial")
        self.r.set_input("frozen[1]", "not permitted")
        self.assertEqual(self.row(1, "frozen")["text"], "keep")
        self.r.set_input("pick[1]", "B")
        self.assertEqual(self.row(1, "status")["text"], "b:B")
        self.assertEqual(self.row(0, "pick")["selectedIndices"], [0])
        self.r.set_input("many[1]", ["B", "C"])
        self.assertEqual(self.row(1, "many")["selectedIndices"], [1, 2])
        self.assertEqual(self.row(0, "many")["selectedIndices"], [0, 2])
        self.r.trigger("block[1]")
        self.r.set_input("name[1]", "ignored")
        self.assertFalse(self.row(1, "name")["enabled"])
        self.assertFalse(self.row(1, "status")["visible"])
        self.assertEqual(self.row(1, "name")["text"], "Changed")
        self.assertTrue(self.row(0, "name")["enabled"])
        self.assertTrue(self.row(0, "status")["visible"])
        self.assertFalse(self.r.widgets[self.r.resolve_trigger_name("mark")]["checked"], "template stays immutable")

    def test_radio_group_and_peer_callbacks_per_data_row(self):
        self.r.trigger("choice_b[1]")
        self.assertTrue(self.row(0, "choice_a")["checked"])
        self.assertFalse(self.row(0, "choice_b")["checked"])
        self.assertFalse(self.row(1, "choice_a")["checked"])
        self.assertTrue(self.row(1, "choice_b")["checked"])
        self.assertEqual(self.row(1, "radio_feedback")["text"], "b:false")
        self.assertEqual(self.row(0, "radio_feedback")["text"], "a")
        self.assertTrue(self.r.read_widget_state("outside_radio")["checked"])

    def test_refresh_resets_transients_but_reorders_exact_saved_row(self):
        self.r.set_input("name[1]", "Persist B")
        self.r.trigger("save[1]")
        self.r.set_input("name[0]", "discard A")
        self.r.trigger("mark[0]")
        self.r.trigger("descending")
        self.assertEqual([self.row(i, "whose")["text"] for i in (0, 1)], ["b", "a"])
        self.assertEqual([self.row(i, "name")["text"] for i in (0, 1)], ["Persist B", "Alpha"])
        self.assertEqual([self.row(i, "mark")["checked"] for i in (0, 1)], [False, False])
        self.r.trigger("second")
        self.r.trigger("mark")  # one visible row, so the unindexed address is unambiguous
        self.assertEqual(self.row(0, "status")["text"], "b:true")
        self.r.trigger("all")
        self.assertEqual([self.row(i, "status")["text"] for i in (0, 1)], ["Persist B", "Alpha"])
        rep = self.r.repeaters[self.r.resolve_trigger_name("rep")]
        self.assertEqual(rep["visible_lineage"], [1, 0])
        self.assertEqual(rep["lineage"], [0, 1])
        self.assertEqual(rep["rows"], [{"id": "a", "name": "Alpha"}, {"id": "b", "name": "Persist B"}])

    def test_public_simulator_and_explorer_pass_the_visible_index(self):
        sim = simulate_spec(spec(), [{"input": "name", "value": "second", "rowIndex": 1},
                                     {"input": "outside", "value": "ordinary"}])
        self.assertEqual(sim["final"]["rowWidgets"]["rep"]["0"]["name"]["text"], "Alpha")
        self.assertEqual(sim["final"]["rowWidgets"]["rep"]["1"]["name"]["text"], "second")
        self.assertTrue(any(v["text"] == "ordinary" for v in sim["final"]["widgets"].values()))
        result = explore_state_space(spec(), max_depth=1, max_states=24)
        self.assertTrue(any(step.get("input", "").startswith("inp-name") and step.get("rowIndex") == 1
                            for state in result["states"] for step in state["path"]))


if __name__ == "__main__":
    unittest.main()
