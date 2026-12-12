import copy
import math
import re
from .core import CHECK_KINDS, EVENTS, FORM_KINDS, OPTION_KINDS, TEXT_INPUT_KINDS, WIDGET_GEOM_ACCESSORS, _js_mod, _now_dt, eval_builtin_function, fail, fixed_decimal
from .frontend import compile_language

class ReferenceRuntime:
    """Pure in-memory reference executor for RP/1 IR v2."""

    def __init__(self, spec_or_compiled):
        if isinstance(spec_or_compiled, tuple) and len(spec_or_compiled) == 2:
            self.lowered, self.ir = copy.deepcopy(spec_or_compiled[0]), copy.deepcopy(spec_or_compiled[1])
        else:
            self.lowered, self.ir = compile_language(spec_or_compiled)
        self.symbols_by_id = {s["id"]: s for s in self.ir["symbols"]}
        self.symbols_by_name = {s["name"]: s for s in self.ir["symbols"]}
        self.pages_by_slug = {p["slug"]: p for p in self.ir["pages"]}
        self.pages_by_name = {p["name"]: p["slug"] for p in self.ir["pages"]}
        self.variables = {k: copy.deepcopy(v["value"]) for k, v in self.ir.get("variables", {}).items()}
        self.widgets = {}
        self.row_widgets = {}
        self.panels = {}
        self.repeaters = {}
        self.focused_widget = None
        self.execution_trace = []
        self.event_depth = 0
        self.time_ms = 0
        self.closed = False
        self.panel_repeats = {}
        self.offsets = {}
        self.drag_origins = {}
        self.drag_delta = (0, 0)
        self.base_rects = {}
        self.last_move_delta = {}
        self.current_trigger = None
        self.current_row = None  # (repeater native name, dataset lineage), never a visible index
        self.focused_row = None
        for p in self.ir["pages"]:
            self._index_tree(p["root"], p["slug"], None)
        self.current_page = self.ir["pages"][0]["slug"]
        self._run_page_load(self.current_page)

    def _index_tree(self, node, page_slug, rep_name, parent=None, panel_states=(), parent_xy=(0, 0)):
        name, kind = node.get("name"), node.get("type")
        nx = node.get("x") if isinstance(node.get("x"), (int, float)) else 0
        ny = node.get("y") if isinstance(node.get("y"), (int, float)) else 0
        nw = node.get("w") if isinstance(node.get("w"), (int, float)) else 0
        nh = node.get("h") if isinstance(node.get("h"), (int, float)) else 0
        abs_x, abs_y = parent_xy[0] + nx, parent_xy[1] + ny
        if name:
            self.base_rects[name] = (abs_x, abs_y, nw, nh)
            self.widgets[name] = {
                "name": name, "kind": kind, "page": page_slug, "repeater": rep_name,
                "text": str(node.get("value" if kind in TEXT_INPUT_KINDS else "text", "")),
                "visible": (node.get("visible", True) is not False) and not bool(node.get("hidden", False)), "enabled": True,
                "parent": parent, "panelStates": list(panel_states),
                "selected": node.get("selected", node.get("checked", False)),
                "rotation": node.get("rotation", 0),
                "checked": node.get("checked", False),
                "group": node.get("group", ""), "selectionGroup": node.get("selectionGroup", ""),
                "options": copy.deepcopy(node.get("options", [])),
                "selectedIndices": copy.deepcopy(node.get("selectedIndices", [node.get("selectedIndex", 0)] if kind in OPTION_KINDS else [])),
                **({"multiple": bool(node.get("multiple"))} if kind == "listbox" else {}),
            }
        if name and kind in TEXT_INPUT_KINDS and "readOnly" in node:
            self.widgets[name]["readOnly"] = bool(node["readOnly"])
        if name and kind == "input" and "maxLength" in node:
            self.widgets[name]["maxLength"] = node["maxLength"]
        if name and kind in OPTION_KINDS:
            indices = self.widgets[name]["selectedIndices"]
            self.widgets[name]["text"] = node["options"][indices[0]] if indices else ""
        if name and node.get("disabled", False):
            self.widgets[name]["enabled"] = False
        if kind == "dynamic-panel":
            states = [s["name"] for s in node.get("states", [])]
            self.panels[name] = {"current": states[0] if states else "", "states": states, "page": page_slug}
            for st in node.get("states", []):
                self._index_tree(st["root"], page_slug, rep_name, name, (*panel_states, (name, st["name"])), (abs_x, abs_y))
        elif kind == "repeater":
            records = copy.deepcopy(node.get("_shared_data_rows", node.get("rows", [])))
            self.repeaters[name] = {
                "name": name, "page": page_slug, "model": copy.deepcopy(node.get("model", {})),
                "rows": records, "lineage": list(range(len(records))), "next_lineage": len(records),
                "filters": {}, "sort": None, "page_num": 1, "page_size": node.get("pageSize", 0),
                "template": node.get("template"), "visible_rows": None, "visible_lineage": [],
                "row_pitch": node.get("rowHeight", 0) + node.get("rowGap", 0),
            }
            if isinstance(node.get("template"), dict):
                self._index_tree(node["template"], page_slug, name, name, panel_states, (abs_x, abs_y))
        for child in node.get("children", []):
            self._index_tree(child, page_slug, rep_name, name, panel_states, (abs_x, abs_y))

    def _row_target(self, target, row_index):
        """Resolve user addressing before dispatch; an index selects the visible order."""
        if isinstance(target, str):
            suffix = re.fullmatch(r"(.+?)\[(?:rowIndex=)?(\d+)\](?:[/.](.+))?", target)
            if suffix:
                picked = int(suffix.group(2))
                if row_index is not None and row_index != picked:
                    fail("E_ROW_SCOPE", "/rowIndex", "Conflicting repeater row indices in target and step")
                row_index = picked
                target = suffix.group(1) + ("/" + suffix.group(3) if suffix.group(3) else "")
        if row_index is not None and (type(row_index) is not int or row_index < 0):
            fail("E_ROW_SCOPE", "/rowIndex", "rowIndex must be a nonnegative integer")
        return self.resolve_trigger_name(target), row_index

    def _target_scope(self, name, row_index=None, *, require_explicit=True):
        repeater = self.widgets.get(name, {}).get("repeater")
        if not repeater:
            return None
        if row_index is None and self.current_row and self.current_row[0] == repeater:
            # A synchronous event may reorder or hide its row. Do not retarget
            # its next action to the new occupant of the old visible index.
            return self.current_row
        self.visible_rows(repeater)
        visible = self.repeaters[repeater]["visible_lineage"]
        if row_index is None:
            if len(visible) > 1:
                if require_explicit:
                    fail("E_ROW_AMBIGUOUS", "/rowIndex", "Several repeater rows match; specify rowIndex or a target such as widget[1]")
                return None
            row_index = 0
        if row_index >= len(visible):
            return None
        return (repeater, visible[row_index])

    def _row_data(self, scope):
        if scope is None:
            return None
        rep = self.repeaters[scope[0]]
        if scope[1] not in rep["lineage"]:
            return None
        return rep["rows"][rep["lineage"].index(scope[1])]

    def _widget_state(self, name, *, scope=None, write=False):
        base = self.widgets[name]
        repeater = base.get("repeater")
        if not repeater:
            return base
        scope = self.current_row if scope is None else scope
        if scope is None or scope[0] != repeater:
            fail("E_ROW_SCOPE", "/", f"Row widget '{name}' requires its own repeater instance")
        key = (*scope, name)
        if key in self.row_widgets:
            return self.row_widgets[key]
        if not write:
            return base
        state = copy.deepcopy(base)
        self.row_widgets[key] = state
        return state

    def read_widget_state(self, target, row_index=None):
        """Read the actual instance, not the mutable state of another visible row."""
        name, row_index = self._row_target(target, row_index)
        if name not in self.widgets or self.widgets[name]["page"] != self.current_page:
            fail("E_REFERENCE", "/", "Widget is not on the current page")
        scope = self._target_scope(name, row_index)
        if self.widgets[name].get("repeater") and (scope is None or self._row_data(scope) is None):
            fail("E_ROW_SCOPE", "/rowIndex", "No such visible repeater row")
        return copy.deepcopy(self._widget_state(name, scope=scope))

    def is_operable(self, name, row_index=None, check_enabled=True, *, scope=None):
        widget = self.widgets.get(name)
        if not widget or widget["page"] != self.current_page:
            return False
        repeater = widget.get("repeater")
        if repeater:
            scope = scope if scope is not None else self._target_scope(name, row_index, require_explicit=False)
            if scope is None or self._row_data(scope) is None:
                return False
        current = widget
        while current:
            rw = self._widget_state(current["name"], scope=scope)
            if not rw["visible"] or (check_enabled and not rw["enabled"]):
                return False
            current = self.widgets.get(current.get("parent"))
        if any(self.panels[panel]["current"] != state for panel, state in widget["panelStates"]):
            return False
        return True

    def _compute_visible_rows(self, rep_name):
        rep = self.repeaters[rep_name]
        records = [(lineage, row) for lineage, row in zip(rep["lineage"], rep["rows"])
                   if all(self.eval_expr(pred, row=row) for pred in rep["filters"].values())]
        if rep["sort"]:
            col, asc = rep["sort"]["column"], rep["sort"]["ascending"]
            records.sort(key=lambda kv: kv[1].get(col, 0 if rep["model"].get(col) == "number" else ""), reverse=not asc)
        ps = rep["page_size"]
        if ps and ps > 0:
            total_pages = max(1, (len(records) + ps - 1) // ps)
            p = min(max(1, rep["page_num"]), total_pages)
            rep["page_num"] = p
            records = records[(p - 1) * ps : p * ps]
        rep["visible_lineage"] = [key for key, _ in records]
        rep["visible_rows"] = copy.deepcopy([row for _, row in records])
        return copy.deepcopy(rep["visible_rows"])

    def visible_rows(self, rep_name):
        rep = self.repeaters[rep_name]
        if rep.get("visible_rows") is None:
            return self._compute_visible_rows(rep_name)
        return copy.deepcopy(rep["visible_rows"])

    def _item_load(self, interaction, reason):
        repeater = interaction["trigger"]
        rows = self.visible_rows(repeater)
        scopes = [(repeater, key) for key in self.repeaters[repeater]["visible_lineage"]]
        for scope, row in zip(scopes, rows):
            self._exec_events(interaction, "OnItemLoad", row=row, reason=reason, scope=scope)

    def _widget_base_rect(self, name):
        bx, by, bw, bh = self.base_rects.get(name, (0, 0, 0, 0))
        repeater = self.widgets.get(name, {}).get("repeater")
        if repeater:
            state = self._widget_state(name)
            bx, by, bw, bh = state.get("baseRect", (bx, by, bw, bh))
            visible = self.repeaters[repeater]["visible_lineage"]
            if self.current_row[1] in visible:
                by += visible.index(self.current_row[1]) * self.repeaters[repeater]["row_pitch"]
        return bx, by, bw, bh

    def _widget_rect(self, name):
        bx, by, bw, bh = self._widget_base_rect(name)
        dx, dy = (self._widget_state(name).get("offset", (0, 0))
                  if self.widgets.get(name, {}).get("repeater") else self.offsets.get(name, (0, 0)))
        return bx + dx, by + dy, bw, bh

    def eval_expr(self, ast, row=None):
        if not isinstance(ast, dict):
            return ast
        if "runtime" in ast and len(ast) == 1:
            return self.eval_expr(ast["runtime"], row=row)
        kind = ast.get("kind")
        if kind == "literal":
            return ast["value"]
        if kind == "global":
            gname = ast["name"]
            if gname == "PageName":
                return self.pages_by_slug.get(self.current_page, {}).get("name", self.current_page)
            if gname in ("DragX", "TotalDragX"):
                return self.drag_delta[0]
            if gname in ("DragY", "TotalDragY"):
                return self.drag_delta[1]
            if gname in ("Window.width", "Window.height"):
                pg = self.pages_by_slug.get(self.current_page, {})
                return pg.get("canvas", {}).get("w" if gname.endswith("width") else "h", 390 if gname.endswith("width") else 844)
            dt = _now_dt(self.time_ms)
            gmap = {
                "Year": dt.year, "GenYear": dt.year, "Month": dt.month, "GenMonth": dt.month,
                "Day": dt.day, "GenDay": dt.day, "Hours": dt.hour, "GenHours": dt.hour,
                "Minutes": dt.minute, "GenMinutes": dt.minute, "Seconds": dt.second, "GenSeconds": dt.second,
                "Time": f"{dt.hour:02d}:{dt.minute:02d}:{dt.second:02d}", "GenTime": f"{dt.hour:02d}:{dt.minute:02d}:{dt.second:02d}",
            }
            if gname in gmap:
                return gmap[gname]
            if gname.startswith("This.") and self.current_trigger in self.widgets:
                prop = gname.split(".", 1)[1]
                rx, ry, rw, rh = self._widget_rect(self.current_trigger)
                if prop in ("x", "left"): return rx
                if prop in ("y", "top"): return ry
                if prop == "width": return rw
                if prop == "height": return rh
                if prop == "right": return rx + rw
                if prop == "bottom": return ry + rh
                state = self._widget_state(self.current_trigger)
                if prop == "text": return state.get("text", "")
                if prop == "name": return self.current_trigger
                if prop == "rotation": return state.get("rotation", 0)
                if prop == "opacity": return state.get("opacity", 100)
            return 0 if ast.get("valueType") == "number" else ""
        if kind == "variable" or "variable" in ast:
            return self.variables.get(ast.get("name", ast.get("variable")), "")
        if kind == "widget":
            acc = ast.get("accessor")
            if acc == "state":
                return self.panels.get(ast["name"], {}).get("current", "")
            if acc in WIDGET_GEOM_ACCESSORS:
                rx, ry, rw, rh = self._widget_rect(ast["name"])
                if acc in ("x", "left"): return rx
                if acc in ("y", "top"): return ry
                if acc == "right": return rx + rw
                if acc == "bottom": return ry + rh
                if acc == "width": return rw
                if acc == "height": return rh
            w = self._widget_state(ast["name"]) if ast["name"] in self.widgets else {}
            return w.get("checked", w.get("selected", False)) if acc in {"checked", "selected"} else w.get("text", "")
        if kind in ("item", "caller_item"):
            if row is not None and ast["field"] in row:
                return row[ast["field"]]
            vrows = self.visible_rows(ast["repeater"])
            if vrows:
                return vrows[0].get(ast["field"], "")
            return {"text": "", "number": 0, "boolean": False}.get(ast.get("valueType"), "")
        if kind == "aggregate-scan":
            for aggregate in ast["aggregates"]:
                if aggregate["whereAst"] is None or bool(self.eval_expr(aggregate["whereAst"], row=row)):
                    self.variables[aggregate["name"]] += self.eval_expr(aggregate["valAst"], row=row)
            return False
        if kind == "selection-scan":
            for assign in ast.get("assignments", []):
                if assign.get("whereAst") is None or bool(self.eval_expr(assign["whereAst"], row=row)):
                    val = self.eval_expr(assign["valAst"], row=row)
                    s_val = str(val).lower() if type(val) is bool else (str(int(val)) if type(val) is float and val.is_integer() else str(val))
                    self.variables[assign["variable"]] = s_val
            return False
        if kind == "binary" or ("op" in ast and "left" in ast and "right" in ast):
            l, r = self.eval_expr(ast["left"], row=row), self.eval_expr(ast["right"], row=row)
            op = ast["op"]
            if op == "&&": return bool(l and r)
            if op == "||": return bool(l or r)
            if op == "+": return l + r
            if op == "-": return l - r
            if op == "*": return l * r
            if op == "/": return (l / r) if r != 0 else 0
            if op == "%": return _js_mod(l, r) if r != 0 else 0
            if op == "==": return l == r
            if op == "!=": return l != r
            if op == ">": return l > r
            if op == "<": return l < r
            if op == ">=": return l >= r
            if op == "<=": return l <= r
        if kind == "call":
            fn = ast["fn"]
            if fn in ("isOver", "isNotOver"):
                ax, ay, aw, ah = self._widget_rect(ast["args"][0]["name"])
                bx, by, bw, bh = self._widget_rect(ast["args"][1]["name"])
                over = (ax < bx + bw and ax + aw > bx and ay < by + bh and ay + ah > by)
                return over if fn == "isOver" else not over
            args = [self.eval_expr(a, row=row) for a in ast.get("args", [])]
            evaluated = eval_builtin_function(fn, args, time_ms=self.time_ms)
            if evaluated is not None:
                return evaluated
        return ""

    def resolve_trigger_name(self, ref_or_name):
        if not isinstance(ref_or_name, str) or not ref_or_name:
            fail("E_REFERENCE", "/", "Trigger must be a nonempty widget identity")
        if ref_or_name == "page":
            return "page"
        if ref_or_name in self.symbols_by_name:
            return ref_or_name
        if ref_or_name in self.symbols_by_id:
            return self.symbols_by_id[ref_or_name]["name"]
        pref = self.current_page + "/" + ref_or_name
        if pref in self.symbols_by_id:
            return self.symbols_by_id[pref]["name"]
        matches = [
            s["name"] for s in self.ir["symbols"]
            if s["pageId"] == self.current_page and (
                s["id"].endswith("/" + ref_or_name)
                or s["id"].replace("/item/", "/") in (ref_or_name, pref)
                or s["id"].replace("/item/", "/").endswith("/" + ref_or_name)
            )
        ]
        if len(matches) == 1:
            return matches[0]
        fail("E_REFERENCE", "/", f"Unknown trigger '{ref_or_name}' on page '{self.current_page}'")

    def _run_page_load(self, page_slug, reset=False):
        page = self.pages_by_slug[page_slug]
        if reset:
            page_repeaters = {name for name, repeater in self.repeaters.items() if repeater["page"] == page_slug}
            self.row_widgets = {key: value for key, value in self.row_widgets.items() if key[0] not in page_repeaters}
            if self.focused_row and self.focused_row[0] in page_repeaters:
                self.focused_widget = self.focused_row = None
            self._index_tree(page["root"], page_slug, None)
        for ix in page["interactions"]:
            if ix["trigger"] == "page":
                self._exec_events(ix, "OnLoad", row=None, reason="page-load")
            elif ix["trigger"] in self.repeaters:
                self._item_load(ix, "row-load")
            else:
                self._exec_events(ix, "OnLoad", row=None, reason="widget-load")

    def _exec_events(self, interaction, native_event, row=None, reason="user-event", scope=None):
        if self.event_depth >= 64:
            fail("E_RUNTIME_LIMIT", interaction.get("sourcePointer", "/"), "Reference event recursion exceeded 64 nested events")
        self.event_depth += 1
        prev_trigger, prev_scope = self.current_trigger, self.current_row
        self.current_trigger, self.current_row = interaction.get("trigger"), scope
        try:
            return self._exec_event_cases(interaction, native_event, row, reason)
        finally:
            self.current_trigger, self.current_row = prev_trigger, prev_scope
            self.event_depth -= 1

    def _exec_event_cases(self, interaction, native_event, row, reason):
        fired_cases = []
        event_page = self.current_page
        for ev in interaction.get("events", []):
            if ev["event"] != native_event:
                continue
            chain_matched = False
            for idx, case in enumerate(ev.get("cases", [])):
                if case.get("isNewIfGroup", idx == 0):
                    chain_matched = False
                cond_type = case.get("condition")
                if cond_type == "else":
                    should_run = not chain_matched
                elif "when" in case:
                    if cond_type == "else-if" and chain_matched:
                        should_run = False
                    else:
                        should_run = bool(self.eval_expr(case["when"], row=row))
                else:
                    should_run = True
                if should_run:
                    chain_matched = True
                    fired_cases.append((interaction["trigger"], native_event, idx))
                    if len(self.execution_trace) >= 10000:
                        fail("E_RUNTIME_LIMIT", interaction.get("sourcePointer", "/"), "Reference execution exceeded 10000 case firings")
                    self.execution_trace.append({"page": event_page, "trigger": interaction["trigger"], "event": native_event, "case": idx, "reason": reason})
                    case_actions = case.get("actions", [])
                    # Writes to the same target in one turn coalesce. A wait
                    # yields to the player even when its duration is zero; the
                    # following segment can trigger a separate row refresh.
                    refresh_after, scheduled_targets = set(), set()
                    for position in range(len(case_actions) - 1, -1, -1):
                        act = case_actions[position]
                        if act["type"] == "wait":
                            scheduled_targets.clear()
                        elif act["type"].startswith("data-"):
                            target = act["target"]
                            if (act.get("predicate") or {}).get("kind") == "aggregate-scan":
                                # RP9 reloads for this read-only rule separately
                                # from an earlier write to the same Repeater.
                                refresh_after.add(position)
                                scheduled_targets.discard(target)
                            elif target not in scheduled_targets:
                                scheduled_targets.add(target)
                                refresh_after.add(position)
                    for position, act in enumerate(case_actions):
                        self._exec_action(act, row=row, defer_refresh=True)
                        if position in refresh_after:
                            self._refresh_repeater(act["target"])
        return fired_cases

    def _refresh_repeater(self, target):
        if target not in self.repeaters:
            return
        # Official Axure RP9 reconstructs item widgets on a refresh, including
        # sort/filter: dataset rows retain lineage, but unsaved edits reset.
        for key in [key for key in self.row_widgets if key[0] == target]:
            del self.row_widgets[key]
        if self.focused_row and self.focused_row[0] == target:
            self.focused_widget = self.focused_row = None
        self._compute_visible_rows(target)
        for interaction in self.pages_by_slug[self.current_page]["interactions"]:
            if interaction["trigger"] == target:
                self._item_load(interaction, "data-refresh")

    def _set_panel_state(self, target, state, row, row_index):
        panel = self.panels[target]
        if state != panel["current"]:
            panel["current"] = state
            return self.trigger(target, "OnPanelStateChange", row=row, row_index=row_index)
        return []

    def _progress_panel(self, act, row, row_index, skip_first=False):
        target = act["target"]
        panel = self.panels[target]
        states = panel["states"]
        direction = 1 if act["stateMode"] == "next" else -1
        index = states.index(panel["current"]) + direction
        if not 0 <= index < len(states) and not act.get("loop"):
            self.panel_repeats.pop(target, None)
            return []
        if act.get("repeat"):
            durations = [act.get(phase + "Duration", 500) for phase in ("enter", "exit")
                         if act.get(phase + "Animation", "none") != "none"]
            delay = max([act["repeatInterval"], *durations])
            self.panel_repeats[target] = (self.time_ms + delay, act, row, row_index)
        if not skip_first:
            return self._set_panel_state(target, states[index % len(states)], row, row_index)
        return []

    def advance(self, milliseconds):
        if type(milliseconds) is not int or milliseconds < 0:
            fail("E_ARGUMENT", "/advanceMs", "advanceMs must be a nonnegative integer")
        until = self.time_ms + milliseconds
        fired = []
        for _ in range(10000):
            target = min(self.panel_repeats, key=lambda k: self.panel_repeats[k][0], default=None)
            if target is None or self.panel_repeats[target][0] > until:
                self.time_ms = until
                return fired
            self.time_ms, act, row, row_index = self.panel_repeats.pop(target)
            fired.extend(self._progress_panel(act, row, row_index))
        fail("E_RUNTIME_LIMIT", "/advanceMs", "Reference execution exceeded 10000 timer ticks")

    def _clamp_bounds(self, target, dx, dy, bounds, row=None):
        if not bounds:
            return dx, dy
        bx, by, bw, bh = self._widget_base_rect(target)
        nx, ny = bx + dx, by + dy
        for b in bounds:
            side, op = b["side"], b["op"]
            val = self.eval_expr(b["value"], row=row)
            if type(val) not in (int, float) or isinstance(val, bool):
                continue
            if side == "left":
                if op in (">=", ">"):
                    if nx < val: nx = val
                elif op in ("<=", "<"):
                    if nx > val: nx = val
            elif side == "right":
                if op in ("<=", "<"):
                    if nx + bw > val: nx = val - bw
                elif op in (">=", ">"):
                    if nx + bw < val: nx = val - bw
            elif side == "top":
                if op in (">=", ">"):
                    if ny < val: ny = val
                elif op in ("<=", "<"):
                    if ny > val: ny = val
            elif side == "bottom":
                if op in ("<=", "<"):
                    if ny + bh > val: ny = val - bh
                elif op in (">=", ">"):
                    if ny + bh < val: ny = val - bh
        return nx - bx, ny - by

    def _move_with_drag(self, target, act, row=None):
        mode = act["mode"]
        bounds = act.get("bounds")
        row_widget = self._widget_state(target, write=True) if self.widgets.get(target, {}).get("repeater") else None
        cur_off = row_widget.get("offset", (0, 0)) if row_widget is not None else self.offsets.get(target, (0, 0))
        def remember(new_off):
            delta = (new_off[0] - cur_off[0], new_off[1] - cur_off[1])
            if row_widget is not None:
                row_widget["offset"], row_widget["lastMove"] = new_off, delta
            else:
                self.offsets[target], self.last_move_delta[target] = new_off, delta
        if mode == "locationBeforeDrag":
            origin = row_widget.get("dragOrigin") if row_widget is not None else self.drag_origins.get(target)
            if origin is not None:
                remember(origin)
            return
        if mode in ("drag", "drag-x", "drag-y"):
            x, y = row_widget.setdefault("dragOrigin", cur_off) if row_widget is not None else self.drag_origins.setdefault(target, cur_off)
            dx, dy = self.drag_delta
            nx = x + (0 if mode == "drag-y" else dx)
            ny = y + (0 if mode == "drag-x" else dy)
        elif mode == "withThis":
            if row_widget is not None:
                row_widget.setdefault("dragOrigin", cur_off)
            else:
                self.drag_origins.setdefault(target, cur_off)
            trigger = self.current_trigger
            tdx, tdy = (self._widget_state(trigger).get("lastMove", self.drag_delta)
                        if self.widgets.get(trigger, {}).get("repeater") else self.last_move_delta.get(trigger, self.drag_delta))
            nx, ny = cur_off[0] + tdx, cur_off[1] + tdy
        elif mode == "location":
            bx, by, _, _ = self._widget_base_rect(target)
            tx = self.eval_expr(act["xRuntime"], row=row) if "xRuntime" in act else act.get("x", bx + cur_off[0])
            ty = self.eval_expr(act["yRuntime"], row=row) if "yRuntime" in act else act.get("y", by + cur_off[1])
            nx, ny = tx - bx, ty - by
        elif mode == "delta":
            ddx = self.eval_expr(act["xRuntime"], row=row) if "xRuntime" in act else act.get("x", 0)
            ddy = self.eval_expr(act["yRuntime"], row=row) if "yRuntime" in act else act.get("y", 0)
            nx, ny = cur_off[0] + ddx, cur_off[1] + ddy
        else:
            return
        new_off = self._clamp_bounds(target, nx, ny, bounds, row=row)
        remember(new_off)

    def _exec_action(self, act, row=None, defer_refresh=False):
        kind = act["type"]
        target = act.get("target")
        if kind == "set-text":
            val = self.eval_expr(act["runtime"], row=row) if "runtime" in act else act.get("text", "")
            if target in self.widgets:
                widget = self._widget_state(target, write=True)
                changed = widget["text"] != str(val)
                widget["text"] = str(val)
                if changed and widget.get("repeater") and widget["kind"] in TEXT_INPUT_KINDS:
                    self.trigger(target, "OnTextChange")
        elif kind == "set-check":
            val = self.eval_expr(act["runtime"], row=row) if "runtime" in act else act.get("checked", False)
            self._set_checked(target, bool(val))
        elif kind == "set-selected":
            val = self.eval_expr(act["runtime"], row=row) if "runtime" in act else act.get("value", "")
            self._set_option(target, str(val))
        elif kind == "set-variable":
            val = self.eval_expr(act["runtime"], row=row) if "runtime" in act else act.get("value")
            self.variables[act["variable"]] = val
        elif kind == "set-panel-state" and target in self.panels:
            self.panel_repeats.pop(target, None)
            if act.get("stateMode") in ("next", "previous"):
                self._progress_panel(act, row, 0, act.get("repeat") and act.get("repeatSkipFirst", True))
            elif act.get("state") in self.panels[target]["states"]:
                self._set_panel_state(target, act["state"], row, 0)
        elif kind == "move":
            self._move_with_drag(target, act, row=row)
        elif kind == "raise-event":
            ev_name = act.get("event", "OnPanelStateChange" if act.get("eventType") == 278 else "OnClick")
            self.trigger(target, ev_name, row=row, raised=True)
        elif kind in ("show", "hide", "toggle"):
            if target in self.widgets:
                widget = self._widget_state(target, write=True)
                widget["visible"] = True if kind == "show" else False if kind == "hide" else not widget["visible"]
        elif kind in ("enable", "disable"):
            if target in self.widgets:
                self._widget_state(target, write=True)["enabled"] = kind == "enable"
        elif kind == "focus":
            self.focused_widget = target
            self.focused_row = self.current_row if self.widgets.get(target, {}).get("repeater") else None
        elif kind == "rotate" and target in self.widgets:
            widget = self._widget_state(target, write=True)
            raw_deg = act.get("degree", 90)
            angle = self.eval_expr(raw_deg, row=row) if isinstance(raw_deg, dict) else raw_deg
            widget["rotation"] = angle if act.get("rotateType") == "location" else widget["rotation"] + angle
        elif kind == "set-opacity" and target in self.widgets:
            raw_op = act.get("opacity", 100)
            op_val = self.eval_expr(raw_op, row=row) if isinstance(raw_op, dict) else raw_op
            self._widget_state(target, write=True)["opacity"] = max(0, min(100, float(op_val)))
        elif kind in ("bring-to-front", "send-to-back") and target in self.widgets:
            self._widget_state(target, write=True)["zOrder"] = "front" if kind == "bring-to-front" else "back"
        elif kind == "set-image" and target in self.widgets:
            self._widget_state(target, write=True)["image"] = act.get("image", "")
        elif kind == "close-current":
            self.closed = True
        elif kind == "set-size" and target in self.widgets:
            state = self._widget_state(target, write=True)
            bx, by, bw, bh = state.get("baseRect", self.base_rects.get(target, (0, 0, 0, 0)))
            nw = self.eval_expr(act["width"], row=row) if isinstance(act.get("width"), dict) else act.get("width", bw)
            nh = self.eval_expr(act["height"], row=row) if isinstance(act.get("height"), dict) else act.get("height", bh)
            if state.get("repeater"):
                state["baseRect"] = (bx, by, nw, nh)
            else:
                self.base_rects[target] = (bx, by, nw, nh)
        elif kind == "link":
            dest_slug = self.pages_by_name.get(act.get("page"), act.get("page"))
            if dest_slug in self.pages_by_slug:
                self.panel_repeats.clear()
                self.drag_origins.clear()
                self.offsets = {name: pos for name, pos in self.offsets.items()
                                if self.widgets[name]["page"] != dest_slug}
                self.current_page = dest_slug
                self._run_page_load(dest_slug, reset=True)
        elif kind == "data-add" and target in self.repeaters:
            rep = self.repeaters[target]
            cols = act.get("columns", list(rep["model"].keys()))
            for r_cells in act.get("rows", []):
                new_row = {col: self.eval_expr(cell.get("runtime", cell), row=row) for col, cell in zip(cols, r_cells)}
                rep["rows"].append(new_row)
                rep["lineage"].append(rep["next_lineage"])
                rep["next_lineage"] += 1
        elif kind == "data-delete" and target in self.repeaters:
            rep = self.repeaters[target]
            kept = [(key, r) for key, r in zip(rep["lineage"], rep["rows"])
                    if not bool(self.eval_expr(act["predicate"], row=r))]
            rep["lineage"] = [key for key, _ in kept]
            rep["rows"] = [r for _, r in kept]
        elif kind == "data-update" and target in self.repeaters:
            rep = self.repeaters[target]
            for r in rep["rows"]:
                if bool(self.eval_expr(act["predicate"], row=r)):
                    for u in act.get("updates", []):
                        r[u["column"]] = self.eval_expr(u["runtime"], row=r)
        elif kind == "data-filter" and target in self.repeaters:
            filters = self.repeaters[target]["filters"]
            if act.get("removeOthers") is not False:
                filters.clear()
            filters[act.get("label", "default_filter")] = act["predicate"]
            self.repeaters[target]["page_num"] = 1
        elif kind == "data-clear-filter" and target in self.repeaters:
            filters = self.repeaters[target]["filters"]
            if act.get("label"):
                filters.pop(act["label"], None)
            else:
                filters.clear()
            self.repeaters[target]["page_num"] = 1
        elif kind == "data-sort" and target in self.repeaters:
            self.repeaters[target]["sort"] = {"column": act["column"], "ascending": act.get("ascending", True)}
        elif kind == "data-clear-sort" and target in self.repeaters:
            self.repeaters[target]["sort"] = None
        elif kind == "data-page" and target in self.repeaters:
            rep = self.repeaters[target]
            pt, pv = act.get("pageType"), act.get("page", "1")
            if pt == "next": rep["page_num"] += 1
            elif pt == "previous": rep["page_num"] = max(1, rep["page_num"] - 1)
            elif pt == "last":
                ps = max(1, rep["page_size"] or len(rep["rows"]) or 1)
                rep["page_num"] = max(1, (len(rep["rows"]) + ps - 1) // ps)
            else:
                rep["page_num"] = max(1, int(pv))
        if kind.startswith("data-") and not defer_refresh:
            self._refresh_repeater(target)

    def _set_checked(self, name, checked):
        widget = self._widget_state(name, write=True)
        if not widget["enabled"]:
            return []
        group = widget.get("group") if widget["kind"] == "radio" else widget.get("selectionGroup")
        if checked and group:
            for other_name, other in self.widgets.items():
                other_group = other.get("group") if other["kind"] == "radio" else other.get("selectionGroup")
                same_kind = (other["kind"] == "radio") == (widget["kind"] == "radio")
                if (other_name != name and same_kind and other["page"] == widget["page"]
                        and other_group == group and other.get("repeater") == widget.get("repeater")):
                    self._set_checked(other_name, False)
        changed = widget["selected"] != checked
        widget["selected"] = checked
        if widget["kind"] in CHECK_KINDS:
            widget["checked"] = checked
        return self.trigger(name, "OnSelectedChange") if changed else []

    def _set_option(self, name, value):
        widget = self._widget_state(name)
        values = value if isinstance(value, list) else [value]
        if isinstance(value, list) and not widget.get("multiple", False):
            fail("E_OPTIONS", "/", "Selecting a list of options requires a multiple ListBox")
        if (any(type(v) is not str or v not in widget["options"] for v in values)
                or len(set(values)) != len(values)):
            fail("E_OPTIONS", "/", "Selected options must be distinct and exist on the target")
        indices = sorted(widget["options"].index(x) for x in values)
        widget = self._widget_state(name, write=True)
        changed = widget["selectedIndices"] != indices
        widget["selectedIndices"] = indices
        widget["text"] = widget["options"][indices[0]] if indices else ""
        return self.trigger(name, "OnSelectionChange") if changed else []

    def set_input(self, target_id_or_name, text, row_index=None):
        tname, row_index = self._row_target(target_id_or_name, row_index)
        if tname not in self.widgets or self.widgets[tname]["kind"] not in FORM_KINDS:
            fail("E_TARGET_TYPE", "/", "Input step requires a native form control")
        scope = self._target_scope(tname, row_index)
        if self.widgets[tname].get("repeater") and scope is None:
            return []
        if not self.is_operable(tname, scope=scope):
            return []
        prev_scope = self.current_row
        self.current_row = scope
        try:
            widget = self._widget_state(tname)
            kind = widget["kind"]
            if kind in CHECK_KINDS:
                if type(text) is not bool:
                    fail("E_TYPE", "/", "Checkbox/radio input steps require boolean values")
                return self._set_checked(tname, text)
            if kind in OPTION_KINDS:
                return self._set_option(tname, text if isinstance(text, list) else str(text))
            if widget.get("readOnly"):
                return []
            text = str(text)
            limit = widget.get("maxLength")
            if limit is not None:
                text = text.encode("utf-16-le", errors="surrogatepass")[:limit * 2].decode("utf-16-le", errors="ignore")
            self._widget_state(tname, write=True)["text"] = text
            return self.trigger(tname, "change")
        finally:
            self.current_row = prev_scope

    def trigger(self, target_id_or_name, event="click", row_index=None, row=None, dx=0, dy=0, *, raised=False):
        native_ev = EVENTS.get(event, event)
        tname, row_index = self._row_target(target_id_or_name, row_index)
        kind = self.widgets.get(tname, {}).get("kind")
        if event == "change":
            if kind in CHECK_KINDS: native_ev = "OnSelectedChange"
            elif kind in OPTION_KINDS: native_ev = "OnSelectionChange"
        if native_ev not in EVENTS.values() and native_ev != "OnItemLoad":
            fail("E_EVENT", "/", f"Unsupported reference event '{event}'")
        scope = self._target_scope(tname, row_index)
        if self.widgets.get(tname, {}).get("repeater") and (scope is None or self._row_data(scope) is None):
            return []
        page = self.pages_by_slug[self.current_page]
        if not raised and tname != "page" and native_ev not in {"OnLoad", "OnItemLoad", "OnPanelStateChange"} and not self.is_operable(tname, scope=scope):
            return []
        if row is None and scope is not None:
            row = copy.deepcopy(self._row_data(scope))
        prev_scope = self.current_row
        self.current_row = scope
        fired = []
        try:
            if not raised and native_ev == "OnClick" and kind in CHECK_KINDS:
                self._set_checked(tname, True if kind == "radio" else not self._widget_state(tname)["checked"])
            if native_ev == "OnFocus":
                self.focused_widget, self.focused_row = tname, scope
            elif native_ev == "OnLostFocus" and (self.focused_widget, self.focused_row) == (tname, scope):
                self.focused_widget = self.focused_row = None
            if native_ev == "OnDragStart":
                self.drag_origins.clear()
                for widget in self.row_widgets.values():
                    widget.pop("dragOrigin", None)
            if native_ev == "OnDrag":
                if any(type(value) not in (int, float) or not math.isfinite(value) for value in (dx, dy)):
                    fail("E_ARGUMENT", "/", "Drag dx and dy must be finite numbers")
                self.drag_delta = (dx, dy)
            for ix in page["interactions"]:
                if ix["trigger"] == tname:
                    fired.extend(self._exec_events(ix, native_ev, row=row, reason="raised-event" if raised else "input-change" if native_ev == "OnTextChange" else "panel-state-change" if native_ev == "OnPanelStateChange" else "user-event", scope=scope))
        finally:
            self.current_row = prev_scope
            if native_ev == "OnDragDrop":
                self.drag_origins.clear()
                for widget in self.row_widgets.values():
                    widget.pop("dragOrigin", None)
        return fired

    def execution_state(self):
        """All mutable semantics that can affect the next transition, across pages."""
        return {"page": self.current_page, "variables": copy.deepcopy(self.variables),
                "widgets": copy.deepcopy(self.widgets), "panels": copy.deepcopy(self.panels),
                "rowWidgets": {f"{k[0]}:{k[1]}:{k[2]}": copy.deepcopy(v) for k, v in self.row_widgets.items()},
                "repeaters": {name: {k:copy.deepcopy(v) for k,v in rep.items() if k != "template"} for name,rep in self.repeaters.items()},
                "focusedWidget": self.focused_widget,
                **({"focusedRow": self.focused_row} if self.focused_row is not None else {}),
                **({"offsets": copy.deepcopy(self.offsets)} if self.offsets else {}),
                **({"dragOrigins": copy.deepcopy(self.drag_origins)} if self.drag_origins else {}),
                **({"panelRepeats": {key: (timer[0] - self.time_ms, *copy.deepcopy(timer[1:]))
                                     for key, timer in self.panel_repeats.items()}} if self.panel_repeats else {})}

    def snapshot(self):
        snap = {
            "page": self.current_page,
            "variables": copy.deepcopy(self.variables),
            "panels": {k: v["current"] for k, v in self.panels.items() if v["page"] == self.current_page},
            "widgets": {k: {"text": v["text"], "visible": v["visible"], "enabled": v["enabled"],
                            **({"checked": v["checked"]} if v["kind"] in CHECK_KINDS else {}),
                            **({"selectedIndices": v["selectedIndices"]} if v["kind"] in OPTION_KINDS else {}),
                            "selected": v["selected"],
                            **(dict(zip(("dx", "dy"), self.offsets[k])) if k in self.offsets else {})}
                        for k, v in self.widgets.items() if v["page"] == self.current_page},
            "repeaters": {k: self.visible_rows(k) for k, v in self.repeaters.items() if v["page"] == self.current_page},
        }
        rw_map = {}
        for rep_n, rep in self.repeaters.items():
            if rep["page"] != self.current_page:
                continue
            rep_short = self.symbols_by_name.get(rep_n, {}).get("id", rep_n).rsplit("/", 1)[-1]
            template = [(name, widget) for name, widget in self.widgets.items() if widget.get("repeater") == rep_n]
            for row_index, lineage in enumerate(rep["visible_lineage"]):
                for name, base in template:
                    state = self.row_widgets.get((rep_n, lineage, name))
                    if state is None and base["kind"] not in FORM_KINDS:
                        continue
                    state = state or base
                    shown = {key: copy.deepcopy(state[key]) for key in ("text", "visible", "enabled", "selected")}
                    if state["kind"] in CHECK_KINDS:
                        shown["checked"] = state["checked"]
                    if state["kind"] in OPTION_KINDS:
                        shown["selectedIndices"] = copy.deepcopy(state["selectedIndices"])
                    if "offset" in state:
                        shown.update(zip(("dx", "dy"), state["offset"]))
                    short = self.symbols_by_name.get(name, {}).get("id", name).rsplit("/", 1)[-1]
                    for rkey in {rep_n, rep_short}:
                        target = rw_map.setdefault(rkey, {}).setdefault(str(row_index), {})
                        target[name] = target[short] = copy.deepcopy(shown)
        if rw_map:
            snap["rowWidgets"] = rw_map
        return snap
