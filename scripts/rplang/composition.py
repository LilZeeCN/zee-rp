"""Compile a semantic page into native RP/1 nodes, not a picture or HTML."""
import json
import math
import re
from pathlib import Path

from design_craft import CRAFT

from .core import _estimate_visual_px, fail, fields, ident, ptr
from .flagship import compile_flagship
from .visual_relations import attach_visual_relation, compile_visual_relation
from .paired_comparison import build_paired_comparison

PALETTES = {
    "paper": dict(paper="#F8F5ED", ink="#20281B", muted="#50584A", accent="#354B2B",
                  surface="#FFFFFF", emphasis="#E6ECDF", rule="#D5D9CD", button="#354B2B", on="#FFFFFF", warning="#8C3020"),
    "night": dict(paper="#121D23", ink="#F5F8F5", muted="#C1CFD4", accent="#C6FA83",
                  surface="#1C2B34", emphasis="#233944", rule="#405561", button="#C6FA83", on="#162714", warning="#FFD299"),
    "clear": dict(paper="#F2F6FB", ink="#152438", muted="#465A73", accent="#184F9D",
                  surface="#FFFFFF", emphasis="#E4EEF9", rule="#C9D6E5", button="#184F9D", on="#FFFFFF", warning="#8C3020"),
}
COMPOSITION_CONTRACT = json.loads(Path(__file__).with_name("composition-contract.json").read_text(encoding="utf-8"))
ROLES = {role: set(properties) for role, properties in COMPOSITION_CONTRACT["roles"].items()}
EDITOR_LAYOUT_ID = "CompositionLayout"


def _page_palette(spec, plan, mood):
    """Use actual project roles; an explicit page look owns its preset.
    The generic generator and its theme variants then render those roles,
    not a hidden frame behind a different full-page palette.
    """
    colors = dict(PALETTES[mood])
    tokens = {}
    if "look" not in plan and spec.get("theme"):
        # Import only when invoked, after the RP/1 compiler has initialized.
        from proto_engine.tokens import THEMES
        tokens.update(THEMES.get(spec["theme"], {}))
    if isinstance(spec.get("palette"), dict):
        tokens.update(spec["palette"])
    if isinstance(spec.get("tokens"), dict) and isinstance(spec["tokens"].get("colors"), dict):
        tokens.update(spec["tokens"]["colors"])

    def rgb(hex_value):
        if not isinstance(hex_value, str) or not re.fullmatch(r"#[0-9a-fA-F]{6}", hex_value):
            return None
        return tuple(int(hex_value[i:i+2], 16)/255 for i in (1,3,5))

    def luminance(channels):
        def linear(x):
            return x/12.92 if x <= 0.04045 else ((x+0.055)/1.055)**2.4
        return sum(linear(c)*w for c,w in zip(channels, (0.2126,0.7152,0.0722)))

    for role, keys in {
        "paper":("bg",), "ink":("ink",), "muted":("ink-2","muted"), "accent":("accent","brand"),
        "surface":("surface",), "emphasis":("brand-soft","surface-2"), "rule":("line",),
        "button":("brand",), "warning":("danger","warning"),
    }.items():
        value = next((tokens[k] for k in keys if rgb(tokens.get(k))), None)
        if value:
            colors[role] = value

    if "brand" in tokens and rgb(tokens.get("brand")):
        bg = luminance(rgb(colors["button"]))
        colors["on"] = "#FFFFFF" if 1.05/(bg+.05) >= (bg+.05)/.05 else "#000000"
    for role in ("muted","accent","warning"):
        if tokens and rgb(colors[role]) and rgb(colors["paper"]):
            a,b=sorted([luminance(rgb(colors[role])),luminance(rgb(colors["paper"]))])
            if (b+.05)/(a+.05) < 4.5:
                colors[role] = colors["ink"]
    return colors


def _text(value, path, empty=False):
    if not isinstance(value, str) or (not empty and not value.strip()) or len(value) > 3000:
        fail("E_COMPOSITION", path, "Expected literal text of at most 3000 characters")
    return value


def _width(text, size, weight):
    # Safety margin for native Arial/PingFang fallback versus preview metrics.
    return _estimate_visual_px(text, size, weight) * CRAFT["nativeFontDifference"] + CRAFT["nativeTextSafety"]


def _lines(text, w, size, weight):
    # Conservatively estimate without inserting artificial newlines in native text.
    n = 0
    for paragraph in text.split("\n"):
        n += 1
        # Most UI labels fit on one line. Shape the whole line first instead
        # of reshaping all of its growing prefixes one character at a time.
        if _width(paragraph, size, weight) <= w:
            continue
        line = ""
        for token in re.findall(r"[A-Za-z0-9_\-./]+|[^A-Za-z0-9_\-./]", paragraph):
            for piece in ((token,) if len(token) == 1 or _width(token, size, weight) <= w else token):
                if line and _width(line + piece, size, weight) > w:
                    n += 1
                    line = piece
                else:
                    line += piece
    return n


def _label(key, name, value, w, size, color, weight=400):
    h = _lines(value, w, size, weight) * math.ceil(size * 1.40) + CRAFT["textInset"]
    return {"type": "label", "id": key, "name": name, "text": value, "w": w, "h": h,
            "fontSize": size, "fontWeight": weight, "color": color, "wrap": True}


def _box(key, name, w, children, **style):
    return {"type": "box", "id": key, "name": name, "layout": "column", "w": w, "h": "hug",
            "children": children, **style}


def _route(block, path, roles):
    if "goto" in block:
        if "cases" in block:
            fail("E_COMPOSITION", path, "Use either goto or cases")
        return [{"label": block["label"], "actions": [{"type": "link", "page": ident(block["goto"], ptr(path, "goto"))}]}]
    if "cases" not in block:
        return None  # May instead be owned by a top-level bound flow.
    items = block["cases"]
    p = ptr(path, "cases")
    if not isinstance(items, list) or not items:
        fail("E_COMPOSITION", p, "Expected ordered, nonempty action cases")
    out = []
    predicates = set()
    for i, item in enumerate(items):
        cp = ptr(p, i)
        fields(item, {"label", "when", "else", "goto", "feedback"}, cp)
        label = _text(item.get("label"), ptr(cp, "label"))
        case, actions = {"label": label}, []
        if "when" in item:
            expr = item["when"]
            if expr is True or (isinstance(expr, str) and expr.strip() in {"=true", "true", "= true"}):
                fail("E_COMPOSITION", ptr(cp, "when"), "Use a final else for a catch-all branch")
            if isinstance(expr, str):
                if expr in predicates:
                    fail("E_COMPOSITION", ptr(cp, "when"), "Duplicate condition blocks a later case")
                predicates.add(expr)
            case["when"] = expr
        if "else" in item:
            if item["else"] is not True or "when" in case or i != len(items) - 1:
                fail("E_COMPOSITION", cp, "else:true must be the last case, without when")
            if i:
                case["else"] = True
        if not ("when" in item or "else" in item) and len(items) != 1:
            fail("E_COMPOSITION", cp, "Every branch requires when or final else:true")
        if "feedback" in item:
            pfb = ptr(cp, "feedback")
            fb = item["feedback"]
            fields(fb, {"id", "text"}, pfb)
            target = ident(fb.get("id"), ptr(pfb, "id"))
            if roles.get(target) != "feedback":
                fail("E_COMPOSITION", ptr(pfb, "id"), "Feedback must name a feedback block on this screen")
            actions.append({"type": "set-text", "target": target, "text": _text(fb.get("text"), ptr(pfb, "text"))})
        if "goto" in item:
            actions.append({"type": "link", "page": ident(item["goto"], ptr(cp, "goto"))})
        if not actions:
            fail("E_COMPOSITION", cp, "A case must say what changes (feedback or goto)")
        out.append({**case, "actions": actions})
    return out


def _decision_facts(key, item, w, c, path, *, compact=False):
    if "facts" not in item:
        return []
    fp = ptr(path, "facts")
    values = item["facts"]
    if not isinstance(values, list) or not 1 <= len(values) <= 4:
        fail("E_COMPOSITION", fp, "Expected one to four decision facts")
    seen, nodes = set(), []
    for i, fact in enumerate(values):
        p = ptr(fp, i)
        fields(fact, {"id", "label", "text"}, p)
        fid = ident(fact.get("id"), ptr(p, "id"))
        if fid in seen:
            fail("E_COMPOSITION", ptr(p, "id"), "Decision fact ids must be distinct")
        seen.add(fid)
        caption = _text(fact.get("label"), ptr(p, "label"))
        value = _text(fact.get("text"), ptr(p, "text"))
        prefix = key+"_fact_"+fid
        if compact:
            nodes.append(_label(prefix, caption, caption+" · "+value, w, 14, c["muted"]))
        else:
            gap = 12
            label_w = min(112, w//3)
            nodes.append(_box(prefix+"_row", caption+"资料", w, [
                _label(prefix+"_label", caption+"标签", caption, label_w, 14, c["muted"], 600),
                _label(prefix, caption+"内容", value, w-label_w-gap, 15, c["ink"], 600)
            ], layout="row", align="start", gap=gap))
    return nodes


def _decision_queue(key, block, w, c, path, roles, feedback, *, handoff_view=False):
    """Make the decision order explicit; never infer it from copy or a color."""
    defaults = COMPOSITION_CONTRACT["decisionLabelDefaults"]
    custom = block.get("labels", {})
    lp = ptr(path, "labels")
    fields(custom, set(defaults), lp)
    labels = {**defaults, **{k: _text(v, ptr(lp, k)) for k, v in custom.items()}}
    if len({labels[s] for s in ("ready", "blocked", "done")}) != 3:
        fail("E_COMPOSITION", lp, "Give decision states distinct labels")
    ip = ptr(path, "items")
    items = block.get("items")
    if not isinstance(items, list) or len(items) > 24:
        fail("E_COMPOSITION", ip, "Expected zero to 24 queue records")
    declared = {item["status"] for item in items if isinstance(item, dict) and item.get("status") in ("ready", "blocked", "done")}
    empty = "ready" not in declared
    ancillary = {"blocked", "done"} & declared
    presentation = block.get("presentation", "rail")
    if presentation not in ("rail", "bands"):
        fail("E_COMPOSITION", ptr(path, "presentation"), "Choose rail or bands")
    bands = presentation == "bands"
    rail = not bands and w >= 800 and (bool(ancillary) if handoff_view or not empty else {"blocked", "done"} <= declared)
    reference_row = bands and w >= 800 and {"blocked", "done"} <= declared
    handoff = _text(block["handoff"], ptr(path, "handoff")) if "handoff" in block else None
    if handoff is not None and not empty:
        fail("E_COMPOSITION", ptr(path, "handoff"), "Handoff copy is only for a queue with no ready records")
    rail_w = int(w * .34) if rail else 0
    column_gap = 24
    ready_w = w - rail_w - column_gap if rail else w
    leave_rail = empty and not handoff_view
    widths = {"ready": w if leave_rail else ready_w,
              "blocked": ready_w if leave_rail and rail else rail_w or w, "done": rail_w or w}
    if reference_row:
        widths["done"] = int(w * .34)
        widths["blocked"] = w - widths["done"] - column_gap
    groups, seen = {"ready": [], "blocked": [], "done": []}, set()
    for i, item in enumerate(items):
        p = ptr(ip, i)
        if not isinstance(item, dict) or item.get("status") not in ("ready", "blocked", "done"):
            fail("E_COMPOSITION", ptr(p, "status"), "Choose ready, blocked or done")
        status = item["status"]
        fields(item, {"id", "label", "detail", "status"} | ({"action", "link", "deadline", "priority", "facts"} if status == "ready" else set()), p)
        iid = ident(item.get("id"), ptr(p, "id"))
        if iid in seen:
            fail("E_COMPOSITION", ptr(p, "id"), "Decision record IDs must be unique within the queue")
        seen.add(iid)
        label = _text(item.get("label"), ptr(p, "label"))
        detail = _text(item.get("detail"), ptr(p, "detail"))
        priority = item.get("priority", "normal")
        if priority not in ("normal", "urgent"):
            fail("E_COMPOSITION", ptr(p, "priority"), "Choose urgent or normal")
        urgent = priority == "urgent"
        # Prefix record and group IDs separately, including when a record is named "ready".
        rid = key + "_record_" + iid
        width = widths[status]
        pad = 16 if status != "ready" else 20
        rw = width - 2 * pad
        horizontal = status == "ready" and rw >= 450
        action_w = min(200, rw * 2 // 5) if horizontal else rw
        copy_w = rw - action_w - 16 if horizontal else rw
        description = [
            _label(rid+"_title", label+"标题", label, copy_w, 19 if status == "ready" else 17, c["ink"], 700),
            _label(rid+"_detail", label+"说明", detail, copy_w, 15, c["muted"]),
            *_decision_facts(rid,item,copy_w,c,p,compact=True),
        ]
        if "deadline" in item:
            deadline = _text(item["deadline"], ptr(p, "deadline"))
            description.insert(1, _label(rid+"_deadline", label+"答复时限", deadline, copy_w, 14,
                                         c["accent"] if urgent else c["ink"], 700))
        body = [_box(rid+"_copy", label+"信息", copy_w, description, gap=4)]
        if status == "ready":
            caption = _text(item.get("action"), ptr(p,"action"))
            target = ident(item.get("link"), ptr(p, "link"))
            button = _block({"id": rid+"_action", "role": "action", "label": caption,
                             "goto": target, "style": "primary" if urgent else "secondary"}, action_w, c, p, roles, feedback)
            button["name"] = caption+" · "+label
            body.append(button)
        layout = {"layout": "row", "align": "center"} if horizontal else {}
        record = _box(rid, label+"记录", width, body, **layout, padding=pad,
                                   gap=16 if horizontal else 10, radius=10,
                                   fill=c["surface"] if status == "ready" else c["paper"], stroke=c["accent"] if urgent else c["rule"])
        groups[status].append((not urgent, record))
    sections = []
    for status, ranked in groups.items():
        records = [record for _, record in sorted(ranked, key=lambda pair: pair[0])]
        if not records and status != "ready":
            continue
        gid = key + "_group_" + status
        name = labels[status]
        width = widths[status]
        heading_w = width - 32 if status == "ready" and not records else width
        heading = _label(gid+"_title", name+"分组标题", f"{name} · {len(records)}", heading_w, 20,
                         c["accent"] if status == "ready" and records else c["ink"], 700)
        if status == "ready" and not records:
            inner = width - 32
            records = [_label(gid+"_empty", name+"空状态", labels["empty"], inner, 16, c["ink"], 600)]
            if handoff is not None:
                records.append(_label(gid+"_handoff", "交接说明", handoff, inner, 15, c["muted"]))
            sections.append(_box(gid, name+"分组", width, [heading, *records], gap=6, padding=16,
                                 fill=c["emphasis"], stroke=c["rule"], radius=10))
            continue
        sections.append(_box(gid, name+"分组", width, [heading, *records], gap=8))
    if (leave_rail and rail) or reference_row:
        reference = _box(key+"_reference", "等待与办结", w, sections[1:], layout="row",
                         align="start", gap=column_gap)
        return _box(key, "处理队列", w, [sections[0], reference], gap=24)
    if rail:
        reference = _box(key+"_reference", "等待与办结", rail_w, sections[1:], gap=24)
        return _box(key, "处理队列", w, [sections[0], reference], layout="row", align="start", gap=column_gap)
    return _box(key, "处理队列", w, sections, gap=24)


def _block(block, w, colors, bp, roles, feedback_variants, *, on_receipt=False, decision_contexts=None, decision_handoffs=None):
    role, key = block["role"], block["id"]
    if role in {"lead", "note", "feedback"}:
        body = _text(block.get("text"), ptr(bp, "text"), empty=(role == "feedback"))
        size = {"lead": 18, "note": 14, "feedback": 14}[role]
        default_name = {"lead": "页面简介", "note": "补充说明", "feedback": "表单反馈"}[role]
        name = _text(block["name"], ptr(bp, "name")) if "name" in block else default_name
        node = _label(key, name, body, w, size,
                      colors["warning" if role == "feedback" else "muted"], 500 if role == "feedback" else 400)
        if role == "feedback":
            # Reserve room for all declared messages, not only for initial text.
            node["h"] = max([node["h"]] + [_label(key, "", value, w, size, colors["warning"], 500)["h"]
                                            for value in feedback_variants.get(key, [])])
        return node
    if role == "status":
        value = _text(block.get("text"), ptr(bp, "text"))
        return _label(key, "处理状态", value, w, 21 if on_receipt else 15, colors["accent"], 700)
    if role == "decisionQueue":
        return _decision_queue(key, block, w, colors, bp, roles, feedback_variants)
    if role == "decisionHandoff":
        return _decision_queue(key, decision_handoffs[key], w, colors, bp, roles, feedback_variants, handoff_view=True)
    if role == "decisionContext":
        record = decision_contexts[key]
        inner = w - 32
        label = _text(record.get("label"), bp)
        status = _text(record.get("detail"), bp)
        nodes = [_label(key+"_subject", "申请名称", label, inner, 19, colors["ink"], 700)]
        if "deadline" in record:
            deadline = _text(record["deadline"], bp)
            nodes.append(_label(key+"_deadline", "答复时限", deadline, inner, 15, colors["accent"], 700))
        nodes.append(_label(key+"_detail", "审核前已知信息", status, inner, 15, colors["muted"]))
        nodes.extend(_decision_facts(key,record,inner,colors,bp))
        return _box(key, "本次申请摘要", w, nodes, gap=6, padding=16,
                    fill=colors["emphasis"], stroke=colors["rule"], radius=10)
    if role == "summary":
        caption = _text(block.get("label"), ptr(bp,"label"))
        values = block.get("items")
        if not isinstance(values,list) or not 1 <= len(values) <= 4:
            fail("E_COMPOSITION", ptr(bp,"items"), "Expected one to four important facts")
        inner = w if on_receipt else w - 40
        size = block.get("size", "normal")
        if size not in ("normal", "prominent"):
            fail("E_COMPOSITION", ptr(bp,"size"), "Expected normal or prominent")
        columns = len(values) if inner >= 410 and len(values) <= 2 else 1
        col_w = (inner - (columns - 1) * 16) // columns
        facts = []
        for i, cell in enumerate(values):
            ip = ptr(ptr(bp,"items"),i)
            fields(cell,{"id","label","text"},ip)
            sub = ident(cell.get("id"),ptr(ip,"id"))
            if sub in roles or any(n["id"] == sub+"_item" for n in facts):
                fail("E_COMPOSITION", ptr(ip,"id"), "Important fact IDs cannot conflict")
            head = _text(cell.get("label"),ptr(ip,"label"))
            value = _text(cell.get("text"),ptr(ip,"text"))
            facts.append(_box(sub+"_item",head+"区",col_w,[
                _label(sub+"_label",head+"标签",head,col_w,14,colors["muted"],600),
                _label(sub,head,value,col_w,28 if size=="prominent" else 20,colors["ink"],700)
            ],gap=4))
        if columns > 1:
            facts = [{"type":"box","layout":"row","id":key+"_rows","name":caption+"栏目",
                      "w":inner,"h":"hug","gap":16,"align":"start","children":facts}]
        head = _label(key+"_head",caption+"标题",caption,inner,15,
                      colors["muted"] if on_receipt else colors["accent"],700)
        if on_receipt:
            return _box(key,caption,w,[head,*facts],gap=8)
        return _box(key,caption,w,[head,*facts],gap=10,padding=20,
                    fill=colors["emphasis"],stroke=colors["rule"],radius=10)
    if role == "collection":
        label_defaults = COMPOSITION_CONTRACT["collectionLabelDefaults"]
        custom = block.get("labels", {})
        lp = ptr(bp, "labels")
        fields(custom, set(label_defaults), lp)
        copy = {**label_defaults, **{key: _text(value, ptr(lp, key)) for key, value in custom.items()}}
        entries = block.get("items")
        if not isinstance(entries, list) or not 1 <= len(entries) <= 24:
            fail("E_COMPOSITION", ptr(bp, "items"), "Expected 1–24 collection entries")
        columns = 3 if w >= 800 else 2 if w >= 504 else 1
        gap = 16
        tile = (w - (columns - 1) * gap) // columns
        inner = tile - 32
        # A scan task with many same-shaped entries should read down columns,
        # not force readers to zigzag across repeated cards. Keep a stacking
        # fallback at widths where the facts and button cannot coexist.
        list_mode = w >= 760 or (bool(custom) and len(entries) >= 5 and w >= 580)
        panels, known = [], set()
        if custom:
            action_w = max(100, math.ceil(_width(copy["compactAction"], 16, 600) + 32))
            fact_width = w - action_w - 3*gap
            list_mode = list_mode and fact_width >= 400
            name_w, site_w = int(fact_width*.38), int(fact_width*.34)
            time_w = fact_width - name_w - site_w
        elif list_mode:
            name_w, site_w, time_w = int(w*.23), int(w*.25), int(w*.22)
            action_w = w - name_w - site_w - time_w - 3*gap
        if list_mode:
            widths = (name_w, site_w, time_w, action_w)
            headers = [
                _label(key + "_head" + str(j), "目录列标题", title, column_w, 13, colors["muted"], 600)
                for j, (title, column_w) in enumerate(zip((copy[k] for k in ("item", "location", "time", "action")), widths))
            ]
            head = {"type":"box", "layout":"row", "id":key+"_head", "name":"目录表头", "w":w, "h":"hug",
                    "gap":gap, "children":headers}
        for i, item in enumerate(entries):
            ip = ptr(ptr(bp, "items"), i)
            fields(item, {"id", "label", "subtitle", "detail", "link"}, ip)
            iid = ident(item.get("id"), ptr(ip, "id"))
            if iid in roles or iid in known or iid.startswith("Composition"):
                fail("E_COMPOSITION", ptr(ip, "id"), "Collection action ID conflicts with another block or action")
            known.add(iid)
            title = _text(item.get("label"), ptr(ip, "label"))
            subtitle = _text(item.get("subtitle"), ptr(ip, "subtitle"))
            detail = _text(item.get("detail"), ptr(ip, "detail"))
            # The function and domain come from the plan. A row/tile already
            # names its item; don't squeeze a second copy of a long name into its button.
            cta = copy["compactAction"] if custom and list_mode else copy["verb"] + " " + title
            limit = action_w if list_mode else inner
            if _width(cta, 16, 600) > limit - 32:
                cta = copy["compactAction"]
            if list_mode:
                # Center the compact single-line rows. When content wraps,
                # align the first lines so one tall fact cannot move its neighbors.
                wrapped = (_lines(title, name_w, 18, 600) > 1
                           or _lines(subtitle, site_w, 15, 400) > 1
                           or _lines(detail, time_w, 15, 400) > 1)
                button = _block({"id": iid, "role": "action", "label": cta,
                                "goto": item.get("link"), "style": "secondary"}, action_w, colors, ip, roles, feedback_variants)
                button["name"] = (copy["verb"] if custom else "选择设备") + " · " + title
                cells = [
                    _label(iid + "_name", (copy["item"] if custom else "器材名称"), title, name_w, 18, colors["ink"], 600),
                    _label(iid + "_site", copy["location"], subtitle, site_w, 15, colors["ink"]),
                    _label(iid + "_slot", copy["time"], detail, time_w, 15, colors["muted"]), button,
                ]
                row = {"type":"box", "layout":"row", "align":"start" if wrapped else "center", "id":iid+"_row",
                       "name":title+"记录", "w":w, "h":"hug", "gap":gap, "children":cells}
                line={"type":"box","children":[],"id":iid+"_rule","name":"行分隔线",
                      "w":w,"h":1,"fill":colors["rule"]}
                panels.append(_box(iid+"_pair",title+(copy["verb"]+"入口" if custom else "预约入口"),w,[line,row],gap=6))
                continue
            button = _block({"id": iid, "role": "action", "label": cta,
                             "goto": item.get("link"), "style": "secondary"}, inner, colors, ip, roles, feedback_variants)
            if custom:
                button["name"] = copy["verb"] + " · " + title
            segments = [
                _label(iid + "_name", copy["item"] if custom else "器材名称", title, inner, 22, colors["ink"], 700),
                _label(iid + "_site", copy["location"], subtitle, inner, 14, colors["muted"]),
                _label(iid + "_slot", copy["time"], detail, inner, 14, colors["muted"]), button
            ]
            panels.append(_box(iid + "_tile", title + (copy["verb"]+"入口" if custom else "预约入口"), tile, segments,
                               gap=8, padding=16, fill=colors["surface"], stroke=colors["rule"], radius=12))
        if list_mode:
            return _box(key,copy["group"],w,[head, *panels],gap=6)
        rows = []
        for i in range(0, len(panels), columns):
            rows.append({"type": "box", "layout": "row", "id": f"{key}_row{i//columns+1}",
                         "name": f"{copy['group'] if custom else '器材目录'}第 {i//columns+1} 组", "w": w, "h": "hug",
                         "gap": gap, "children": panels[i:i+columns]})
        return _box(key, copy["group"], w, rows, gap=gap)
    if role == "native":
        node = block.get("node")
        if not isinstance(node, dict) or node.get("id") != key:
            fail("E_COMPOSITION", ptr(bp, "node"), "A native escape must carry the same id as the block")
        return node
    label = _text(block.get("label"), ptr(bp, "label"))
    if role in {"fact", "section"}:
        body = _text(block.get("text"), ptr(bp, "text"))
        return _box(key + "_group", label + "区", w, [
            _label(key + "_label", label, label, w, 13 if role == "fact" else 16, colors["muted" if role == "fact" else "ink"], 600),
            _label(key, label + "内容", body, w, 18 if role == "fact" else 16, colors["ink"], 600 if role == "fact" else 400)
        ], gap=4)
    if role == "input":
        value = _text(block.get("value", ""), ptr(bp, "value"), empty=True)
        multiline = block.get("multiline", False)
        if not isinstance(multiline, bool):
            fail("E_COMPOSITION", ptr(bp, "multiline"), "Expected true or false")
        inputs = [
            _label(key + "_label", label + "标签", label, w, 15, colors["ink"], 600),
            {"type": "textarea" if multiline else "input", "id": key, "name": label, "w": w, "h": 112 if multiline else 50, "fontSize": 16,
             "value": value, "color": colors["ink"], "fill": colors["surface"], "stroke": colors["rule"],
             "textPaddingX": 12, "radius": 8,
             "styles": {"focused": {"fill": colors["surface"], "stroke": colors["accent"], "strokeWidth": 2}}}
        ]
        if "hint" in block:
            hint = _text(block["hint"], ptr(bp,"hint"))
            # Keep the help visible before typing and leave the immediate
            # space after the input for live feedback, not repeated help.
            inputs.insert(1, _label(key+"_hint",label+"说明",hint,w,13,colors["muted"]))
        return _box(key + "_group", label+"区", w, inputs, gap=8)
    style = block.get("style", "primary")
    if style not in COMPOSITION_CONTRACT["styles"]:
        fail("E_COMPOSITION", ptr(bp, "style"), "Use primary, secondary, or quiet")
    primary = style == "primary"
    quiet = style == "quiet"
    font = 16
    if _width(label, font, 600) > w - 32:
        fail("E_COMPOSITION", ptr(bp, "label"), "Action caption is too wide; use a concise label")
    node = {"type": "button", "id": key, "name": label, "text": label, "w": w, "h": 50,
            "fontSize": font, "fontWeight": 600, "radius": 8, "fill": colors["button"] if primary else colors["surface"],
            "stroke": colors["button"] if primary else colors["rule"],
            "color": colors["on"] if primary else colors["accent"] if quiet else colors["ink"]}
    if quiet:
        node.update(fill="transparent", strokeWidth=0)
    cases = _route(block, bp, roles)
    if cases:
        node["on"] = {"click": {"cases": cases}}
    if "description" in block:
        note = _text(block["description"], ptr(bp, "description"))
        return _box(key+"_choice", label+"与说明", w, [
            node, _label(key+"_description", label+"说明", note, w, 14, colors["muted"]),
        ],gap=5)
    return node


def _is_task_workflow(entries):
    """Keep author order and fallback for arbitrary/custom block mixes."""
    kinds = [block["role"] for block, _ in entries]
    knobs = {"input", "feedback", "action"}
    first = next((i for i, role in enumerate(kinds) if role in knobs), len(kinds))
    actions = [block.get("style", "primary") for block, _ in entries[first:] if block["role"] == "action"]
    return (first > 0 and kinds[first:first+2] == ["input", "feedback"]
            and all(role == "action" for role in kinds[first+2:])
            and actions == ["primary", "secondary"])


def _workflow_content(layout, entries, make, hero, colors, main, total, split):
    # Structure follows the reader's job: read prerequisites, act, recover.
    # Secondary navigation never competes with the actual submit control.
    if layout == "task" and _is_task_workflow(entries):
        first = next(i for i, (b, _) in enumerate(entries) if b["role"] == "input")
        facts, form, back = entries[:first], entries[first:-1], entries[-1]
        controls_w = min(356, int(total * 0.47)) if split else main
        gap = 24
        story_w = total - controls_w - gap if split else main
        pad = 16 if controls_w < 320 else 24
        action_w = controls_w - 2 * pad
        if _width(_text(form[-1][0].get("label"), ptr(form[-1][1], "label")), 16, 600) > action_w - 32:
            return None  # The original layout may fit a long localized action.
        story = _box("CompositionStory", "操作前须知", story_w,
                     [make(e, story_w) for e in facts], gap=16)
        form_nodes = [make(e, action_w) for e in form]
        # The feedback strip is inside the form, directly below its owner.
        card = _box("CompositionControls", "主要操作与反馈", controls_w, form_nodes,
                    gap=8, padding=pad, fill=colors["surface"], stroke=colors["rule"], radius=16)
        back_node = make(back, controls_w)
        actions = _box("CompositionTaskActions", "主要操作与返回", controls_w, [card, back_node], gap=12)
        children = [story, actions]
        return [
            _box("CompositionHeadline", "页眉与标题", total if split else main, hero, gap=8),
            {"type": "box", "id": "CompositionContent", "name": "须知与操作", "layout": "row" if split else "column",
             "align": "start", "w": total if split else main, "h": "hug", "gap": gap, "children": children},
        ]
    if layout == "handoff" and [b["role"] for b, _ in entries][:2] == ["status", "summary"] and len(entries) >= 3:
        last = entries[-1]
        if last[0]["role"] != "action" or last[0].get("style", "primary") != "secondary":
            return None
        if any(b["role"] not in {"section", "note"} for b, _ in entries[2:-1]):
            return None
        # Use one receipt for status, handoff facts and instructions, in
        # their source order. Return stays outside the confirmation itself.
        pad = 16 if main < 480 else 24
        inner = main - pad * 2
        status, facts, *guidance = [make(e, inner, on_receipt=True) for e in entries[:-1]]
        rule = {"type": "box", "children": [], "id": "CompositionReceiptRule", "name": "凭证与详情的分隔线",
                "w": inner, "h": 1, "fill": colors["rule"], "strokeWidth": 0}
        body = [status, rule, facts, *guidance]
        result = _box("CompositionReceiptBody", "处理结果与下一步", main, body, gap=16,
                      padding=pad, fill=colors["surface"], stroke=colors["rule"], radius=16)
        return [
            _box("CompositionHeadline", "页眉与标题", main, hero, gap=8),
            result, make(last, main),
        ]
    return None


def _expand_decision_outcomes(pages):
    """Lower an outcome contract to native navigation or a dedicated form page."""
    taken = {page["id"] for page in pages if isinstance(page, dict) and isinstance(page.get("id"), str)}
    destinations = set(taken)
    form_owners = {}
    for i, page in enumerate(list(pages)):
        if not isinstance(page, dict) or not isinstance(page.get("composition"), dict):
            continue
        plan = page["composition"]
        blocks = plan.get("blocks")
        if not isinstance(blocks, list):
            continue
        lowered = []
        shared = [b for b in blocks if isinstance(b, dict) and b.get("role") == "decisionContext"]
        sibling_ids = [b.get("id") for b in blocks if isinstance(b, dict)]
        owner = page.get("id")
        found = False
        for j, block in enumerate(blocks):
            if not isinstance(block, dict) or block.get("role") != "decisionOutcomes":
                lowered.append(block)
                continue
            bp = f"/pages/{i}/composition/blocks/{j}"
            if found or len(shared) > 1:
                fail("E_COMPOSITION", bp, "A decision screen can define one outcome group and one context")
            found = True
            owner = ident(owner, f"/pages/{i}/id")
            fields(block, {"id", "role", "options"}, bp)
            prefix = ident(block.get("id"), ptr(bp, "id"))
            if prefix.startswith("Composition") or sibling_ids.count(prefix) != 1:
                fail("E_COMPOSITION", ptr(bp, "id"), "Decision group id must be unique and cannot start with Composition")
            options = block.get("options")
            if not isinstance(options, list) or not 2 <= len(options) <= 4:
                fail("E_COMPOSITION", ptr(bp, "options"), "Expected two to four outcomes")
            seen, styles = set(), []
            for k, option in enumerate(options):
                op = ptr(ptr(bp, "options"), k)
                fields(option, {"id", "label", "goto", "style", "requireText", "description"}, op)
                key = ident(option.get("id"), ptr(op, "id"))
                if key in seen:
                    fail("E_COMPOSITION", ptr(op, "id"), "Outcome ids must be distinct")
                seen.add(key)
                caption = _text(option.get("label"), ptr(op, "label"))
                result = ident(option.get("goto"), ptr(op, "goto"))
                if result == owner or result not in destinations:
                    fail("E_COMPOSITION", ptr(op, "goto"), "An outcome needs a declared result page other than the decision screen")
                style = option.get("style", "primary" if k == 0 else "secondary")
                if style not in ("primary", "secondary"):
                    fail("E_COMPOSITION", ptr(op, "style"), "Choose primary or secondary")
                styles.append(style)
                target = result
                if "requireText" in option:
                    fp = ptr(op, "requireText")
                    form = option["requireText"]
                    fields(form, {"page", "title", "label", "hint", "missing", "submit", "cancel", "focusOnDesktop", "multiline"}, fp)
                    target = ident(form.get("page"), ptr(fp, "page"))
                    if target in taken:
                        fail("E_COMPOSITION", ptr(fp, "page"), "The generated form page id cannot collide with a declared or generated page")
                    taken.add(target)
                    title = _text(form.get("title"), ptr(fp, "title"))
                    label = _text(form.get("label"), ptr(fp, "label"))
                    submit = _text(form.get("submit"), ptr(fp, "submit"))
                    cancel = _text(form.get("cancel"), ptr(fp, "cancel"))
                    hint = _text(form["hint"], ptr(fp, "hint")) if "hint" in form else ""
                    input_block = {"id": "requirement", "role": "input", "label": label,
                                   "hint": "必填。"+hint, "multiline": form.get("multiline", False)}
                    body = [
                        *([dict(shared[0], id="outcomeContext")] if shared else []),
                        input_block,
                        {"id": "validation", "role": "feedback", "text": "", "name": label+"填写提示"},
                        {"id": "submit", "role": "action", "label": submit, "cases": [
                            {"label": label+"未填写：提示补充", "when": '=@requirement == ""',
                             "feedback": {"id": "validation", "text": _text(form.get("missing"), ptr(fp, "missing"))}},
                            {"label": label+"已填写："+submit, "else": True, "goto": result},
                        ]},
                    ]
                    form_plan = {field: plan[field] for field in ("look", "brand") if field in plan}
                    form_plan.update(title=title, layout="decision" if plan.get("layout") == "decision" else "task", blocks=body,
                                     navigation={"id": "cancel", "label": cancel, "goto": owner})
                    generated = {"id": target, "name": title, "composition": form_plan}
                    if "canvas" in page:
                        generated["canvas"] = page["canvas"]
                    autofocus = form.get("focusOnDesktop", False)
                    if not isinstance(autofocus, bool):
                        fail("E_COMPOSITION", ptr(fp, "focusOnDesktop"), "Expected true or false")
                    size = generated.get("canvas")
                    width = size.get("w") if isinstance(size, dict) else (size[0] if isinstance(size, list) and size else None)
                    if autofocus and type(width) is int and width >= 760:
                        generated["on"] = {"load": {"cases": [{
                            "label": "进入补资料页：定位到"+label,
                            "actions": [{"type": "focus", "target": "requirement"}],
                        }]}}
                    pages.append(generated)
                    form_owners[target] = owner
                action = {"role": "action", "id": prefix+"_"+key, "label": caption,
                          "style": style, "goto": target}
                if "description" in option:
                    action["description"] = _text(option["description"], ptr(op, "description"))
                lowered.append(action)
            if styles.count("primary") != 1:
                fail("E_COMPOSITION", ptr(bp, "options"), "Exactly one outcome must be primary")
        if found:
            plan["blocks"] = lowered
    return form_owners


def expand_composition_pages(spec):
    pages = spec.get("pages")
    if not isinstance(pages, list):
        return
    form_owners = _expand_decision_outcomes(pages)
    # Index before expanding any page; references work in either page order.
    records, queues = {}, {}
    for source in pages:
        if not isinstance(source, dict) or not isinstance(source.get("id"), str):
            continue
        plan = source.get("composition")
        if not isinstance(plan, dict) or not isinstance(plan.get("blocks"), list):
            continue
        for queue in plan["blocks"]:
            if not isinstance(queue, dict) or queue.get("role") != "decisionQueue" or not isinstance(queue.get("id"), str):
                continue
            queues.setdefault((source["id"], queue["id"]), []).append(queue)
            for record in queue["items"] if isinstance(queue.get("items"), list) else ():
                if isinstance(record, dict) and isinstance(record.get("id"), str):
                    ref = (source["id"], queue["id"], record["id"])
                    records.setdefault(ref, []).append(record)
    bound_owners = {
        ref for chart in spec.get("statecharts", {}).values()
        if isinstance(chart.get("bind"), dict) and isinstance(chart["bind"].get("events"), dict)
        for ref in chart["bind"]["events"].values() if isinstance(ref, str)
    }
    for i, page in enumerate(pages):
        if not isinstance(page, dict) or "composition" not in page:
            continue
        p = ptr(ptr("/pages", i), "composition")
        if "reflow" in page:
            fail("E_REFLOW", ptr(ptr("/pages", i), "reflow"), "Use a shared RP/1 root for automatic reflow; composition has its own layout")
        if any(k in page for k in ("root", "layout", "children", "master", "masters", "slot", "device", "shell")) or "device" in spec:
            fail("E_COMPOSITION", p, "Composition owns the visible page. Use an explicit canvas, not a second root, master or device frame.")
        plan = page.pop("composition")
        if isinstance(plan, dict) and plan.get("layout") == "flagship":
            compile_flagship(page, plan, p)
            continue
        fields(plan, {"look", "brand", "title", "blocks", "layout", "navigation", "visual", "comparison", "designCraft"}, p)
        layout = plan.get("layout", "default")
        if layout not in COMPOSITION_CONTRACT["layouts"]:
            fail("E_COMPOSITION", ptr(p, "layout"), "Unknown page layout role")
        mood = plan.get("look", "clear")
        if not isinstance(mood, str) or mood not in PALETTES:
            fail("E_COMPOSITION", ptr(p, "look"), "Choose paper, night or clear")
        title = _text(plan.get("title"), ptr(p, "title"))
        brand = _text(plan.get("brand", spec.get("name", "原型")), ptr(p, "brand"))
        size = page.get("canvas", {"w": 402, "h": 874})
        if isinstance(size, list) and len(size) == 2:
            size = {"w": size[0], "h": size[1]}
        fields(size, {"w", "h"}, ptr(p, "canvas"))
        w, h = size.get("w"), size.get("h")
        if type(w) is not int or type(h) is not int or not (320 <= w <= 2048 and 480 <= h <= 1600):
            fail("E_COMPOSITION", ptr(p, "canvas"), "Canvas must be 320–2048 px wide and 480–1600 px high")
        blocks = plan.get("blocks")
        if not isinstance(blocks, list) or len(blocks) > 48:
            fail("E_COMPOSITION", ptr(p, "blocks"), "Expected at most 48 semantic blocks")
        roles, entries, decision_contexts, decision_handoffs = {}, [], {}, {}
        feedback_variants = {}
        for j, block in enumerate(blocks):
            bp = ptr(ptr(p, "blocks"), j)
            if not isinstance(block, dict) or not isinstance(block.get("role"), str) or block["role"] not in ROLES:
                fail("E_COMPOSITION", bp, "Choose role: " + ", ".join(ROLES))
            role = block["role"]
            fields(block, {"id", "role"} | ROLES[role], bp)
            key = ident(block.get("id"), ptr(bp, "id"))
            if key.startswith("Composition") or key in roles:
                fail("E_COMPOSITION", ptr(bp, "id"), "Block id must be unique and cannot start with Composition")
            if role == "action" and not ("goto" in block or "cases" in block):
                page_key = page.get("id") or page.get("slug")
                if f"{page_key}/{key}" not in bound_owners:
                    fail("E_COMPOSITION", bp, "A visible action requires goto, cases, or an owning bound flow")
            if role == "decisionContext":
                ref = tuple(ident(block.get(k), ptr(bp, k)) for k in ("page", "queue", "item"))
                matches = records.get(ref, [])
                owner = form_owners.get(page.get("id"), page.get("id"))
                if len(matches) != 1 or matches[0].get("status") != "ready" or matches[0].get("link") != owner:
                    fail("E_COMPOSITION", bp, "Context must refer to exactly one ready record which links to this page")
                decision_contexts[key] = matches[0]
            if role == "decisionHandoff":
                ref = tuple(ident(block.get(k), ptr(bp, k)) for k in ("page", "queue"))
                matches = queues.get(ref, [])
                if len(matches) != 1 or not isinstance(matches[0].get("items"), list):
                    fail("E_COMPOSITION", bp, "Handoff must refer to one declared decision queue")
                original = matches[0]
                decision_handoffs[key] = {
                    **original,
                    "items": [item for item in original["items"]
                              if isinstance(item, dict) and item.get("status") in ("blocked", "done")],
                    "handoff": _text(block.get("text"), ptr(bp, "text")),
                }
            roles[key] = role
            if isinstance(block.get("cases"), list):
                for branch in block["cases"]:
                    fb = branch.get("feedback") if isinstance(branch, dict) else None
                    if isinstance(fb, dict) and isinstance(fb.get("id"), str) and isinstance(fb.get("text"), str):
                        feedback_variants.setdefault(fb["id"], []).append(fb["text"])
            entries.append((block, bp))
        for key, role in roles.items():
            if role in {"fact", "section", "input"} and ({key + "_label", key + "_group", key+"_hint"} & roles.keys()):
                fail("E_COMPOSITION", ptr(p, "blocks"), "Block id collides with generated group or label for " + key)
        for block, bp in entries:
            key = block["id"]
            if block["role"] == "action" and "description" in block and ({key+"_choice", key+"_description"} & roles.keys()):
                fail("E_COMPOSITION", bp, "Action description id conflicts with another block")
        c = _page_palette(spec, plan, mood)
        direction = plan.get("designCraft")
        if direction:
            fields(direction, {"palette", "font", "rationale"}, ptr(p, "designCraft"))
            palette = direction["palette"]
            c = {**c, "paper": palette["background"], "surface": palette["surface"],
                 "ink": palette["ink"], "muted": palette["muted"], "accent": palette["accent"],
                 "button": palette["accent"], "on": palette["onAccent"]}
        wide = w >= 760
        margin = min(88, max(48, 8 * (w // 96))) if wide else 24
        total = w - 2 * margin
        left = [(b, bp) for b, bp in entries if b["role"] not in {"input", "feedback", "action"}]
        right = [(b, bp) for b, bp in entries if b["role"] in {"input", "feedback", "action"}]
        decision = layout == "decision"
        split = wide and (bool(left and right) if decision
                          else layout not in ("catalog", "receipt", "handoff") and len(left) >= 2 and len(right) >= 2)
        gap = 28 if decision else 48
        side = min(350, int(total * .36)) if split and decision else min(400, int(total * .42)) if split else 0
        main = total - side - gap if split else total if layout == "catalog" or "designCraft" in plan else min(total, 680)
        is_catalog = layout == "catalog"
        comparison = "comparison" in plan
        full_header = comparison or layout in ("task", "decision") and split
        heading_w = total if full_header else main
        hero = [
            _label("CompositionBrand", "品牌栏", brand, heading_w, 14, c["accent"], 700),
            {"type": "box", "children": [], "id": "CompositionAccent", "name": "标题强调线", "w": 48, "h": 4, "fill": c["accent"]},
            _label("CompositionTitle", "页面主标题", title, heading_w, 44 if wide else 34, c["ink"], 700),
        ]
        if "navigation" in plan:
            np = ptr(p, "navigation")
            nav = plan["navigation"]
            fields(nav, {"id", "label", "goto"}, np)
            nav_key = ident(nav.get("id"), ptr(np, "id"))
            if nav_key in roles or nav_key.startswith("Composition"):
                fail("E_COMPOSITION", ptr(np, "id"), "Header navigation id conflicts with a semantic block")
            caption = _text(nav.get("label"), ptr(np, "label"))
            nav_w = min(heading_w, max(116, math.ceil(_width(caption, 16, 600) + 40)))
            control = _block({**nav, "role": "action", "style": "quiet"}, nav_w, c, np, roles, feedback_variants)
            if heading_w - nav_w >= 176:
                brand_cell = _label("CompositionBrand", "品牌栏", brand, heading_w - nav_w - 12, 14, c["accent"], 700)
                hero[0] = _box("CompositionMasthead", "标识与页首导航", heading_w, [brand_cell, control],
                               layout="row", align="center", gap=12)
            else:
                hero.insert(1, control)
        visual_path = ptr(p, "visual")
        if comparison and "visual" in plan:
            fail("E_COMPARISON", ptr(p,"comparison"), "Choose one leading visual, comparison or numeric-input scene")
        if "visual" in plan:
            scene, visual_source, visual_cases = compile_visual_relation(plan["visual"], entries, heading_w, visual_path)
            hero.append(scene)
        make = lambda e, width, **style: _block(e[0], width, c, e[1], roles, feedback_variants,
                                              decision_contexts=decision_contexts, decision_handoffs=decision_handoffs, **style)
        if comparison:
            if layout != "default":
                fail("E_COMPARISON",ptr(p,"layout"),"A comparison owns the leading layout. Keep layout at default.")
            chart = build_paired_comparison(plan["comparison"], total, c, ptr(p,"comparison"),
                                            set(roles) | ({nav_key} if "navigation" in plan else set()))
            content = [_box("CompositionHeadline","页眉",total,hero,gap=8),chart]
            if entries:
                content.append(_box("CompositionContext","补充资料",total,[make(e,min(total,680)) for e in entries],gap=10))
        workflow = content if comparison else _workflow_content(layout, entries, make, hero, c, main, total, split)
        if workflow is not None:
            content = workflow
        elif split and decision:
            reference = _box("CompositionStory", "决策所需资料", side, [make(e, side) for e in left], gap=16)
            panel = _box("CompositionControls", "决策与操作", main, [make(e, main-40) for e in right],
                         gap=12, padding=20, fill=c["surface"], stroke=c["rule"], radius=16)
            content = [_box("CompositionHeadline","页眉与标题",total,hero,gap=8),
                       _box("CompositionContent", "决策与资料两栏", total, [panel, reference],
                            layout="row", align="start", gap=gap)]
        elif split:
            col = _box("CompositionStory", "页面内容", main, ([] if full_header else hero) + [make(e, main) for e in left], gap=20)
            panel = _box("CompositionControls", "操作区", side, [make(e, side - 48) for e in right],
                         gap=12, padding=24, fill=c["surface"], stroke=c["rule"], radius=16)
            content = [{"type": "box", "id": "CompositionContent", "name": "正文与操作", "layout": "row",
                        "justify": "start", "align": "start", "w": total, "h": "hug", "gap": gap, "children": [col, panel]}]
            if full_header:
                content.insert(0,_box("CompositionHeadline","页眉与标题",total,hero,gap=8))
        else:
            content = [_box("CompositionStory", "页面内容与操作", main, hero + [make(e, main) for e in entries], gap=12 if is_catalog else 16)]
        root = _box(EDITOR_LAYOUT_ID, "页面排版", w, content, gap=20 if full_header or workflow is not None else 0, padding=[32 if (is_catalog or full_header) and wide else (48 if wide else 32), margin], fill=c["paper"])
        # Keep background full-height while allowing native page scroll for long content.
        background = {"type": "box", "children": [], "id": "CompositionBackground", "name": "页面背景", "x": 0, "y": 0,
                      "w": w, "h": h, "fill": c["paper"], "strokeWidth": 0}
        if "visual" in plan:
            attach_visual_relation(root, visual_source, visual_cases, visual_path)
        if direction:
            def polish(node):
                if node["type"] in {"label", "paragraph", "button", "badge"}:
                    node.setdefault("fontFamily", direction["font"])
                if node["type"] == "box" and node.get("children") and node.get("stroke") == c["rule"]:
                    node.pop("stroke")
                    node["strokeWidth"] = 0
                for child in node.get("children", []):
                    polish(child)
            polish(root)
        page["canvas"] = size
        page["root"] = {"type": "box", "id": "CompositionRoot", "name": "页面", "layout": "stack",
                        "w": w, "h": "hug", "children": [background, {**root, "x": 0, "y": 0}]}
