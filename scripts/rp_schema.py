"""Editor source-shape schema shared with the compiler vocabulary.

Check remains authoritative for expression types, dynamic component arguments,
references, row scope, dataset columns and target-specific behavior support.
"""
import json
from pathlib import Path
from rp_language import (
    NODE_PROPS, ACTION_PROPS, GEOMETRY, THEMES, EVENTS, EVENT_SHORTHANDS, DRAG_MODES, MOVE_MODES, MOVE_EASINGS, WIDGET_GEOM_ACCESSORS, BOUND_OPS, PANEL_ANIMATIONS, PANEL_GESTURES, PANEL_MODES,
    MACRO_PROPS, MACRO_ITEM_PROPS, DEVICE_CANVAS_PRESETS, MAX_FONT_SIZE,
    OPTION_KINDS, STATE_STYLE_KEYS,
    CARD_CONTENT_KEYS, CARD_CONTENT_OPTIONS, BOX_TEXT_STYLE_KEYS, BOX_TEXT_CONTAINER_KEYS, NODE_SOURCE_ALIASES,
)

from rplang.composition import COMPOSITION_CONTRACT
from rplang.paired_comparison import COMPARISON_CONTRACT
from rplang.core import (
    COLOR_TOKENS, COLOR_TOKEN_ALIASES, FONT_SIZE_TOKENS, FONT_WEIGHT_TOKENS,
    SPACING_TOKENS, RADIUS_TOKENS,
)


def authoring_token_catalog():
    """The published guidance is a build artifact, not a runtime compiler job."""
    return dict(fontSize=FONT_SIZE_TOKENS, fontWeight=FONT_WEIGHT_TOKENS,
                spacing=SPACING_TOKENS, radius=RADIUS_TOKENS,
                colorTokens=sorted({"$"+color for color in COLOR_TOKENS} | set(COLOR_TOKEN_ALIASES)),
                themes=sorted(THEMES), devices={key: [device["w"], device["h"]]
                                               for key, device in DEVICE_CANVAS_PRESETS.items()})


# 键序必须显式确定：references/rp-language.schema.json 逐字节入库，
# 而 set 的迭代序会随编译进程的哈希种子变化（并烤进 __pycache__）。
def language_schema():
    def ref(name):
        return {"$ref": "#/$defs/" + name}

    def obj(properties, required=()):
        return {"type": "object", "properties": properties, "required": list(required), "additionalProperties": False}

    def array(items, minimum=0):
        return {"type": "array", "items": items, "minItems": minimum}

    def either(*choices):
        return {"anyOf": list(choices)}

    text = ref("text")
    nonempty = ref("nonempty")
    ident = ref("ident")
    number = ref("number")
    positive_int = ref("positiveInt")
    nonnegative_int = ref("nonnegativeInt")
    scalar = {"type": ["string", "number", "boolean"]}
    compile_expr = {"oneOf": [obj({"$": text}, ["$"]), obj({"format": text}, ["format"]), obj({"expr": text}, ["expr"])]}
    defs = {
        "text": {"type": "string"},
        "nonempty": {"type": "string", "minLength": 1},
        "ident": {"type": "string", "pattern": "^[A-Za-z_][A-Za-z0-9_-]*$"},
        "number": {"type": "number"},
        "positiveInt": {"type": "integer", "minimum": 1},
        "nonnegativeInt": {"type": "integer", "minimum": 0},
        "nonnegativeNumber": {"type": "number", "minimum": 0},
        "boolean": {"type": "boolean"},
        "tokenVar": {"type": "string", "pattern": "^\\$[A-Za-z_][A-Za-z0-9_.-]*$"},
        "compileExpression": compile_expr,
        "reference": either(nonempty, obj({"ref": nonempty}, ["ref"])),
        "size": either(ref("nonnegativeNumber"), {"enum": ["fill", "hug", "auto"]}, ref("compileExpression")),
        "dataValue": either(scalar, array(ref("dataValue")), {"type": "object", "additionalProperties": ref("dataValue")}),
    }
    defs["runtime"] = {"oneOf": [scalar,
        obj({"variable": ident}, ["variable"]), obj({"widget": ref("reference"), "accessor": {"enum": ["text", "value", "checked", "selected", "state", *WIDGET_GEOM_ACCESSORS]}}, ["widget"]),
        obj({"item": ident}, ["item"]), obj({"caller": ident}, ["caller"]),
        obj({"op": {"enum": ["+", "-", "*", "/", "==", "!=", ">", "<", ">=", "<=", "&&", "||"]}, "left": ref("value"), "right": ref("value")}, ["op", "left", "right"]),
        obj({"fn": {"enum": ["text", "number", "not", "lower", "upper", "length", "concat", "contains", "remove", "isOver", "isNotOver"]}, "args": array(either(ref("value"), obj({"widget": ref("reference")}, ["widget"])), 1)}, ["fn", "args"])]}
    defs["value"] = either(ref("runtime"), ref("compileExpression"))
    runtime_object = {"allOf": [ref("runtime"), {"type": "object"}]}
    defs["booleanValue"] = either(ref("boolean"), {"type": "string", "pattern": "^(?:=(?!=)|\\[\\[)"}, ref("compileExpression"), runtime_object)
    defs["textValue"] = either(text, ref("compileExpression"), runtime_object)
    defs["numericExpr"] = either(ref("nonnegativeNumber"), ref("tokenVar"), ref("compileExpression"))
    defs["stringExpr"] = either(text, ref("compileExpression"))
    defs["coordExpr"] = either(number, ref("compileExpression"))
    defs["fontSize"] = either({"type": "number", "exclusiveMinimum": 0, "maximum": MAX_FONT_SIZE}, ref("tokenVar"), ref("compileExpression"))
    defs["rotation"] = either(number, ref("tokenVar"), ref("compileExpression"))
    defs["padding"] = either(ref("nonnegativeNumber"), {"type": "array", "items": ref("nonnegativeNumber"), "minItems": 1, "maxItems": 4, "not": {"minItems": 3, "maxItems": 3}}, ref("compileExpression"))
    defs["adaptive"] = {"type": "object", "propertyNames": ident, "additionalProperties": obj({
        "x": number, "y": number, "w": ref("nonnegativeNumber"), "h": ref("nonnegativeNumber")})}
    defs["sizePair"] = {"type": "array", "items": ref("size"), "minItems": 2, "maxItems": 2}
    defs["sizeOrNumeric"] = either(ref("sizePair"), ref("numericExpr"))
    defs["children"] = array(ref("node"))
    defs["slots"] = {"type": "object", "additionalProperties": either(ref("node"), ref("children"))}
    defs["options"] = array(nonempty, 1)
    defs["maxLength"] = {"type": "integer", "minimum": 0, "maximum": 2147483647}
    defs["selectedIndices"] = {**array(nonnegative_int), "uniqueItems": True}
    defs["tabOrNavBar"] = either({"type": "object"}, {"const": False})
    defs["easing"] = {"enum": list(MOVE_EASINGS)}
    boolean_t = ref("boolean")
    numeric = ref("numericExpr")
    string_expr = ref("stringExpr")
    def enum_expr(choices):
        return either({"enum": choices}, ref("compileExpression"))
    for def_name, choices in (
        ("layout", ["row", "column", "stack", "grid"]),
        ("justify", ["start", "center", "end", "space-between", "space-around", "space-evenly", "around", "evenly"]),
        ("alignBox", ["start", "center", "end", "stretch"]),
        ("alignText", ["left", "center", "right"]),
        ("alignX", ["left", "center", "right"]),
        ("pin", ["top", "bottom", "left", "right"]),
        ("variant", ["primary", "secondary", "outline", "soft", "danger", "glass", "ghost"]),
        ("activeIndicator", ["none", "underline", "dot"]),
        ("activeVariant", ["primary", "brand", "secondary", "outline", "ghost", "soft", "danger", "success", "warning", "error"]),
        ("direction", ["horizontal", "vertical"]),
    ):
        defs[def_name] = enum_expr(choices)
    defs["src"] = either(nonempty, ref("compileExpression"))
    defs["aurora"] = either(boolean_t, array(text), ref("compileExpression"))
    defs["borderSides"] = either(text, array(text))
    padding = ref("padding")
    adaptive = ref("adaptive")
    event_value = ref("eventValue")
    common = {"id": ident, "name": text, "on": ref("events"), "font": nonempty, "when": ref("value"), "adaptive": adaptive,
              "goto": ident, "link": ident, "navigate": ident,
              "size": ref("sizePair"),
              **{k: event_value for k, event in EVENT_SHORTHANDS.items() if event not in PANEL_GESTURES and event != "itemload"},
              **{k: ref("size") if k in {"w", "h"} else string_expr if k == "anchor" else ref("coordExpr") if k in {"x", "y", "right", "bottom"} else numeric for k in sorted(GEOMETRY)}}
    position_ratio = {"type": "number", "minimum": 0, "maximum": 1}
    defs["imageFocus"] = obj({"x": position_ratio, "y": position_ratio})
    defs["panelBackdrop"] = obj({"fill": string_expr, "src": ref("src")})
    defs["panelState"] = {
        "type": "object",
        "properties": {
            "id": ident, "state": ident, "name": text, "title": text, "label": text,
            "root": ref("node"), "children": ref("children"), "backdrop": ref("panelBackdrop"),
            "layout": ref("layout"),
            "w": ref("size"), "h": ref("size"), "gap": numeric, "padding": padding,
            "align": ref("alignBox"),
            "justify": ref("justify"),
            "fill": string_expr, "bg": string_expr, "background": string_expr,
            "stroke": string_expr, "borderColor": string_expr,
            "strokeWidth": numeric, "borderWidth": numeric,
            "radius": numeric, "rounded": numeric, "borderRadius": numeric,
            "columns": positive_int, "equalHeight": boolean_t,
        },
        "anyOf": [
            {"required": ["id", "root"]},
            {"required": ["id", "children"]},
            {"required": ["state", "root"]},
            {"required": ["state", "children"]},
        ],
        "additionalProperties": False,
    }
    defs["states"] = array(ref("panelState"), 1)
    special = {
        "activeIndicator": ref("activeIndicator"),
        "activeVariant": ref("activeVariant"),
        "itemFlex": numeric,
        "children": ref("children"), "states": ref("states"),
        "template": ref("node"), "master": ref("node"), "detail": ref("node"), "dataset": ident, "key": ident, "as": ident,
        "slots": ref("slots"),
        "rowHeight": positive_int, "pageSize": positive_int, "rowGap": nonnegative_int,
        "layout": ref("layout"), "justify": ref("justify"),
        "native": {"const": True}, "equalHeight": boolean_t, "columns": positive_int, "tableColumns": positive_int, "padding": padding,
        "variant": ref("variant"),
        "wrap": boolean_t, "smooth": boolean_t,
        "italic": boolean_t, "underline": boolean_t, "strikethrough": boolean_t,
        "aurora": ref("aurora"),
        "spans": array({"type": "object"}), "points": array(number),
        "borderSides": ref("borderSides"), "shadow": ref("dataValue"),
        "direction": ref("direction"), "src": ref("src"),
        "fullWidth": boolean_t, "fit": {"enum": ["stretch", "cover"]}, "focus": ref("imageFocus"),
        "fixed": obj({"horizontal": {"enum": ["left", "center", "right"]},
                      "vertical": {"enum": ["top", "center", "bottom"]}, "keepInFront": boolean_t,
                      "marginX": numeric, "marginY": numeric}),
        "corners": {**array({"enum": ["topLeft", "topRight", "bottomRight", "bottomLeft"]}), "uniqueItems": True},
        "gradient": either(string_expr, obj({"type": {"enum": ["linear", "radial"]}, "angle": numeric,
                           "center": ref("imageFocus"), "from": string_expr, "to": string_expr,
                           "stops": array(either(string_expr, obj({"color": string_expr, "offset": position_ratio}, ["color"])), 2)})),
    }
    numeric_fields = {"x", "y", "flex", "gap", "columnGap", "fontSize", "fontWeight", "lineGap", "lineHeight", "radius", "headerHeight", "headerRadius", "rowRadius", "tableGap", "inputHeight", "inputRadius", "titleFontSize", "submitHeight", "labelWidth", "headerFontSize", "headerFontWeight", "width", "listWidth", "masterWidth", "bodyHeight"}

    def property_shape(name):
        if name in {"fontSize", "titleFontSize", "headerFontSize", "valueFontSize"}:
            return ref("fontSize")
        if name in {"alignX", "pin"}:
            return ref("alignX" if name == "alignX" else "pin")
        if name in {"afterGap", "pinGap"}:
            return numeric
        if name == "adaptive":
            return adaptive
        if name == "size":
            return ref("sizeOrNumeric")
        if name == "rotation":
            return ref("rotation")
        if name in {"weight", "textPaddingX", "letterSpacing", "opacity", "strokeWidth", "backdropBlur", "noise", "innerGlow", "max", "barHeight", "trackHeight"}:
            return numeric
        if name in {"visible", "hidden", "showValue", "darkIsland", "showHomeIndicator"}:
            return boolean_t
        if name in {"checked", "selected", "disabled", "multiple", "multiline", "readOnly"}:
            return boolean_t
        if name == "options":
            return ref("options")
        if name == "maxLength":
            return ref("maxLength")
        if name == "selectedIndex":
            return nonnegative_int
        if name == "selectedIndices":
            return ref("selectedIndices")
        if name in {"group", "selectionGroup"}:
            return text
        if name == "styles":
            return ref("nodeStyles")
        if name == "percent":
            return ref("value")
        if name in {"tabBar", "navBar"}:
            return ref("tabOrNavBar")
        if name in {"onBack", "onRight"}:
            return event_value
        if name in {"w", "h", "repeaterHeight"}:
            return ref("size")
        if name in special:
            return special[name]
        if name in numeric_fields:
            return numeric
        if name in {"text", "value", "filterWhere", "baseWhere", "when", "nextWhen", "guard"}:
            return ref("value")
        return string_expr

    defs["nodeStateStyle"] = obj({key: property_shape(key) for key in sorted(STATE_STYLE_KEYS)})
    defs["nodeStyles"] = obj({state: ref("nodeStateStyle") for state in ("hover", "selected", "disabled", "focused")})

    def node_variants(kind, props, required=()):
        props = {**props, "visible": boolean_t, "hidden": boolean_t}
        if kind in {"dynamic-panel", "panel", "use"}:
            props.update({key: event_value for key, event in EVENT_SHORTHANDS.items() if event in PANEL_GESTURES})
        if kind in {"repeater", "use"}:
            props["onItemLoad"] = event_value
        props.update({alias: props[canonical] for alias, canonical in NODE_SOURCE_ALIASES.items() if canonical in props})
        standard = obj({"type": {"const": kind}, **props}, ["type", "id", *required])
        shorthand_props = {k: v for k, v in props.items() if k != "type"}
        shorthand_props[kind] = ident
        shorthand = obj(shorthand_props, [kind, *required])
        return [standard, shorthand]

    by_type = {}
    by_short = {}

    def add_variants(kind, variants):
        standard, shorthand = variants
        by_type.setdefault(kind, []).append(standard)
        by_short.setdefault(kind, []).append(shorthand)
        nodes.extend(variants)

    xy = {"x": number, "y": number}
    handle = obj(xy, ["x", "y"])
    anchor = obj({**xy, "in": handle, "out": handle}, ["x", "y"])
    ring = obj({"closed": {"type": "boolean"}, "hole": {"type": "boolean"},
                "points": array(anchor, 2)}, ["points"])
    extent = {"type": "number", "exclusiveMinimum": 0}
    defs["pathGeometry"] = obj({
        "subpaths": array(ring, 1), "fillRule": {"enum": ["nonzero", "evenodd"]},
        "viewBox": obj({**xy, "w": extent, "h": extent}, ["x", "y", "w", "h"]),
    }, ["subpaths"])
    # Contract field sets have no semantic order; sort before serializing across Python versions.
    nodes = []
    for kind, fields in NODE_PROPS.items():
        props = {**common, **{k: property_shape(k) for k in sorted(fields)}}
        if "fontSize" not in fields:
            props.pop("font")
        if kind in {"box", "card"}:
            props["align"] = ref("alignBox")
        elif "align" in fields:
            props["align"] = ref("alignText")
        required = ["dataset", "template"] if kind == "repeater" else ["states"] if kind == "dynamic-panel" else ["src"] if kind == "image" else ["options"] if kind in OPTION_KINDS else []
        if kind == "path":
            props["points"] = ref("pathGeometry")
            required = ["points"]
        add_variants(kind, node_variants(kind, props, required))
    base_props = {shape["properties"]["type"]["const"]: {key: value for key, value in shape["properties"].items() if key != "type"}
                  for shape in nodes if "type" in shape["properties"]}
    canonical_box_fields = set(base_props["box"])
    # These source shapes are consumed by the same normalizer that handles
    # content sugar before canonical AST validation.
    box_label_variants = node_variants("box", base_props["label"], ["text"])
    for shape in box_label_variants:
        shape["not"] = {"anyOf": [{"required": [key]} for key in ("children",) + BOX_TEXT_CONTAINER_KEYS]}
    add_variants("box", box_label_variants)
    text_box_props = {**base_props["box"], "text": base_props["label"]["text"],
                      **{key: base_props["label"][key] for key in BOX_TEXT_STYLE_KEYS}}
    text_box_variants = node_variants("box", text_box_props, ["text"])
    for shape in text_box_variants:
        shape["not"] = {"required": ["children"]}
        shape["anyOf"] = [{"required": [key]} for key in BOX_TEXT_CONTAINER_KEYS]
    add_variants("box", text_box_variants)
    card_content_props = {**base_props["card"], **{key: property_shape(key) for key in CARD_CONTENT_KEYS + CARD_CONTENT_OPTIONS}}
    card_content_variants = node_variants("card", card_content_props)
    for shape in card_content_variants:
        shape["anyOf"] = [{"required": [key]} for key in CARD_CONTENT_KEYS]
    add_variants("card", card_content_variants)
    droplist_props = {**common, **{key: property_shape(key) for key in sorted(NODE_PROPS["combobox"])}}
    droplist_props["align"] = ref("alignText")
    add_variants("droplist", node_variants("droplist", droplist_props, ["options"]))
    for alias in ("row", "column", "grid", "stack"):
        props = {**common, **{k: property_shape(k) for k in sorted(NODE_PROPS["box"])}}
        props.pop("font")
        props["align"] = ref("alignBox")
        add_variants(alias, node_variants(alias, props))
    panel_alias_props = {**common, **{k: property_shape(k) for k in sorted(NODE_PROPS["dynamic-panel"])}}
    panel_alias_props.pop("font", None)
    add_variants("panel", node_variants("panel", panel_alias_props, ["states"]))
    repeat_props = {k: common[k] for k in sorted({"id", "size"} | GEOMETRY)}
    repeat_props.update({k: special[k] for k in ("dataset", "as", "key", "template")})
    add_variants("repeat", node_variants("repeat", repeat_props, ["dataset", "template"]))
    when_props = {k: common[k] for k in sorted({"id", "size"} | GEOMETRY)}
    when_props.update({"condition": ref("value"), "then": ref("node"), "else": ref("node"), "layout": special["layout"], "gap": numeric})
    add_variants("when", node_variants("when", when_props, ["condition", "then"]))
    # Inline component argument names are declared by the source's components map.
    # JSON Schema cannot validate those cross-object names; check does so strictly.
    use_props = {"id": ident, "component": ident, "args": {"type": "object", "additionalProperties": ref("dataValue")}}
    use_variants = node_variants("use", use_props, ["component"])
    for variant in use_variants:
        variant["additionalProperties"] = ref("dataValue")
    add_variants("use", use_variants)
    inline_use = obj({"use": ident, "id": ident, "args": {"type": "object", "additionalProperties": ref("dataValue")}}, ["use", "id"])
    inline_use["additionalProperties"] = ref("dataValue")
    by_short.setdefault("use", []).append(inline_use)
    nodes.append(inline_use)

    macro_required = {
        "data-table": ["dataset", "columns"],
        "searchable-list": ["dataset", "searchField", "template"],
        "form-card": ["fields"],
        "kv-list": ["items"],
        "detail-card": ["items"],
        "wizard-card": ["steps"],
        "master-detail": ["detail"],
        "carousel": ["slides"],
    }
    for kind, fields in MACRO_PROPS.items():
        props = {k: common[k] if k in common else property_shape(k) for k in sorted(fields) if k != "type"}
        for name in ("onSubmit", "onRowClick", "onComplete"):
            if name in props:
                props[name] = event_value
        if "rowOn" in props:
            props["rowOn"] = ref("events")
        for list_name, item_fields in MACRO_ITEM_PROPS.get(kind, {}).items():
            item_props = {k: property_shape(k) for k in sorted(item_fields)}
            for name in ("id", "headerId"):
                if name in item_props:
                    item_props[name] = ident
            for name in ("on", "onClick", "onNext"):
                if name in item_props:
                    item_props[name] = ref("events") if name == "on" else event_value
            for name in ("cell", "root", "body"):
                if name in item_props:
                    item_props[name] = ref("node")
            if "all" in item_props:
                item_props["all"] = boolean_t
            if kind in ("searchable-list", "master-detail") and list_name == "filters":
                item = either(text, obj(item_props))
            elif kind == "carousel" and list_name == "slides":
                item = either(text, obj(item_props))
            else:
                item = obj(item_props)
            if kind == "form-card":
                item["properties"]["h"] = {"type": "number", "minimum": 0}
            if list_name == "filters":
                props[list_name] = either({"const": "auto"}, array(item, 0))
            else:
                props[list_name] = array(item, 1)
        if kind in ("kv-list", "detail-card"):
            props["rowHeight"] = {"type": "number", "minimum": 4}
        add_variants(kind, node_variants(kind, props, macro_required.get(kind, [])))

    # 用 O(1) if/then 判别器替代扁平 60 分支 anyOf，避免递归容器子树触发 O(K^depth) 指数级回溯。
    prop_owners = {}
    for kind, items in by_short.items():
        for shape in items:
            for prop_name in shape.get("properties", {}):
                if prop_name != kind:
                    prop_owners.setdefault(prop_name, set()).add(kind)

    def node_branch(items):
        return items[0] if len(items) == 1 else {"anyOf": items}

    node_rules = [
        {"if": {"required": ["type"], "properties": {"type": {"const": kind}}}, "then": node_branch(items)}
        for kind, items in sorted(by_type.items())
    ]
    for kind, items in sorted(by_short.items()):
        owners = set(prop_owners.get(kind, ()))
        if kind != "use":
            owners.add("use")
        blockers = [{"required": ["type"]}, *[{"required": [owner]} for owner in sorted(owners)]]
        guard = blockers[0] if len(blockers) == 1 else {"anyOf": blockers}
        node_rules.append({"if": {"not": guard, "required": [kind]}, "then": node_branch(items)})

    defs["node"] = {
        "type": "object",
        "anyOf": [
            {"required": ["type"], "properties": {"type": {"enum": sorted(by_type)}}},
            *[{"not": {"required": ["type"]}, "required": [kind]} for kind in sorted(by_short)],
        ],
        "allOf": node_rules,
    }

    actions = []
    for kind, fields in ACTION_PROPS.items():
        props = {"type": {"const": kind}}
        for name in sorted(fields):
            props[name] = ref("reference") if name == "target" else ref("value") if name in {"text", "value", "where"} else array({"type": "object", "additionalProperties": ref("value")}, 1) if name == "rows" else {"type": "object", "minProperties": 1, "additionalProperties": ref("value")} if name == "set" else nonnegative_int if name == "ms" else either({"enum": ["next", "previous", "first", "last"]}, positive_int) if name == "page" and kind == "data-page" else text
        if kind in {"set-check", "set-selected"}:
            props["checked" if kind == "set-check" else "selected"] = either(ref("booleanValue"), {"const": "toggle"})
        if kind == "set-option":
            props["value"] = ref("textValue")
        optional = {"direction"} if kind == "data-sort" else {"name"} if kind in {"data-filter", "data-clear-filter"} else set()
        if kind == "open-link":
            props["window"] = {"enum": ["current", "new"]}
            optional = {"window"}
        if kind == "raise-event":
            optional = {"event"}
        if kind == "set-adaptive-view":
            props["view"] = nonempty
        if kind == "scroll-to":
            props["direction"] = {"enum": ["horizontal", "vertical", "both"]}
            props["duration"] = {"type": "number", "minimum": 0}
            props["easing"] = {"enum": list(MOVE_EASINGS)}
            optional = {"direction", "duration", "easing"}
        if kind == "rotate":
            props["degree"] = ref("value")
            props["rotateType"] = {"enum": ["delta", "location"]}
            props["clockwise"] = {"type": "boolean"}
            props["duration"] = {"type": "number", "minimum": 0}
            props["easing"] = {"enum": list(MOVE_EASINGS)}
            props["anchor"] = text
            optional = {"degree", "rotateType", "clockwise", "duration", "easing", "anchor"}
        if kind == "set-opacity":
            props["opacity"] = ref("value")
            props["duration"] = {"type": "number", "minimum": 0}
            props["easing"] = {"enum": list(MOVE_EASINGS)}
            optional = {"duration", "easing"}
        if kind == "set-image":
            optional = {"mouseover", "mousedown", "selected", "disabled"}
        if kind == "set-size":
            props["width"] = ref("value")
            props["height"] = ref("value")
            props["duration"] = {"type": "number", "minimum": 0}
            optional = {"duration", "easing", "anchor"}
        if kind == "set-panel-state":
            props.update({"state": ident, "mode": {"enum": list(PANEL_MODES)},
                          "loop": {"type": "boolean"}, "repeatSkipFirst": {"type": "boolean"},
                          "repeatInterval": {**positive_int, "maximum": 2147483647}})
            for phase in ("enter", "exit"):
                props[phase + "Animation"] = {"enum": list(PANEL_ANIMATIONS)}
                props[phase + "Duration"] = {**nonnegative_int, "maximum": 2147483647}
            optional = fields - {"target"}
        if kind == "move":
            bound_edge = either(ref("value"), obj({"op": {"enum": list(BOUND_OPS)}, "value": ref("value")}, ["value"]))
            props["mode"] = {"enum": list(MOVE_MODES)}
            props["x"] = ref("value")
            props["y"] = ref("value")
            props["duration"] = {"type": "number", "minimum": 0}
            props["easing"] = {"enum": list(MOVE_EASINGS)}
            props["bounds"] = obj({
                "within": ref("reference"),
                "left": bound_edge,
                "right": bound_edge,
                "top": bound_edge,
                "bottom": bound_edge,
            })
            optional = {"x", "y", "duration", "easing", "bounds"}
        if kind == "data-sort":
            props["direction"] = {"enum": ["ascending", "descending", "asc", "desc"]}
        if kind == "data-add":
            props["row"] = either({"type": "object", "additionalProperties": ref("value")}, props["rows"])
            action = obj(props, ["type", "target"])
            action["oneOf"] = [{"required": ["rows"], "not": {"required": ["row"]}}, {"required": ["row"], "not": {"required": ["rows"]}}]
        else:
            action = obj(props, ["type", *sorted(fields - optional)])
        if kind == "set-panel-state":
            action["oneOf"] = [{"required": ["state"], "not": {"required": ["mode"]}},
                               {"required": ["mode"], "not": {"required": ["state"]}}]
            action["dependentRequired"] = {"repeatSkipFirst": ["repeatInterval"],
                                           "enterDuration": ["enterAnimation"], "exitDuration": ["exitAnimation"]}
            action["allOf"] = [{
                "if": {"anyOf": [{"required": [key]} for key in ("loop", "repeatInterval")]},
                "then": {"required": ["mode"], "properties": {"mode": {"enum": ["next", "previous"]}}},
            }]
            for phase in ("enter", "exit"):
                action["allOf"].append({
                    "if": {"required": [phase + "Duration"]},
                    "then": {"properties": {phase + "Animation": {"not": {"const": "none"}}}},
                })
            action["allOf"].append({
                "if": {"required": ["mode"], "properties": {"mode": {"const": "current"}}},
                "then": {"not": {"anyOf": [{"required": [phase + "Animation"]} for phase in ("enter", "exit")]}},
            })
        actions.append(action)
    actions.extend([
        obj({"rule": ident}, ["rule"]), obj({"type": {"const": "apply-rule"}, "rule": ident}, ["type", "rule"]),
        obj({"op": ident}, ["op"]),
        obj({"set": {"type": "object", "minProperties": 1, "additionalProperties": ref("value")}}, ["set"]),
        obj({"set-variable": ident, "value": ref("value")}, ["set-variable", "value"]),
        obj({"goto": ident}, ["goto"]),
    ])
    for key in ("state", "set-state"):
        actions.append(obj({key: either({"type": "array", "prefixItems": [nonempty, ident], "items": False, "minItems": 2}, {"type": "string", "pattern": "^.+\\..+$"})}, [key]))
    for key in ("show", "hide", "toggle", "enable", "disable", "focus"):
        actions.append(obj({key: ref("reference")}, [key]))
    defs["action"] = {"anyOf": actions}
    case = obj({"label": {"type": "string", "pattern": r"^[^\r\n]*\S[^\r\n]*$"}, "when": ref("value"), "else": {"type": "boolean"}, "actions": either(ref("statement"), ref("statementList")), "do": either(ref("statement"), ref("statementList"))})
    case["oneOf"] = [{"required": ["actions"], "not": {"required": ["do"]}}, {"required": ["do"], "not": {"required": ["actions"]}}]
    defs["casesBlock"] = obj({"cases": array(case, 1)}, ["cases"])
    defs["statement"] = either(ref("action"), ref("casesBlock"))
    defs["statementList"] = array(ref("statement"), 1)
    defs["eventValue"] = either(ref("statement"), ref("statementList"))
    defs["events"] = {"type": "object", "propertyNames": {"enum": sorted(set(EVENTS) | set(EVENTS.values()))}, "additionalProperties": event_value}
    domain_scalar_name = {"enum": ["text", "number", "boolean", "id", "enum", "money", "phone", "date", "percent", "ref"]}
    domain_type_str = either(domain_scalar_name, {"type": "string", "pattern": "^(enum\\(.+\\)|ref<[A-Za-z_][A-Za-z0-9_-]*>)$"})
    domain_field_spec = either(
        domain_type_str,
        obj({
            "type": domain_type_str,
            "label": text,
            "required": {"type": "boolean"},
            "default": scalar,
            "enum": array(scalar, 1),
            "values": array(scalar, 1),
            "target": ident,
            "entity": ident,
            "placeholder": text,
            "min": number,
            "max": number,
        }),
    )
    model = {"type": "object", "propertyNames": ident, "additionalProperties": domain_field_spec}
    rows = array({"type": "object", "additionalProperties": scalar})
    dataset = obj({"model": ident, "rows": rows, "shared": {"type": "boolean"}}, ["rows"])
    dataset["anyOf"] = [{"required": ["model"]}, {"properties": {"rows": {"minItems": 1}}}]
    selection_view = obj({"id": ident, "source": ident, "dataset": ident, "key": ident, "selector": nonempty, "variable": nonempty,
        "page": ident, "fields": {"type": "object", "additionalProperties": text}, "targets": {"type": "object", "additionalProperties": text}})
    selection_views = either(array(selection_view), {"type": "object", "propertyNames": ident, "additionalProperties": selection_view})
    master_ref = either(ident, obj({"master": ident, "id": ident, "x": number, "y": number}))
    palette_spec = {"type": "object", "additionalProperties": {"type": "string", "pattern": "^#[0-9A-Fa-f]{6}$"}}
    composition_case = obj({"label": nonempty, "when": ref("value"), "else": {"const": True},
        "goto": ident, "feedback": obj({"id": ident, "text": nonempty}, ["id", "text"])}, ["label"])
    composition_case["anyOf"] = [{"required": ["goto"]}, {"required": ["feedback"]}]
    decision_items = [
        obj({
            "id": ident, "label": nonempty, "detail": nonempty, "status": {"const": status},
            **({"action": nonempty, "link": ident, "deadline": nonempty,
                "facts": {**array(obj({"id": ident, "label": nonempty, "text": nonempty}, ["id", "label", "text"]), 1), "maxItems": 4},
                "priority": {"enum": ["urgent", "normal"]}} if status == "ready" else {}),
        }, ["id", "label", "detail", "status", *(["action", "link"] if status == "ready" else [])])
        for status in ("ready", "blocked", "done")
    ]
    composition_kinds = {
        "nonempty": nonempty, "text": text, "id": ident, "optional-text": text, "optional-name": nonempty, "optional-id": ident,
        "optional-boolean": {"type": "boolean"},
        "optional-cases": array(composition_case, 1), "node": ref("node"),
        "optional-style": {"enum": COMPOSITION_CONTRACT["styles"]},
        "optional-collection-labels": obj({key: nonempty for key in COMPOSITION_CONTRACT["collectionLabelDefaults"]}),
        "optional-summary-size": {"enum": ["normal", "prominent"]},
        "optional-decision-labels": obj({key: nonempty for key in COMPOSITION_CONTRACT["decisionLabelDefaults"]}),
        "optional-decision-presentation": {"enum": ["rail", "bands"]},
        "decision-items": {**array({"oneOf": decision_items}), "maxItems": 24},
        "decision-options": {**array(obj({
            "id": ident, "label": nonempty, "goto": ident, "style": {"enum": ["primary", "secondary"]},
            "description": nonempty,
            "requireText": obj({
                "page": ident, "title": nonempty, "label": nonempty, "hint": nonempty,
                "missing": nonempty, "submit": nonempty, "cancel": nonempty,
                "focusOnDesktop": {"type": "boolean"}, "multiline": {"type": "boolean"},
            }, ["page", "title", "label", "missing", "submit", "cancel"]),
        }, ["id", "label", "goto"]), 2), "maxItems": 4},
        "summary-items": {**array(obj({"id": ident, "label": nonempty, "text": nonempty}, ["id", "label", "text"]), 1), "maxItems": 4},
        "items": array(obj({"id": ident, "label": nonempty, "subtitle": nonempty, "detail": nonempty,
            "link": ident}, ["id", "label", "subtitle", "detail", "link"]), 1),
    }
    block_shapes = [
        obj({"id": ident, "role": {"const": role},
             **{field: composition_kinds[kind] for field, kind in props.items()}},
            ["id", "role", *[field for field, kind in props.items() if not kind.startswith("optional-")]])
        for role, props in COMPOSITION_CONTRACT["roles"].items()
    ]
    defs["compositionVisual"] = json.loads(Path(__file__).with_name("rplang").joinpath("visual-relations-contract.json").read_text(encoding="utf-8"))
    defs["compositionComparison"] = COMPARISON_CONTRACT
    ordinary_composition = obj({"look": {"enum": sorted(COMPOSITION_CONTRACT["lookDescriptions"])}, "brand": nonempty,
        "visual": ref("compositionVisual"), "comparison": ref("compositionComparison"),
        "title": nonempty, "layout": {"enum": COMPOSITION_CONTRACT["layouts"]},
        "navigation": obj({"id": ident, "label": nonempty, "goto": ident}, ["id", "label", "goto"]),
        "blocks": {**array({"oneOf": block_shapes}), "maxItems": 48}}, ["title", "blocks"])
    reveal_effect = {"enum": ["fade", "rise"]}
    route = obj({"label": nonempty, "target": ident}, ["label", "target"])
    design = json.loads(Path(__file__).with_name("flagship-design.json").read_text(encoding="utf-8"))
    names = {"enum": list(design["themes"])}
    tokens = {"preset": names}
    for token in design["themes"]["warm-hardware"]:
        if token in design["themeRanges"]:
            low, high = design["themeRanges"][token]
            tokens[token] = {"type": "number", "minimum": low, "maximum": high}
        elif token in design["themeChoices"]:
            tokens[token] = {"enum": design["themeChoices"][token]}
        else:
            suffix = "([0-9a-fA-F]{2})?" if token in {"overlayStart", "overlayEnd"} else ""
            tokens[token] = {"type": "string", "pattern": "^#[0-9a-fA-F]{6}" + suffix + "$"}
    theme = either(names, obj(tokens))
    tile = obj({"id": ident, "title": nonempty, "body": text, "image": ref("src"),
                "focus": ref("imageFocus"), "icon": text}, ["id", "title"])
    finish = obj({"id": ident, "label": nonempty, "image": ref("src")}, ["id", "label", "image"])
    stage = obj({"id": ident, "label": nonempty, "body": text, "image": ref("src")}, ["id", "label", "image"])
    metric = obj({"value": nonempty, "label": nonempty}, ["value", "label"])
    tier = obj({"id": ident, "title": nonempty, "body": text, "price": text,
                "items": {**array(nonempty, 1), "maxItems": 5}, "featured": {"type": "boolean"}},
               ["id", "title", "items"])
    align = {"enum": ["left", "center", "right"]}
    chapter_types = {
        "hero": ({"image": ref("src"), "imagePlacement": {"const": "product"}, "cta": route,
                  "variant": {"enum": list(design["hero"])},
                  "textSide": {"enum": ["left", "right", "top", "bottom", "center", "none"]}}, ["image"]),
        "bento": ({"tiles": {**array(tile, 2), "maxItems": 4}, "variant": {"enum": list(design["bento"])},
                   "treatment": {"enum": ["overlay", "surface"]}}, ["tiles"]),
        "detail": ({"image": ref("src"), "imageSide": {"enum": ["left", "right"]},
                    "spacing": {"enum": list(design["detail"])}}, ["image"]),
        "configurator": ({"titleLines": {"type": "integer", "minimum": 1, "maximum": 3},
                          "options": {**array(finish, 2), "maxItems": 4}}, ["options"]),
        "statement": ({"align": align}, []),
        "metrics": ({"align": align, "metrics": {**array(metric, 2), "maxItems": 4}}, ["metrics"]),
        **{role: ({"options": {**array(stage, 2), "maxItems": 6}}, ["options"]) for role in ("showcase", "tabs")},
        **{role: ({"tiers": {**array(tier, 2), "maxItems": 4}}, ["tiers"]) for role in ("comparison", "tiers")},
    }
    chapters = [obj({"id": ident, "role": {"const": role}, "title": nonempty, "eyebrow": text, "body": text,
                     "tone": {"enum": ["light", "dark"]}, "reveal": reveal_effect, **props}, ["id", "role", *required])
                for role, (props, required) in chapter_types.items()]
    bento = chapters[list(chapter_types).index("bento")]
    bento["allOf"] = [
        {"if": {"properties": {"variant": {"const": variant}},
                **({"required": ["variant"]} if variant != "left-large" else {})},
         "then": {"properties": {"tiles": {"minItems": len(rects), "maxItems": len(rects)}}}}
        for variant, rects in design["bento"].items()
    ] + [{"if": {"not": {"properties": {"treatment": {"const": "surface"}}, "required": ["treatment"]}},
          "then": {"properties": {"tiles": {"items": {"required": ["image"]}}}}}]
    flagship = obj({"layout": {"const": "flagship"}, "brand": nonempty, "title": nonempty, "displayFont": nonempty,
                    "theme": theme, "artDirection": theme, "navigation": {**array(route), "maxItems": 4},
                    "blocks": {**array({"oneOf": chapters}, 1), "maxItems": 12}},
                   ["layout", "brand", "title", "blocks"])
    flagship["not"] = {"required": ["theme", "artDirection"]}
    defs["composition"] = either(ordinary_composition, flagship)
    reveal = obj({"target": ref("reference"), "effect": reveal_effect,
                  "duration": nonnegative_int, "offset": nonnegative_int}, ["target"])
    page = obj({"id": ident, "name": text, "device": {"enum": sorted(DEVICE_CANVAS_PRESETS)}, "shell": {"enum": sorted(DEVICE_CANVAS_PRESETS)},
                "domain": {"enum": ["web", "mobile", "doc", "test"]},
                "canvas": either(obj({"w": {"type": "number", "exclusiveMinimum": 0}, "h": {"type": "number", "exclusiveMinimum": 0}}, ["w", "h"]), {"type": "array", "items": {"type": "number", "exclusiveMinimum": 0}, "minItems": 2, "maxItems": 2}),
                "root": ref("node"), "composition": ref("composition"), "on": ref("events"), "onLoad": event_value,
                "alignment": {"enum": ["left", "center"]}, "reveal": array(reveal),
                "folder": either(nonempty, array(nonempty, 1)),
                "canvasRoot": {"type": "boolean"}, "anonymousStatic": {"type": "boolean"},
                "nativeViewer": {"type": "object", "properties": {"w": {"type": "number", "minimum": 0}, "h": {"type": "number", "minimum": 0}}, "required": ["w", "h"], "additionalProperties": False},
                "reflow": {"type": "object", "additionalProperties": {"type": "object", "additionalProperties": {"enum": ["row", "column"]}}},
                "layout": either(ref("node"), array(ref("node"))), "slot": special["slots"], "views": selection_views,
                "master": master_ref, "masters": either(ident, array(master_ref)),
                "bindings": array(obj({"dataset": ident, "key": ident, "variable": ident, "targets": {"type": "object", "minProperties": 1, "additionalProperties": text}}, ["dataset", "key", "variable", "targets"]))}, ["id"])
    page["anyOf"] = [{"required": [key]} for key in ("root", "layout", "slot", "composition")]
    page["allOf"] = [{"if": {"required": ["composition"]}, "then": {"not": {"anyOf": [
        {"required": [key]} for key in ("root", "layout", "master", "masters", "slot", "device", "shell")
    ]}}}]
    master = obj({"name": text, "w": {"type": "number", "exclusiveMinimum": 0}, "h": {"type": "number", "exclusiveMinimum": 0},
        "direction": {"enum": ["horizontal", "vertical"]}, "root": ref("node"), "layout": array(ref("node"))})
    master["anyOf"] = [{"required": ["root"]}, {"required": ["layout"]}]
    rule_effect = obj({
        **{k: nonempty for k in ("target", "statusField", "feedback", "goto")},
        **{k: ref("value") for k in ("where", "filterWhere", "status", "transitionTo", "successMessage", "errorMessage")},
        **{k: {"type": "object", "additionalProperties": ref("value")} for k in ("set", "variables", "setVariables", "setText", "widgets")},
        **{k: {"type": "object", "additionalProperties": ident} for k in ("panelState", "state")},
        **{k: either(ref("dataValue"), array(ref("dataValue"))) for k in ("dataAdd", "add", "dataDelete", "delete")},
        "excludeFrom": either(nonempty, array(nonempty)), "actions": array(ref("action"))})
    declarative_rule = obj({"id": ident, "when": nonempty, "require": array(nonempty),
        "guard": ref("value"), "guards": array(either(ref("value"), obj({"assert": ref("value"), "when": ref("value"), "expr": ref("value"), "message": text, "errorMessage": text}))),
        "effect": rule_effect, "feedback": nonempty, "errorTarget": nonempty, "target": nonempty, "where": ref("value"),
        "errorMessage": text, "successMessage": text, "elseActions": array(ref("action"))})
    product_entity = obj({
        "key": ident,
        "fields": {"type": "object", "propertyNames": ident, "additionalProperties": domain_field_spec},
        "rows": rows,
        "selectionVariable": ident,
        "nextIdVariable": ident,
        "nextIdDefault": text,
        "statusField": ident,
    }, ["fields", "rows"])
    product_rule = obj({
        "entity": ident,
        "operation": ident,
        "description": text,
        "guard": ref("value"),
        "errorMessage": text,
        "requiredFields": array(either(ident, obj({"field": ident, "required": {"type": "boolean"}, "message": text}, ["field"]))),
        "requireContact": {"type": "boolean"},
        "contactField": ident,
        "contactRequiredMessage": text,
        "statusTransition": obj({"field": ident, "from": text, "to": text}, ["to"]),
        "claimedStatus": text,
        "excludeClaimedFromList": {"type": "boolean"},
        "listWhere": ref("value"),
        "detailClaimedText": text,
        "detailStatusPrefix": text,
    })
    product_query = obj({
        "entity": ident,
        "searchField": ident,
        "filterField": ident,
        "filters": either({"const": "auto"}, array(either(text, obj({"label": text, "value": text, "all": {"type": "boolean"}})))),
        "where": ref("value"),
        "respectRule": ident,
        "emptyText": text,
        "pageSize": positive_int,
        "rowHeight": positive_int,
    }, ["entity", "searchField"])
    product_operation = obj({
        "kind": {"enum": ["select", "create", "update", "delete", "transfer", "transition"]},
        "entity": ident,
        "targetEntity": ident,
        "rule": ident,
        "rules": array(ident),
        "fields": array(ident),
        "defaults": {"type": "object", "additionalProperties": scalar},
        "set": {"type": "object", "additionalProperties": ref("value")},
        "where": ref("value"),
        "guard": ref("value"),
        "errorMessage": text,
        "successText": text,
        "navigateTo": ident,
        "targetView": ident,
    }, ["kind", "entity"])
    product_view_spec = obj({
        "id": ident,
        "title": text,
        "subtitle": text,
        "kind": {"enum": ["list", "detail", "form", "wizard", "master-detail", "kanban", "shuttle", "cart"]},
        "entity": ident,
        "secondaryEntity": ident,
        "query": ident,
        "operation": ident,
        "rule": ident,
        "selectOperation": ident,
        "displayFields": array(ident),
        "cardFields": {"type": "object", "additionalProperties": ident},
        "primaryAction": obj({"label": text, "navigateTo": ident}),
        "secondaryAction": obj({"label": text, "navigateTo": ident}),
        "submitText": text,
        "backTo": ident,
        "slots": special["slots"],
        "steps": array({"type": "object"}),
        "tabs": array({"type": "object"}),
    }, ["id", "kind"])
    compute_agg = obj({
        "op": {"enum": ["count", "sum"]}, "dataset": ident,
        "repeater": {"type": "string", "minLength": 1}, "target": {"type": "string", "minLength": 1},
        "field": ref("value"), "expr": ref("value"), "where": ref("value"),
        "scope": {"enum": ["visible", "dataset"]},
    }, ["op"])
    compute_agg["anyOf"] = [{"required": [key]} for key in ("dataset", "repeater", "target")]
    var_spec = either(
        scalar,
        obj({"type": domain_scalar_name, "value": scalar, "compute": either(ref("value"), compute_agg)}),
    )
    invariant_spec = either(
        ref("value"),
        obj({"id": ident, "name": text, "expr": ref("value"), "when": ref("value"), "message": text}),
    )
    invariants_map_or_list = either(
        array(invariant_spec),
        {"type": "object", "propertyNames": ident, "additionalProperties": invariant_spec},
    )
    defs["product"] = obj({
        "shell": {"enum": ["mobile-stack", "tablet-split", "web-console"]},
        "entities": {"type": "object", "propertyNames": ident, "additionalProperties": product_entity},
        "computed": {"type": "object", "propertyNames": ident, "additionalProperties": var_spec},
        "statecharts": {"type": "object", "propertyNames": ident, "additionalProperties": {"type": "object"}},
        "transactions": {"type": "object", "propertyNames": ident, "additionalProperties": {"type": "object"}},
        "invariants": invariants_map_or_list,
        "rules": {"type": "object", "propertyNames": ident, "additionalProperties": product_rule},
        "queries": {"type": "object", "propertyNames": ident, "additionalProperties": product_query},
        "operations": {"type": "object", "propertyNames": ident, "additionalProperties": product_operation},
        "views": array(product_view_spec, 1),
    }, ["entities"])
    result = obj({"$schema": text, "language": {"const": "rp/1"}, "target": {"const": 9}, "name": text, "theme": {"enum": sorted(THEMES)},
        "palette": palette_spec, "tokens": {"type": "object", "additionalProperties": ref("dataValue")},
        "device": {"enum": sorted(DEVICE_CANVAS_PRESETS)}, "devMode": {"type": "boolean"},
        "domain": {"enum": ["web", "mobile", "doc", "test"]}, "shell": {"enum": sorted(DEVICE_CANVAS_PRESETS) + ["mobile-stack", "tablet-split", "web-console"]},
        "static": {"type": "boolean"}, "strictAudit": {"type": "boolean"},
        "product": ref("product"),
        "models": {"type": "object", "propertyNames": ident, "additionalProperties": model},
        "datasets": {"type": "object", "propertyNames": ident, "additionalProperties": either(dataset, {**rows, "minItems": 1})},
        "variables": {"type": "object", "propertyNames": ident, "additionalProperties": var_spec},
        "computed": {"type": "object", "propertyNames": ident, "additionalProperties": var_spec},
        "statecharts": {"type": "object", "propertyNames": ident, "additionalProperties": {"type": "object"}},
        "transactions": {"type": "object", "propertyNames": ident, "additionalProperties": {"type": "object"}},
        "invariants": invariants_map_or_list,
        "views": selection_views,
        "rules": either(array(declarative_rule), {"type": "object", "propertyNames": ident, "additionalProperties": declarative_rule}),
        "masters": {"type": "object", "propertyNames": ident, "additionalProperties": master},
        "adaptiveViews": array(obj({"id": ident, "name": nonempty, "width": {"type": "number", "exclusiveMinimum": 0}, "height": {"type": "number", "minimum": 0}, "condition": {"enum": ["<=", ">="]}, "activation": {"const": "native"}}, ["id", "width"]), 1),
        "components": {"type": "object", "additionalProperties": obj({"params": {"type": "object", "propertyNames": ident, "additionalProperties": ident}, "root": ref("node")}, ["root"])},
        "verify": array({"type": "object"}),
        "pages": array(page, 1)}, ["language"])
    result["anyOf"] = [{"required": ["pages"]}, {"required": ["product"]}]
    source_properties = {}
    for shape in nodes:
        kind = shape.get("properties", {}).get("type", {}).get("const")
        if kind:
            source_properties.setdefault(kind, set()).update(shape["properties"])
    box_label_fields = source_properties.get("label", set()) - canonical_box_fields
    for kind, fields in source_properties.items():
        fields.update({"visible", "hidden"})
        if kind == "card":
            fields.update(CARD_CONTENT_KEYS + CARD_CONTENT_OPTIONS)
        if kind == "box":
            fields.update(box_label_fields)
            fields.update(("text",) + BOX_TEXT_STYLE_KEYS)
        fields.update(alias for alias, canonical in NODE_SOURCE_ALIASES.items() if canonical in fields)
    conditions = {
        "box": {
            **{field: f"仅在 box 声明 text、没有 children 且没有 {'/'.join(BOX_TEXT_CONTAINER_KEYS)} 时消费：正规化为 label，使用 label 的字段语义" for field in sorted(box_label_fields)},
            **{field: "仅在 box 声明 text 且没有 children 时消费：正规化为 label 或实际文字子节点" for field in ("text",) + BOX_TEXT_STYLE_KEYS},
        },
        "card": {field: "仅在 card 同时声明 title/body/tag/actionText 等内容简写时消费；展开后修改实际子节点" for field in CARD_CONTENT_OPTIONS},
    }
    for fields in conditions.values():
        fields.update({alias: fields[canonical] for alias, canonical in NODE_SOURCE_ALIASES.items() if canonical in fields})
    return {"$schema": "https://json-schema.org/draft/2020-12/schema", "title": "RP/1 prototype language", "description": "RP/1 standard AST, sugar and macro source shapes. Run check for expression types, dynamic component argument names, references, row scope, dataset columns and target support.", **result, "$defs": defs,
            "x-source-properties-by-type": {kind: sorted(fields) for kind, fields in sorted(source_properties.items())},
            "x-source-property-conditions": conditions}


def dump_language_schema(schema=None):
    """Serialize the RP/1 schema with compact branch lines so diffs stay readable and tiny."""
    data = language_schema() if schema is None else schema
    c = lambda v: json.dumps(v, ensure_ascii=False, separators=(",", ":"))
    out = ["{"]
    top_items = list(data.items())
    for i, (k, v) in enumerate(top_items):
        comma = "," if i + 1 < len(top_items) else ""
        if k == "properties":
            out.append('  "properties": {')
            pitems = list(v.items())
            for j, (pk, pv) in enumerate(pitems):
                out.append(f"    {c(pk)}: {c(pv)}{',' if j + 1 < len(pitems) else ''}")
            out.append(f"  }}{comma}")
        elif k == "$defs":
            out.append('  "$defs": {')
            ditems = list(v.items())
            for j, (dk, dv) in enumerate(ditems):
                dc = "," if j + 1 < len(ditems) else ""
                if dk == "node":
                    out.append('    "node": {')
                    out.append('      "type": "object",')
                    out.append('      "anyOf": [')
                    for a_i, av in enumerate(dv["anyOf"]):
                        out.append(f"        {c(av)}{',' if a_i + 1 < len(dv['anyOf']) else ''}")
                    out.append('      ],')
                    out.append('      "allOf": [')
                    for a_i, av in enumerate(dv["allOf"]):
                        out.append(f"        {c(av)}{',' if a_i + 1 < len(dv['allOf']) else ''}")
                    out.append('      ]')
                    out.append(f"    }}{dc}")
                elif dk == "action":
                    out.append('    "action": {"anyOf": [')
                    for a_i, av in enumerate(dv["anyOf"]):
                        out.append(f"      {c(av)}{',' if a_i + 1 < len(dv['anyOf']) else ''}")
                    out.append(f"    ]}}{dc}")
                else:
                    out.append(f"    {c(dk)}: {c(dv)}{dc}")
            out.append(f"  }}{comma}")
        elif k in ("x-source-properties-by-type", "x-source-property-conditions"):
            out.append(f"  {c(k)}: {{")
            xitems = list(v.items())
            for j, (xk, xv) in enumerate(xitems):
                out.append(f"    {c(xk)}: {c(xv)}{',' if j + 1 < len(xitems) else ''}")
            out.append(f"  }}{comma}")
        else:
            out.append(f"  {c(k)}: {c(v)}{comma}")
    out.append("}")
    return "\n".join(out) + "\n"
