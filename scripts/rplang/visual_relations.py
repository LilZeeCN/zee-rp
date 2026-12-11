"""Lower one data-linked free scene into editable, RP9-native panel states.

RP9's official preview does not reliably execute Set Size. Keep each mark's
stable panel ID and emit ordinary Set Panel State cases instead. The designer
owns the scene; the input and any workflow text/controls stay in composition.
"""
import re
from fractions import Fraction

from .core import NODE_PROPS, fail, fields, ident, ptr


SCENE_KINDS = {"box", "label", "paragraph", "icon", "image", "sparkline"}
GEOMETRY = {"x", "y", "w", "h"}
CHANNELS = {"x": "x", "y": "y", "width": "w", "height": "h"}
# A contained, passive visual scene cannot declare layout, interaction, or
# effects whose export can extend outside the authored geometry.
EXCLUDED = {
    "layout", "padding", "gap", "justify", "equalHeight", "columns", "columnGap", "rowGap", "children",
    "rotation", "shadow", "backdropBlur", "gradient", "aurora", "noise", "innerGlow",
}
NUMERIC_TEXT = re.compile(r"[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]{1,2})?")


def _integer(value, low, high, path):
    if type(value) is not int or not low <= value <= high:
        fail("E_VISUAL_RELATION", path, f"Expected an integer between {low} and {high}")
    return value


def _pair(value, path):
    if not isinstance(value, list) or len(value) != 2:
        fail("E_VISUAL_RELATION", path, "Expected two endpoints")
    return value


def _project(endpoints, level, steps):
    a, b = endpoints
    # Round half up without accumulating floats or creating fractional native geometry.
    return (2 * (a * (steps - level) + b * level) + steps) // (2 * steps)


def _inside(rect, w, h, path):
    if rect["x"] + rect["w"] > w or rect["y"] + rect["h"] > h:
        fail("E_VISUAL_RELATION", path, f"Visual geometry must stay within its {w}×{h} scene at every level")


def _state_id(level):
    return f"v{level}"


def _state_frame(state, w, h, children):
    return {"id": state, "root": {"type": "box", "layout": "stack", "id": "frame", "w": w, "h": h,
                                 "children": children}}


def _panel(node, rects, initial):
    left, top = min(t["x"] for t in rects), min(t["y"] for t in rects)
    w = max(t["x"] + t["w"] for t in rects) - left
    h = max(t["y"] + t["h"] for t in rects) - top
    # Axure renders the first declared state before any load event.
    order = [initial, *(i for i in range(len(rects)) if i != initial)]
    states = []
    for i in order:
        t = rects[i]
        shape = {**node, **t, "id": "mark", "x": t["x"] - left, "y": t["y"] - top}
        states.append(_state_frame(_state_id(i), w, h, [shape]))
    return {
        "id": node["id"], "name": node.get("name", node["id"]), "type": "dynamic-panel",
        "x": left, "y": top, "w": w, "h": h, "states": states,
    }


def _values(visual, low, high, steps, path):
    vp = ptr(path, "values")
    if "values" in visual:
        values = visual["values"]
        if not isinstance(values, list) or not 2 <= len(values) <= 101:
            fail("E_VISUAL_RELATION", vp, "Expected 2 to 101 explicit numeric text values")
    else:
        if not float(low).is_integer() or not float(high).is_integer() or not 1 <= high - low <= 100:
            fail("E_VISUAL_RELATION", ptr(path, "domain"),
                 "Give explicit values, or use integer domain endpoints at most 100 apart")
        values = [str(v) for v in range(int(low), int(high) + 1)]

    # Fractions keep declared decimal boundaries exact, so 0.3 does not
    # accidentally select the previous level. Numeric parsing is compile-time
    # only: the native runtime compares the provided input text directly.
    lower, upper = Fraction(str(low)), Fraction(str(high))
    levels, numeric = {}, {}
    for i, value in enumerate(values):
        p = ptr(vp, i)
        if not isinstance(value, str) or len(value) > 48 or not NUMERIC_TEXT.fullmatch(value):
            fail("E_VISUAL_RELATION", p, "Expected an exact decimal numeric text (no surrounding whitespace)")
        if value in levels:
            fail("E_VISUAL_RELATION", p, "Visual input texts must be distinct")
        number = Fraction(value)
        if not lower <= number <= upper:
            fail("E_VISUAL_RELATION", p, "Visual input value is outside the declared domain")
        levels[value] = (number - lower) * steps // (upper - lower)
        numeric[value] = number
    if len(set(levels.values())) < 2:
        fail("E_VISUAL_RELATION", vp, "Choose inputs that reach at least two different visual levels")
    return sorted(levels, key=lambda value: (numeric[value], value)), levels


def _alternatives(source_id, values):
    # A balanced OR of ordinary Text on Widget equals Text rows remains
    # editable in Axure's Condition Builder, with no formula or local alias.
    if len(values) == 1:
        return {"op": "==", "left": {"widget": source_id}, "right": values[0]}
    half = len(values) // 2
    return {"op": "||", "left": _alternatives(source_id, values[:half]),
            "right": _alternatives(source_id, values[half:])}


def _cases(source_id, values, levels, targets, initial):
    values_by_level = {}
    for value in values:
        values_by_level.setdefault(levels[value], []).append(value)
    # Explicit texts belonging to the initial level and unknown text can
    # share the last case. No changes are written back to the input.
    def actions(level):
        return [{"type": "set-panel-state", "target": {"ref": target}, "state": _state_id(level)}
                for target in targets]
    return [
        {"label": f"关联画面 · 档位 {level}（{texts[0]}）", "when": _alternatives(source_id, texts),
         "actions": actions(level)}
        for level, texts in values_by_level.items() if level != initial
    ] + [{"label": "初始读数或未识别输入：保留初始画面", "else": True, "actions": actions(initial)}]


def compile_visual_relation(visual, entries, width, path):
    """Return the scene plus optional presentation-only native input cases."""
    fields(visual, {"scene", "from", "domain", "values", "bindings", "steps", "mode"}, path)
    sp = ptr(path, "scene")
    fp = ptr(path, "from")
    source_id = ident(visual.get("from"), fp)
    source = next((block for block, _ in entries if block["id"] == source_id), None)
    if not source or source["role"] != "input" or source.get("multiline", False) is not False:
        fail("E_VISUAL_RELATION", fp, "The visual relation must observe an existing single-line input on this page")
    steps = _integer(visual.get("steps", 10), 2, 20, ptr(path, "steps"))
    mode = visual.get("mode", "live")
    if mode not in ("live", "frozen"):
        fail("E_VISUAL_RELATION", ptr(path, "mode"), "Choose live or frozen")
    dp = ptr(path, "domain")
    low, high = _pair(visual.get("domain"), dp)
    if any(type(v) not in (int, float) or not -1e12 <= v <= 1e12 for v in (low, high)) or high - low < 1e-9:
        fail("E_VISUAL_RELATION", dp, "Expected a finite, increasing numeric domain (magnitude ≤ 1e12, span ≥ 1e-9)")
    values, levels = _values(visual, low, high, steps, path)
    initial_text = source.get("value", "")
    if not isinstance(initial_text, str) or (initial_text != "" and initial_text not in levels):
        fail("E_VISUAL_RELATION", fp, "The source input's initial text must be empty or an exact declared value")
    initial = levels.get(initial_text, 0)

    scene = visual.get("scene")
    fields(scene, {"height", "nodes"}, sp)
    height = _integer(scene.get("height"), 120, 480, ptr(sp, "height"))
    np = ptr(sp, "nodes")
    nodes = scene.get("nodes")
    if not isinstance(nodes, list) or not 1 <= len(nodes) <= 24:
        fail("E_VISUAL_RELATION", np, "Expected 1 to 24 passive native nodes")
    by_id = {}
    node_paths = {}
    body_ids = {block["id"] for block, _ in entries}
    for i, node in enumerate(nodes):
        p = ptr(np, i)
        kind = node.get("type") if isinstance(node, dict) else None
        if not isinstance(kind, str) or kind not in SCENE_KINDS:
            fail("E_VISUAL_RELATION", ptr(p, "type"), "Use a passive box, label, paragraph, icon, image, or sparkline")
        allowed = {"type", "id", "name"} | GEOMETRY | (NODE_PROPS[kind] - EXCLUDED)
        # RP/1 box normally takes alignment and wrap fields; a passive shape has no children to lay out.
        if kind == "box":
            allowed -= {"align", "wrap"}
        fields(node, allowed, p)
        node_id = ident(node.get("id"), ptr(p, "id"))
        if node_id in by_id or node_id in body_ids or node_id.startswith("Composition"):
            fail("E_VISUAL_RELATION", ptr(p, "id"), "Scene IDs must be distinct from each other and from composition IDs")
        for prop in GEOMETRY:
            _integer(node.get(prop), 0 if prop in ("x", "y") else 1, 2048, ptr(p, prop))
        _inside(node, width, height, p)
        by_id[node_id] = node
        node_paths[node_id] = p

    bp = ptr(path, "bindings")
    bindings = visual.get("bindings")
    if not isinstance(bindings, list) or not 1 <= len(bindings) <= 16:
        fail("E_VISUAL_RELATION", bp, "Expected 1 to 16 geometry bindings")
    groups = {}
    for i, binding in enumerate(bindings):
        p = ptr(bp, i)
        fields(binding, {"target", "channel", "range"}, p)
        target = ident(binding.get("target"), ptr(p, "target"))
        if target not in by_id or by_id[target]["type"] != "box":
            fail("E_VISUAL_RELATION", ptr(p, "target"), "Bind geometry only on a box in this scene")
        mark = by_id[target]
        paint = lambda v: isinstance(v, str) and v.strip().lower() not in ("", "transparent", "none")
        if mark.get("opacity") == 0 or not (paint(mark.get("fill")) or
                (paint(mark.get("stroke")) and mark.get("strokeWidth", 1) != 0)):
            fail("E_VISUAL_RELATION", ptr(p, "target"), "A bound box needs a visible fill or stroke")
        channel = binding.get("channel")
        if not isinstance(channel, str) or channel not in CHANNELS:
            fail("E_VISUAL_RELATION", ptr(p, "channel"), "Choose x, y, width, or height")
        props = groups.setdefault(target, {})
        prop = CHANNELS[channel]
        if prop in props:
            fail("E_VISUAL_RELATION", ptr(p, "channel"), "A node channel may be bound only once")
        rp = ptr(p, "range")
        edges = tuple(_integer(v, 0 if prop in ("x", "y") else 1, 2048, ptr(rp, j))
                      for j, v in enumerate(_pair(binding.get("range"), rp)))
        if edges[0] == edges[1]:
            fail("E_VISUAL_RELATION", rp, "The range must express an actual change")
        props[prop] = edges
    if len(groups) > 8:
        fail("E_VISUAL_RELATION", bp, "Bind at most eight distinct scene nodes")

    children, rects_by_target = [], {}
    for node_id, node in by_id.items():
        # Existing RP/1 rectangular boxes become native shapes only when they have no children.
        node = {**node, **({"children": []} if node["type"] == "box" else {})}
        if node_id in groups:
            rects = []
            for level in range(steps + 1):
                rect = {prop: _project(groups[node_id][prop], level, steps) if prop in groups[node_id] else node[prop]
                        for prop in GEOMETRY}
                _inside(rect, width, height, node_paths[node_id])
                rects.append(rect)
            rects_by_target[node_id] = rects
            node = _panel(node, rects, initial)
        children.append(node)

    reachable = {
        tuple(tuple(rects[level][k] for k in ("x", "y", "w", "h")) for rects in rects_by_target.values())
        for level in set(levels.values())
    }
    if len(reachable) < 2:
        fail("E_VISUAL_RELATION", bp, "Reachable input levels must produce different editable geometry")

    return ({"type": "box", "id": "CompositionVisualScene", "name": "关联画面",
             "layout": "stack", "w": width, "h": height, "children": children},
            source_id, _cases(source_id, values, levels, list(groups), initial) if mode == "live" else None)


def attach_visual_relation(root, source_id, cases, path):
    """Check generated IDs and append only the visual change event to the input."""
    sources, scene_found, business_nodes = [], [], set()

    def visit(node):
        if not isinstance(node, dict):
            return
        node_id = node.get("id")
        if node_id == "CompositionVisualScene":
            scene_found.append(node)
            return
        business_nodes.add(node_id)
        if node_id == source_id and node.get("type") == "input":
            sources.append(node)
        children = node.get("children")
        if isinstance(children, list):
            for child in children:
                visit(child)

    visit(root)
    if len(sources) != 1 or len(scene_found) != 1:
        fail("E_VISUAL_RELATION", path, "The scene requires a single native source input in the compiled composition")
    for idx, node in enumerate(scene_found[0]["children"]):
        if node["id"] in business_nodes:
            fail("E_VISUAL_RELATION", ptr(ptr(ptr(ptr(path, "scene"), "nodes"), idx), "id"),
                 "Scene ID collides with a generated business node")
    if cases is not None:
        events = sources[0].setdefault("on", {})
        if "change" in events or "onChange" in sources[0]:
            fail("E_VISUAL_RELATION", ptr(path, "from"), "The source change event already has an owner")
        events["change"] = {"cases": cases}


def compile_bar_chart(node, path):
    """Represent same-unit snapshots in one native panel with a shared zero origin."""
    fields(node, {"type", "id", "name", "x", "y", "w", "h", "categories", "series",
                  "maximum", "unit", "accent", "track", "ink", "axisColor", "ticks"}, path)
    wid = ident(node.get("id"), ptr(path, "id"))
    w = _integer(node.get("w"), 360, 2048, ptr(path, "w"))
    h = _integer(node.get("h"), 100, 1200, ptr(path, "h"))
    labels, series, unit = node.get("categories"), node.get("series"), node.get("unit")
    ceiling = _integer(node.get("maximum"), 1, 1_000_000, ptr(path, "maximum"))
    if not isinstance(labels, list) or not 1 <= len(labels) <= 12 or not all(isinstance(v, str) and v.strip() for v in labels):
        fail("E_VISUAL_RELATION", ptr(path, "categories"), "Use 1–12 category labels")
    if not isinstance(unit, str) or not unit.strip():
        fail("E_VISUAL_RELATION", ptr(path, "unit"), "Declare the shared unit of every series")
    if not isinstance(series, dict) or not 2 <= len(series) <= 12:
        fail("E_VISUAL_RELATION", ptr(path, "series"), "Use 2–12 named chart states")
    divisions = _integer(node.get("ticks", 0), 0, 10, ptr(path, "ticks"))
    graph_height = h - (31 if divisions else 0)
    pitch = graph_height // len(labels)
    if pitch < 30:
        fail("E_VISUAL_RELATION", ptr(path, "h"), "Give each bar at least 30 px")
    origin, value_room = 148, 104
    plot = w - origin - value_room
    states = []
    for state, values in series.items():
        sp = ptr(ptr(path, "series"), state)
        ident(state, sp)
        if not isinstance(values, list) or len(values) != len(labels):
            fail("E_VISUAL_RELATION", sp, "Each categories entry requires one numeric value")
        children = []
        if divisions:
            line_color = node.get("axisColor", "#E6E9EF")
            for i in range(divisions + 1):
                tick_x = origin + round(plot * i / divisions)
                tick_value = round(ceiling * i / divisions)
                children.extend([
                    {"type":"box", "id":f"{state}Grid{i}", "fill":line_color,
                     "x":tick_x, "y":0, "w":1, "h":graph_height},
                    {"type":"label", "id":f"{state}Tick{i}", "text":str(tick_value),
                     "x":tick_x - 18, "y":graph_height + 3, "w":36, "h":22,
                     "fontSize":11, "align":"center", "verticalAlignment":"middle",
                     "color":node.get("ink", "#43525A")},
                ])
        for i, (category, value) in enumerate(zip(labels, values)):
            value = _integer(value, 0, ceiling, ptr(sp, i))
            y = pitch * i
            label_style = {"fontSize": 14, "color": node.get("ink", "#43525A"),
                           **({"verticalAlignment": "middle"} if divisions else {})}
            children.extend([
                {"type": "label", "id": f"{state}Category{i}", "text": category,
                 "x": 0, "y": y, "w": origin - 12, "h": 28, **label_style},
                *([] if divisions else [{"type":"box", "id":f"{state}Track{i}", "fill":node.get("track", "#E7ECEA"),
                                         "x":origin, "y":y + 7, "w":plot, "h":14, "radius":6}]),
                {"type": "label", "id": f"{state}Value{i}", "text": f"{value} {unit}",
                 "x": origin + plot + 14, "y": y, "w": value_room - 14, "h": 28, "align": "right", **label_style},
            ])
            width = (2 * value * plot + ceiling) // (2 * ceiling)
            if width:
                children.append({"type": "box", "id": f"{state}Bar{i}", "fill": node.get("accent", "#286454"),
                                 "x": origin, "y": y + 7, "w": width, "h": 14, "radius": 6})
        states.append(_state_frame(state, w, h, children))
    return {"type": "dynamic-panel", "id": wid, "name": node.get("name", wid), "w": w, "h": h,
            **{key: node[key] for key in ("x", "y") if key in node}, "states": states}
