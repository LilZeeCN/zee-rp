"""Compile declared business transitions into ordinary editable Axure cases.

There is no runtime executor for this feature. The editor/player both consume
the same native widget events, conditions, global variables and page links.
"""
from collections import defaultdict

from .core import EVENTS, fail, fields, ident, ptr


def declare_flow_variables(spec):
    """Register state before ordinary expression and page compilation."""
    bound = {}
    for name, chart in spec.get("statecharts", {}).items():
        if "bind" not in chart:
            continue  # Legacy, documentation-only charts retain their semantics.
        path = ptr("/statecharts", name)
        fields(chart, {"initial", "states", "transitions", "bind"}, path)
        binding = chart["bind"]
        bp = ptr(path, "bind")
        fields(binding, {"variable", "pages", "events"}, bp)
        variable = ident(binding.get("variable"), ptr(bp, "variable"))
        variables = spec.setdefault("variables", {})
        if not isinstance(variables, dict):
            fail("E_OBJECT", "/variables", "Expected an object")
        if variable.lower() == "onloadvariable" or any(key.lower() == variable.lower() for key in variables):
            fail("E_STATECHART", ptr(bp, "variable"), "A bound flow must own a unique global state variable")
        # The compiler's scalar-literal escape is not needed for ordinary captions.
        if any(not state.strip() or state.startswith(("=", "\\=")) or "${" in state or "[[" in state
               for state in chart["states"]):
            fail("E_STATECHART", ptr(path, "states"), "Bound flow states must be nonempty literal names")
        variables[variable] = {"type": "text", "value": chart["initial"]}
        bound[name] = chart
    return bound


def _check_existing_writes(pages, owners, flow_pages):
    for pid, page in pages.items():
        for binding in page["interactions"]:
            for event in binding["events"]:
                for case in event["cases"]:
                    for action in case["actions"]:
                        var = action.get("variable") if action.get("type") == "set-variable" else None
                        if var in owners and binding.get("boundFlow") != owners[var]:
                            fail("E_STATECHART", binding.get("sourcePointer", "/statecharts"),
                                 f"'{var}' is owned by flow '{owners[var]}'; change state through that flow")
                        if action["type"] != "link" or action.get("page") == page["name"]:
                            continue
                        for flow, mapping in flow_pages.items():
                            if pid in mapping and action.get("page") in mapping.values() and binding.get("boundFlow") != flow:
                                fail("E_STATECHART", binding.get("sourcePointer", "/statecharts"),
                                     f"Page link bypasses flow '{flow}'; route between its pages through an owned transition")


def verify_flow_ownership(frontend, pages):
    if frontend.bound_flows:
        owners = {chart["bind"]["variable"]: name for name, chart in frontend.bound_flows.items()}
        mapped = {name: {pid: pages[pid]["name"] for pid in chart["bind"]["pages"].values()}
                  for name, chart in frontend.bound_flows.items()}
        _check_existing_writes(pages, owners, mapped)


def _scenarios(initial, start_page, variable, edges, pages):
    """Find shortest known executable prefixes; never guess data for a guarded edge."""
    routes = {initial: []}
    queue = [initial]
    for state in queue:
        for edge in edges:
            if edge["from"] == state and edge["witness"] is not None and edge["to"] not in routes:
                routes[edge["to"]] = [*routes[state], edge]
                queue.append(edge["to"])
    out = []
    for edge in edges:
        record = {"transition": edge["source"], "label": edge["label"]}
        if edge["from"] == edge["to"]:
            out.append({**record, "status": "needs-effect-assertion"})
            continue
        if edge["from"] not in routes or edge["witness"] is None:
            out.append({**record, "status": "needs-witness"})
            continue
        steps = []
        for e in [*routes[edge["from"]], edge]:
            steps.extend(e["witness"])
            steps.append({"action": "click", "target": e["target"]})
            steps.append({"action": "expect", "expect": {"variable": variable, "equals": e["to"]}})
            steps.append({"action": "expect", "expect": {"page": pages[e["nextPage"]]["name"]}})
        out.append({**record, "status": "ready-to-run", "start": pages[start_page]["name"], "steps": steps})
    return out


def emit_bound_flows(frontend, pages):
    if not frontend.bound_flows:
        return {}
    claimed = {(entry.get("sourceId"), event["event"])
               for page in pages.values() for entry in page["interactions"] for event in entry["events"]}
    proof = {}
    for name, chart in frontend.bound_flows.items():
        path = ptr("/statecharts", name)
        bp = ptr(path, "bind")
        binding = chart["bind"]
        variable = binding["variable"]
        state_pages, event_refs = binding.get("pages"), binding.get("events")
        fields(state_pages, set(chart["states"]), ptr(bp, "pages"))
        fields(event_refs, {t["on"] for t in chart.get("transitions", [])}, ptr(bp, "events"))
        if not chart.get("transitions"):
            fail("E_STATECHART", ptr(path, "transitions"), "Bound flow requires at least one transition")
        for state in chart["states"]:
            if not isinstance(state_pages.get(state), str) or state_pages[state] not in pages:
                fail("E_STATECHART", ptr(ptr(bp, "pages"), state), "Map every state to a declared page ID")
        initial_page = state_pages[chart["initial"]]
        if initial_page != next(iter(pages)):
            fail("E_STATECHART", ptr(bp, "pages"), "The initial flow state must map to the first page")
        event_symbols = {}
        for event in dict.fromkeys(t["on"] for t in chart["transitions"]):
            at = ptr(ptr(bp, "events"), event)
            ref = event_refs.get(event)
            if not isinstance(ref, str) or ref not in frontend.symbols:
                fail("E_STATECHART", at, "Bind the event to an exact page/widget ID")
            symbol = frontend.symbols[ref]
            if symbol["kind"] not in {"button", "label", "badge", "image", "icon"} or frontend.row_context(ref)[0]:
                fail("E_STATECHART", at, "Use a directly selectable clickable widget outside a repeater row")
            key = (ref, EVENTS["click"])
            if key in claimed:
                fail("E_STATECHART", at, "Click already has an owner. Put its actions in the transition instead")
            claimed.add(key)
            event_symbols[event] = symbol
        # Compute graph reachability, not runtime feasibility of arbitrary user guards.
        reached = {chart["initial"]}
        while True:
            new = reached | {t["to"] for t in chart["transitions"] if t["from"] in reached and t.get("guard") is not False}
            if new == reached:
                break
            reached = new
        if reached != set(chart["states"]):
            fail("E_STATECHART", ptr(path, "states"), "Unreachable states: " + ", ".join(s for s in chart["states"] if s not in reached))
        owned = {c["bind"]["variable"] for c in frontend.bound_flows.values()}
        cases_by_event, fallback, edges = defaultdict(list), set(), []
        for i, edge in enumerate(chart["transitions"]):
            at = ptr(ptr(path, "transitions"), i)
            fields(edge, {"from", "to", "on", "guard", "label", "actions", "witness"}, at)
            event, before, after = edge["on"], edge["from"], edge["to"]
            symbol = event_symbols[event]
            trigger = symbol["id"]
            if symbol["pageId"] != state_pages[before]:
                fail("E_STATECHART", ptr(at, "on"), f"'{trigger}' must be on page '{state_pages[before]}' for this transition")
            key = (event, before)
            if key in fallback:
                fail("E_STATECHART", ptr(at, "guard"), "This transition is shadowed by an earlier unconditional transition")
            guard = edge.get("guard", True)
            if guard is True:
                fallback.add(key)
            if guard is False:
                fail("E_STATECHART", ptr(at, "guard"), "A bound transition with a false guard can never fire")
            default = f"{before} → {after}" if before != after else f"保持「{before}」"
            label = frontend._case_title_from_source(edge, at) or default
            # Use typed literals in the guard. User expressions only supply the extra condition.
            src = {"op": "==", "left": {"variable": variable}, "right": before}
            when = src if guard is True else {"op": "&&", "left": src, "right": guard}
            cond = frontend.condition(when, trigger, ptr(at, "guard"))
            frontend.current_trigger_name = symbol["name"]
            frontend.current_trigger_id = trigger
            raw = edge.get("actions", [])
            if not isinstance(raw, list):
                fail("E_STATECHART", ptr(at, "actions"), "Expected an action array")
            body = []
            for j, action in enumerate(frontend.desugar_action_list(raw, ptr(at, "actions"))):
                a = frontend.action(action, trigger, ptr(ptr(at, "actions"), j))
                body.extend(a if isinstance(a, list) else [a])
            if any(a["type"] in {"link", "wait", "raise-event"} or (a["type"] == "set-variable" and a.get("variable") in owned) for a in body):
                fail("E_STATECHART", ptr(at, "actions"), "Flow owns state and page navigation; transition effects must be synchronous")
            if before != after:
                body.append({"type": "set-variable", "variable": variable, "value": after})
            if state_pages[after] != state_pages[before]:
                body.append({"type": "link", "page": pages[state_pages[after]]["name"]})
            if not body:
                fail("E_STATECHART", at, "A self-transition without an action has no observable effect")
            cases = cases_by_event[event]
            cases.append({"condition": "if" if not cases else "else-if", "isNewIfGroup": not cases,
                          "description": label, "literalLabel": True, "when": cond, "actions": body})
            witness = [] if guard is True else None
            if "witness" in edge:
                fills = edge["witness"]
                wp = ptr(at, "witness")
                if not isinstance(fills, dict):
                    fail("E_STATECHART", wp, "Witness must map exact input IDs to test values")
                witness = []
                for ref, value in fills.items():
                    target = frontend.symbols.get(ref)
                    if (not target or target["pageId"] != symbol["pageId"] or target["kind"] not in {"input", "textarea"}
                            or frontend.row_context(ref)[0] or not isinstance(value, str)):
                        fail("E_STATECHART", ptr(wp, ref), "Witness fills require same-page native input IDs and text values")
                    witness.append({"action": "fill", "target": ref, "value": value})
            # A same-state transition cannot be distinguished from a failed guard by state/page alone.
            # Validate its visible effects in a separate, independently authored scenario.
            if before == after:
                witness = None
            edges.append({"source": at, "from": before, "to": after, "target": trigger,
                          "page": state_pages[before], "nextPage": state_pages[after],
                          "label": label, "guarded": guard is not True, "witness": witness})
        for event, cases in cases_by_event.items():
            sym = event_symbols[event]
            pages[sym["pageId"]]["interactions"].append({"trigger": sym["name"], "sourceId": sym["id"],
                "sourcePointer": ptr(ptr(bp, "events"), event), "boundFlow": name,
                "events": [{"event": EVENTS["click"], "cases": cases}]})
        proof[name] = {"variable": variable, "initial": chart["initial"], "initialPage": initial_page,
                       "states": state_pages, "transitions": edges,
                       "scenarios": _scenarios(chart["initial"], initial_page, variable, edges, pages)}
    return proof
