"""Compile a semantic page into native RP/1 nodes, not a picture or HTML."""
import json
import math
import re
from pathlib import Path

from .core import _estimate_visual_px, fail, fields, ident, ptr

PALETTES = {
    "paper": dict(paper="#F8F5ED", ink="#20281B", muted="#50584A", accent="#354B2B",
                  surface="#FFFFFF", rule="#D5D9CD", button="#354B2B", on="#FFFFFF", warning="#8C3020"),
    "night": dict(paper="#121D23", ink="#F5F8F5", muted="#C1CFD4", accent="#C6FA83",
                  surface="#1C2B34", rule="#405561", button="#C6FA83", on="#162714", warning="#FFD299"),
    "clear": dict(paper="#F2F6FB", ink="#152438", muted="#465A73", accent="#184F9D",
                  surface="#FFFFFF", rule="#C9D6E5", button="#184F9D", on="#FFFFFF", warning="#8C3020"),
}
COMPOSITION_CONTRACT = json.loads(Path(__file__).with_name("composition-contract.json").read_text(encoding="utf-8"))
ROLES = {role: set(properties) for role, properties in COMPOSITION_CONTRACT["roles"].items()}
EDITOR_LAYOUT_ID = "CompositionLayout"


def _text(value, path, empty=False):
    if not isinstance(value, str) or (not empty and not value.strip()) or len(value) > 3000:
        fail("E_COMPOSITION", path, "Expected literal text of at most 3000 characters")
    return value


def _width(text, size, weight):
    # Safety margin for native Arial/PingFang fallback versus preview metrics.
    return _estimate_visual_px(text, size, weight) * 1.10 + 16


def _lines(text, w, size, weight):
    # Conservatively estimate without inserting artificial newlines in native text.
    n = 0
    for paragraph in text.split("\n"):
        n += 1
        line = ""
        for token in re.findall(r"[A-Za-z0-9_\-./]+|[^A-Za-z0-9_\-./]", paragraph):
            for piece in ([token] if _width(token, size, weight) <= w else token):
                if line and _width(line + piece, size, weight) > w:
                    n += 1
                    line = piece
                else:
                    line += piece
    return n


def _label(key, name, value, w, size, color, weight=400):
    h = _lines(value, w, size, weight) * math.ceil(size * 1.40) + 4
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


def _block(block, w, colors, bp, roles, feedback_variants):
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
        return _box(key + "_group", label + "区", w, [
            _label(key + "_label", label + "标签", label, w, 15, colors["ink"], 600),
            {"type": "input", "id": key, "name": label, "w": w, "h": 50, "fontSize": 16,
             "value": value, "color": colors["ink"], "fill": colors["surface"], "stroke": colors["rule"], "radius": 8}
        ], gap=8)
    primary = block.get("style", "primary")
    if primary not in COMPOSITION_CONTRACT["styles"]:
        fail("E_COMPOSITION", ptr(bp, "style"), "Use primary or secondary")
    font = 16
    if _width(label, font, 600) > w - 32:
        fail("E_COMPOSITION", ptr(bp, "label"), "Action caption is too wide; use a concise label")
    node = {"type": "button", "id": key, "name": label, "text": label, "w": w, "h": 50,
            "fontSize": font, "fontWeight": 600, "radius": 8, "fill": colors["button"] if primary == "primary" else colors["surface"],
            "stroke": colors["button"] if primary == "primary" else colors["rule"],
            "color": colors["on"] if primary == "primary" else colors["ink"]}
    cases = _route(block, bp, roles)
    if cases:
        node["on"] = {"click": {"cases": cases}}
    return node


def expand_composition_pages(spec):
    pages = spec.get("pages")
    if not isinstance(pages, list):
        return
    bound_owners = {
        ref for chart in spec.get("statecharts", {}).values()
        if isinstance(chart.get("bind"), dict) and isinstance(chart["bind"].get("events"), dict)
        for ref in chart["bind"]["events"].values() if isinstance(ref, str)
    }
    for i, page in enumerate(pages):
        if not isinstance(page, dict) or "composition" not in page:
            continue
        p = ptr(ptr("/pages", i), "composition")
        if any(k in page for k in ("root", "layout", "children", "master", "masters", "slot", "device", "shell")) or "device" in spec:
            fail("E_COMPOSITION", p, "Composition owns the visible page. Use an explicit canvas, not a second root, master or device frame.")
        plan = page.pop("composition")
        fields(plan, {"look", "brand", "title", "blocks"}, p)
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
        roles, entries = {}, []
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
            roles[key] = role
            if isinstance(block.get("cases"), list):
                for branch in block["cases"]:
                    fb = branch.get("feedback") if isinstance(branch, dict) else None
                    if isinstance(fb, dict) and isinstance(fb.get("id"), str) and isinstance(fb.get("text"), str):
                        feedback_variants.setdefault(fb["id"], []).append(fb["text"])
            entries.append((block, bp))
        for key, role in roles.items():
            if role in {"fact", "section", "input"} and ({key + "_label", key + "_group"} & roles.keys()):
                fail("E_COMPOSITION", ptr(p, "blocks"), "Block id collides with generated group or label for " + key)
        c = PALETTES[mood]
        wide = w >= 760
        margin = min(88, max(48, w // 12)) if wide else 24
        total = w - 2 * margin
        left = [(b, bp) for b, bp in entries if b["role"] not in {"input", "feedback", "action"}]
        right = [(b, bp) for b, bp in entries if b["role"] in {"input", "feedback", "action"}]
        split = wide and len(left) >= 2 and len(right) >= 2
        gap = 48
        side = min(400, int(total * 0.42)) if split else 0
        main = total - side - gap if split else min(total, 680)
        hero = [
            _label("CompositionBrand", "品牌栏", brand, main, 14, c["accent"], 700),
            {"type": "box", "children": [], "id": "CompositionAccent", "name": "标题强调线", "w": 48, "h": 4, "fill": c["accent"]},
            _label("CompositionTitle", "页面主标题", title, main, 46 if wide else 34, c["ink"], 700),
        ]
        make = lambda e, width: _block(e[0], width, c, e[1], roles, feedback_variants)
        if split:
            col = _box("CompositionStory", "页面内容", main, hero + [make(e, main) for e in left], gap=20)
            panel = _box("CompositionControls", "操作区", side, [make(e, side - 48) for e in right],
                         gap=12, padding=24, fill=c["surface"], stroke=c["rule"], radius=16)
            content = [{"type": "box", "id": "CompositionContent", "name": "正文与操作", "layout": "row",
                        "justify": "start", "w": total, "h": "hug", "gap": gap, "children": [col, panel]}]
        else:
            content = [_box("CompositionStory", "页面内容与操作", main, hero + [make(e, main) for e in entries], gap=16)]
        root = _box(EDITOR_LAYOUT_ID, "页面排版", w, content, padding=[56 if wide else 40, margin], fill=c["paper"])
        # Keep background full-height while allowing native page scroll for long content.
        background = {"type": "box", "children": [], "id": "CompositionBackground", "name": "页面背景", "x": 0, "y": 0,
                      "w": w, "h": h, "fill": c["paper"], "strokeWidth": 0}
        page["canvas"] = size
        page["root"] = {"type": "box", "id": "CompositionRoot", "name": "页面", "layout": "stack",
                        "w": w, "h": "hug", "children": [background, {**root, "x": 0, "y": 0}]}
