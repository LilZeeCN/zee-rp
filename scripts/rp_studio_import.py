"""Reconstruct the editable subset from the ordered native diagram, not a flow-layout guess."""
import math
import re
from rp_decompile import read_rp_json, INTERNAL_VAR_RE, SUPPORTED_EVENT_MAP, _lift_widget_events_ex

KNOWN_TYPES = {
    "TextBox": "input", "TextArea": "input", "Checkbox": "checkbox", "RadioButton": "radio",
    "ComboBox": "combobox", "Droplist": "combobox", "ListBox": "listbox", "ImageBox": "image",
    "HorizontalLine": "box", "VerticalLine": "box", "VectorShape": "box", "Shape": "box",
    "DynamicPanel": "dynamic-panel",
}
STYLES = {
    "fill", "stroke", "strokeWidth", "radius", "opacity", "rotation",
    "borderTop", "borderRight", "borderBottom", "borderLeft"
}
TEXT_STYLE = {
    "color", "fontSize", "fontFamily", "fontWeight", "textAlign", "italic", "underline",
    "strikethrough", "letterSpacing", "textVerticalAlign",
}
RUNTIME_ACTIONS = {"show", "hide", "toggle", "set-text", "set-variable", "set-panel-state",
                   "move", "set-check", "set-selected", "link"}


def finite(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def rect_value(meta, key, fallback):
    value = meta.get(key)
    return value if finite(value) else fallback


def table_grid(meta, widgets, members):
    # Native TableCell objects belong to the table, outside diagram order.
    table = meta.get("table") or {}
    rows, cols, ids = table.get("rows"), table.get("columns"), table.get("cells") or []
    if (type(rows) is not int or type(cols) is not int or min(rows, cols) < 1
            or rows * cols != len(ids) or len(set(ids)) != len(ids)):
        return None
    widths = []
    x = y = 0
    for index, oid in enumerate(ids):
        cell = widgets.get(oid)
        if oid in members or not cell or cell["type"] != "TableCell":
            return None
        m = cell["nativeLayout"]
        w, h = m.get("w"), m.get("h")
        if not all(finite(v) for v in (w, h, m.get("x"), m.get("y"))) or min(w, h) <= 0:
            return None
        col = index % cols
        if not col:
            height = h
        if index < cols:
            widths.append(w)
        if any(abs(diff) > .01 for diff in (m["x"]-x, m["y"]-y, w-widths[col], h-height)):
            return None
        x += w
        if col == cols-1:
            if abs(x-rect_value(meta, "w", 0)) > .01:
                return None
            x = 0
            y += height
    return (cols, ids) if abs(y-rect_value(meta, "h", 0)) <= .01 else None


def stable_id(prefix, guid, fallback):
    if isinstance(guid, str) and re.fullmatch(r"[a-f0-9]{32}", guid) and int(guid, 16):
        return prefix + guid
    return f"{prefix}record_{fallback}"


def literal(s):
    return "\\" + s if s.startswith("=") else s


def variable(value):
    value = str(value or "")
    if re.fullmatch(r"-?\d+(?:\.\d+)?", value) and len(value) < 48:
        return {"type": "number", "value": float(value) if "." in value else int(value)}
    if value in ("true", "false"):
        return {"type": "boolean", "value": value == "true"}
    return {"type": "text", "value": value}


def import_native_layout(path):
    rp = read_rp_json(path, include_container_events=True, include_layout=True)
    raw_pages = rp["pages"]
    if not raw_pages:
        raise ValueError("The .rp does not contain a readable page.")
    problems = []
    total_issues = 0
    containers = {}
    for w in rp["containedWidgets"]:
        containers.setdefault(w["record"], {})[w["id"]] = w
    variables = {g["name"]: variable(g["value"]) for g in rp["globalVariables"]
                 if re.fullmatch(r"[A-Za-z_][\w-]*", g["name"]) and not INTERNAL_VAR_RE.match(g["name"])}
    page_ids = [stable_id("page_", p.get("guid"), i) for i, p in enumerate(raw_pages, 1)]
    names = {p["name"]: pid if sum(q["name"] == p["name"] for q in raw_pages) == 1 else None
             for p, pid in zip(raw_pages, page_ids)}
    if len(set(page_ids)) != len(page_ids):
        raise ValueError("Native pages have duplicate GUIDs; Studio cannot map them safely.")
    report_pages = []
    stats = {"editableWidgets": 0, "proxyWidgets": 0, "groups": 0}

    def issue(code, pid=None, node=None, detail=None):
        nonlocal total_issues
        total_issues += 1
        if len(problems) < 256:
            problems.append({"code": code, **({"pageId": pid} if pid else {}),
                             **({"nodeId": node} if node else {}), **({"detail": detail} if detail else {})})

    if rp.get("records", {}).get("unparseable"):
        issue("unparsed-native-records", detail="One or more records could not be read.")
    if any(p.get("kind") == "missing-page-record" for p in rp.get("problems", [])):
        issue("missing-page-record")
    if rp.get("sitemap", {}).get("masters"):
        issue("native-master-definitions", detail="Original master definitions are not recreated in Studio.")

    def convert_page(page, pid):
        name_to_id = {}
        native_events = []
        panels = {}
        allocated = set()
        root_by_id = {w["id"]: w for w in page["widgets"]}

        def contextual_id(w, record):
            nid = stable_id("rp_", w.get("guid"), f"{record}_{w['id']}")
            if nid in allocated:
                issue("duplicate-native-guid", pid, nid)
                nid = f"{nid}_{record}_{w['id']}"
            allocated.add(nid)
            return nid

        def diagram(widgets, order, parent_scope, record, depth=0, ancestors=()):
            order = list(dict.fromkeys(order))
            indices = {obj: i for i, obj in enumerate(order)}
            members = {obj: widgets[obj] for obj in order if obj in widgets}
            if len(members) < len(order):
                issue("unreadable-diagram-member", pid, parent_scope)
            parents = {}
            if depth > 36:
                issue("native-nesting-limit", pid, parent_scope)
                return []
            for oid, w in members.items():
                m = w["nativeLayout"]
                if not m.get("isGroup"):
                    continue
                for child in m["childIds"]:
                    if child not in members or child == oid or child in parents or indices[child] < indices[oid]:
                        issue("ambiguous-native-group", pid, parent_scope, w["name"])
                    else:
                        parents[child] = oid
            # A Studio group is painted as a contiguous subtree. If native
            # siblings interleave, keep the true paint order and report lost grouping.
            ends = {}
            for oid in reversed(members):
                if oid in parents:
                    par = parents[oid]
                    ends[par] = max(ends.get(par, indices[par]), ends.get(oid, indices[oid]))
            stack = []
            interleaved = set()
            for oid in members:
                index = indices[oid]
                while stack and index > ends[stack[-1]]:
                    stack.pop()
                if stack and parents.get(oid) != stack[-1]:
                    interleaved.update(stack)
                if ends.get(oid, index) > index:
                    stack.append(oid)
            for gid in interleaved:
                issue("interleaved-native-group-kept-paint-order", pid, parent_scope, members[gid]["name"])
            child_map = {}
            for child in members:
                gid = parents.get(child)
                if gid is not None and gid not in interleaved:
                    child_map.setdefault(gid, []).append(child)
            roots = [oid for oid in members if oid not in parents or parents[oid] in interleaved]

            def add(oid, layer=0, cell=False):
                w = widgets[oid]
                m = w["nativeLayout"]
                nid = contextual_id(w, record)
                scope = f"{parent_scope}/{nid}"
                typ = w["type"]
                name = w["name"]
                x, y = (rect_value(m, k, rect_value(w, k, 0)) for k in ("x", "y"))
                # Native files without a sidecar can already contain unnamed controls.
                # Keep their safe synthesized names when an editable native role needs one.
                anonymous_leaf_or_group = (typ in {"VectorShape", "Shape", "Layer", "ImageBox", "HorizontalLine", "VerticalLine"} and not w.get("interactions"))
                base = {"id": nid, "name": name if name or anonymous_leaf_or_group else nid, "x": x, "y": y,
                        **({"visible": False} if not m["visible"] else {}),
                        **({"locked": True} if m["locked"] else {})}
                if name:
                    if name in name_to_id:
                        name_to_id[name] = None
                    else:
                        name_to_id[name] = scope
                for limit in m["limits"]:
                    issue(limit, pid, nid, name)
                if m["isGroup"]:
                    children = [add(ch, layer+1) for ch in child_map.get(oid, [])] if layer < 36 else []
                    if layer >= 36:
                        issue("native-nesting-limit", pid, nid)
                    # The group's own position is not necessarily the top-left
                    # of its members. Rebase only the child coordinates, not the scene.
                    gx = min([x, *(n["x"] for n in children)])
                    gy = min([y, *(n["y"] for n in children)])
                    gw = max([1, rect_value(m,"w",1) + x-gx, *(n["x"]+n["w"]-gx for n in children)])
                    gh = max([1, rect_value(m,"h",1) + y-gy, *(n["y"]+n["h"]-gy for n in children)])
                    for n in children:
                        n["x"] -= gx
                        n["y"] -= gy
                    node = {**base, "x":gx, "y":gy, "w":gw, "h":gh, "type":"box",
                            "layout":"stack", "children": children}
                    stats["groups"] += 1
                else:
                    grid = table_grid(m, widgets, members) if typ == "Table" else None
                    if typ == "Table" and not grid:
                        issue("incomplete-native-table", pid, nid, name)
                    kind = "box" if grid else "label" if cell else KNOWN_TYPES.get(typ)
                    raw_w = rect_value(m, "w", rect_value(w, "w", 0))
                    raw_h = rect_value(m, "h", rect_value(w, "h", 0))
                    text = m.get("text", w.get("text")) or ""
                    w0, h0 = max(1,raw_w), max(1,raw_h)
                    if typ in ("HorizontalLine", "VerticalLine"):
                        horizontal = typ == "HorizontalLine"
                        thickness = max(1, rect_value(m,"strokeWidth",1))
                        w0, h0 = (w0,thickness) if horizontal else (thickness,h0)
                    elif raw_w <= 0 or raw_h <= 0:
                        issue("missing-or-degenerate-native-size", pid, nid)
                    if kind == "box" and not grid and text.strip():
                        kind = "button" if name.startswith("btn-") else "label"
                    proxy = (not kind or typ == "ImageBox" and not m.get("image")
                             or "non-rectangular-native-vector" in m["limits"]
                             or kind == "dynamic-panel" and not w.get("panel"))
                    if proxy:
                        stats["proxyWidgets"] += 1
                        issue("native-only-widget", pid, nid, f"{typ}: {name}")
                        # No substitute image, chart, copy, or fake interaction.
                        node = {**base, "type":"box", "w":w0, "h":h0, "layout":"stack",
                                "fill":"#00000000", "stroke":"#AD8350", "strokeWidth":1, "opacity":.55}
                    else:
                        stats["editableWidgets"] += 1
                        node = {**base, "type":kind, "w":w0, "h":h0, **{k:m[k] for k in STYLES if k in m}}
                        if grid:
                            cols, ids = grid
                            node = {**base, "type":"box", "layout":"stack", "w":w0, "h":h0,
                                    "tableColumns":cols, "children":[add(ch, layer+1, cell=True) for ch in ids]}
                        if typ in ("HorizontalLine", "VerticalLine"):
                            node.update(fill=m.get("stroke") or m.get("color") or "#000000", strokeWidth=0, stroke="#00000000")
                        if kind in ("box", "dynamic-panel"):
                            node.update(layout="stack")
                        if kind=="image":
                            node["src"]=m["image"]
                        if kind in ("label","button","input","checkbox","radio","combobox","listbox"):
                            node.update({k:m[k] for k in TEXT_STYLE if k in m})
                            if kind == "label" and "textPaddingX" in m:
                                node["textPaddingX"] = m["textPaddingX"]
                            elif m.get("textPaddingX"):
                                issue("native-text-insets", pid, nid, name)
                            if kind in ("label","button","checkbox","radio"):
                                node["text"] = literal(text)
                            if kind in ("label", "button"):
                                node["wrap"] = kind == "label" or "\n" in text
                                if m.get("spans"):
                                    node["spans"] = m["spans"]
                            if kind=="input":
                                node.update(value=literal(text), multiline=typ=="TextArea")
                                if w.get("readOnly"):
                                    node["readOnly"]=True
                                if isinstance(w.get("maxLength"),int):
                                    node["maxLength"]=w["maxLength"]
                            if kind in ("radio","checkbox"):
                                node["checked"]=m.get("selected",False)
                                if kind=="radio" and m.get("group"):
                                    node["group"]=m["group"]
                            if kind in ("combobox","listbox"):
                                options=m.get("options") or []
                                node["options"]=[o["text"] for o in options]
                                selected=[i for i,o in enumerate(options) if o["selected"]]
                                if kind=="listbox" and m.get("multiple"):
                                    node.update(multiple=True,selectedIndices=selected)
                                elif selected:
                                    node["selectedIndex"]=selected[0]
                            if m.get("disabled"):
                                node["disabled"]=True
                    if kind=="dynamic-panel" and not proxy:
                        state_map={}
                        states=[]
                        for j, state in enumerate(w["panel"],1):
                            sid=stable_id("state_",state.get("guid"),j)
                            sr=state.get("record")
                            path_scope=f"{scope}/{sid}"
                            state_name=state["name"]
                            state_map[state_name] = sid if state_name not in state_map else None
                            if sr is None or sr in ancestors or sr not in rp["nativeLayout"]["stateDiagrams"]:
                                issue("unreadable-panel-state",pid,nid,state_name)
                                continue
                            ss=diagram(containers.get(sr,{}),rp["nativeLayout"]["stateDiagrams"][sr],path_scope,sr,
                                       depth+1,(*ancestors,sr))
                            states.append({"id":sid,"name":state_name,"root":{"id":"state_root","type":"box",
                                   "layout":"stack","w":w0,"h":h0,"fill":"#00000000","children":ss}})
                        node["states"]=states
                        panels[scope]=state_map
                        if not states:
                            node.update(type="box")
                            del node["states"]
                    if proxy:
                        if name:
                            name_to_id[name] = None
                        return node
                native_events.append((w,node,scope))
                return node

            return [add(oid) for oid in roots]

        children=diagram(root_by_id,page.get("diagramObjects") or [],pid,page["record"])
        # In .rp, unbounded canvases may start left of (0,0). Studio owns a finite
        # viewport. Keep the original origin explicit instead of clamping each node.
        ox=min([0,*(c["x"] for c in children)])
        oy=min([0,*(c["y"] for c in children)])
        page_style = page.get("nativePageStyle") or {}
        viewer=page_style.get("viewerDimensions") or {"w":page_style.get("w",0),"h":page_style.get("h",0)}
        width=math.ceil(max([page_style.get("w", 1),*(c["x"]+c["w"]-ox for c in children)])) if children else page_style.get("w",402)
        height=math.ceil(max([page_style.get("h", 1),*(c["y"]+c["h"]-oy for c in children)])) if children else page_style.get("h",874)
        # Bare native files do not retain the author's domain. Keep the content
        # width heuristic (and legacy empty-page estimate), recognize explicitly
        # width-only web pages, and never derive actual player mode from it.
        native_domain="web" if (viewer["w"]>0 and viewer["h"]==0) or width>=760 else "mobile"
        for c in children:
            c["x"] -= ox
            c["y"] -= oy
        if ox or oy:
            issue("negative-native-origin-rebased",pid,detail="Canvas origin rebased; relative geometry retained.")

        background = page_style.get("background", "#FFFFFF")
        if page_style.get("backgroundUnsupported"):
            issue("unsupported-page-background",pid,detail="Page background paint is not a supported solid fill.")
        root={"id":"native_root","type":"box","layout":"stack","fill":background,"w":width,"h":height,"children":children}
        # The native viewer mode is exact. Missing layout axes are estimated
        # from real contents; an unbounded page has no recoverable artboard height.
        result={"id":pid,"name":page["name"],"domain":native_domain,"nativeViewer":viewer,"alignment":page_style.get("alignment","left"),"canvas":{"w":width,"h":height},"root":root}
        if not page_style.get("backgroundUnsupported") and result["alignment"]=="left" and re.fullmatch(r"#[0-9a-fA-F]{6}", background) and not (ox or oy):
            result["canvasRoot"] = True
        if page.get("folder"):
            result["folder"] = page["folder"][0] if len(page["folder"]) == 1 else page["folder"]
        native_events.append((page,result,pid))
        for w,node,scope in native_events:
            events, limited=_lift_widget_events_ex(w,name_to_id,names,owner_sym={"id":node["id"]})
            for limitation in limited:
                issue(limitation["kind"],pid,node["id"],limitation["detail"])
            bad_events={SUPPORTED_EVENT_MAP.get(l.get("event")) for l in limited}
            for event, actions in events.items():
                # An unknown action in a case may affect all following actions.
                # Do not execute a pretend successful subset.
                importable = event not in bad_events
                for a in actions:
                    if a["type"]=="set-panel-state":
                        a["state"]=panels.get(a["target"],{}).get(a.get("state"))
                    if (a["type"] not in RUNTIME_ACTIONS or a["type"]=="link" and a.get("page") not in page_ids
                        or a["type"]=="set-variable" and a.get("variable") not in variables
                        or a["type"]=="set-panel-state" and a.get("state") is None):
                        importable=False
                if importable:
                    node.setdefault("on",{})[event]=actions
                else:
                    issue("native-event-not-replayed",pid,node["id"],event)
        report_pages.append({"pageId":pid,"record":page["record"],"origin":{"x":ox,"y":oy},"w":width,"h":height})
        return result

    pages=[convert_page(p,pid) for p,pid in zip(raw_pages,page_ids)]
    domain = "web" if any(p["domain"]=="web" for p in pages) else "mobile"
    return {"spec":{"language":"rp/1","target":9,"domain":domain,"theme":"enterprise-light",
                    "name":pages[0]["name"],"variables":variables,"pages":pages},
            "assets":rp["nativeLayout"]["assets"],
            "report":{"kind":"native-layout-subset","axureVersion":rp.get("version"),
                      "status":"partial" if total_issues else "supported-subset",
                      **stats,"issueCount":total_issues,"issues":problems,"pages":report_pages,
                      "originalPreserved":True,
                      "note":"Native bytes are not edited. The canvas is an editable subset, not official Axure playback or a lossless re-export."}}

