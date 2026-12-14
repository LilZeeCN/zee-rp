"""Lower a flagship page into the same editable RP/1 nodes as other pages."""

import json
import math
import re
from pathlib import Path

from design_craft import CRAFT

from .core import _estimate_visual_px, fail, fields, ident, ptr


DESIGN = json.loads((Path(__file__).resolve().parent.parent / "flagship-design.json").read_text(encoding="utf-8"))
ROLE_FIELDS = {
    "hero": {"image", "cta", "imagePlacement", "variant", "textSide"},
    "bento": {"tiles", "variant", "treatment"},
    "detail": {"image", "imageSide", "spacing"},
    "configurator": {"options", "titleLines"},
    "statement": {"align"}, "metrics": {"align", "metrics"},
    "showcase": {"options"}, "tabs": {"options"},
    "comparison": {"tiers"}, "tiers": {"tiers"},
}


def _choose(value, options, path):
    if not isinstance(value, str) or value not in options:
        fail("E_FLAGSHIP", path, "Choose " + ", ".join(options))
    return value


def _theme(plan, path):
    if "theme" in plan and "artDirection" in plan:
        fail("E_THEME", ptr(path, "artDirection"), "Use theme or artDirection, not both")
    key = "artDirection" if "artDirection" in plan else "theme"
    raw = plan.get(key, "warm-hardware")
    tp = ptr(path, key)
    overrides = {} if isinstance(raw, str) else raw
    fields(overrides, {"preset", *DESIGN["themes"]["warm-hardware"]}, tp)
    preset = raw if isinstance(raw, str) else overrides.get("preset", "warm-hardware")
    if not isinstance(preset, str) or preset not in DESIGN["themes"]:
        fail("E_THEME", tp, "Unknown flagship theme preset")
    tokens = {**DESIGN["themes"]["warm-hardware"], **DESIGN["themes"][preset]}
    for token, value in overrides.items():
        if token == "preset":
            continue
        pp = ptr(tp, token)
        if token in DESIGN["themeRanges"]:
            low, high = DESIGN["themeRanges"][token]
            valid = type(value) in (int, float) and math.isfinite(value) and low <= value <= high
        elif token in DESIGN["themeChoices"]:
            valid = value in DESIGN["themeChoices"][token]
        else:
            pattern = r"#[0-9a-f]{6}([0-9a-f]{2})?" if token in {"overlayStart", "overlayEnd"} else r"#[0-9a-f]{6}"
            valid = isinstance(value, str) and re.fullmatch(pattern, value, re.I)
        if not valid:
            fail("E_THEME", pp, "Invalid flagship theme token")
        tokens[token] = value
    return tokens


def _items(value, minimum, maximum, path):
    if not isinstance(value, list) or not minimum <= len(value) <= maximum:
        fail("E_FLAGSHIP", path, f"Provide {minimum}–{maximum} items")
    return value


def _text_height(value, size, width, leading, measured=False):
    # Reserve room for explicit line breaks and approximate wrapped display text.
    if measured:
        width = max(1, width - CRAFT["nativeTextSafety"])
        lines = sum(max(1, math.ceil(_estimate_visual_px(line, size, 700) * CRAFT["nativeDisplayFontDifference"] / width))
                    for line in value.split("\n"))
    else:
        lines = sum(max(1, math.ceil(len(line) * size * .55 / width)) for line in value.split("\n"))
    return math.ceil(lines * leading + 6)



def compile_flagship(page, plan, path):
    fields(plan, {"layout", "brand", "title", "blocks", "navigation", "displayFont", "theme", "artDirection", "designCraft"}, path)
    designed = plan.get("designCraft", False)
    def height_for(value, size, width, leading):
        return _text_height(value, size, width, leading, designed)

    canvas = page.get("canvas", {"w": 1440, "h": 900})
    fields(canvas, {"w", "h"}, ptr(path, "canvas"))
    w, h = canvas.get("w"), canvas.get("h")
    if type(w) is not int or type(h) is not int or not (960 <= w <= 2048 and 640 <= h <= 1200):
        fail("E_FLAGSHIP", path, "Flagship canvas needs width 960–2048 and height 640–1200")
    brand = _copy(plan.get("brand"), ptr(path, "brand"))
    title = _copy(plan.get("title"), ptr(path, "title"))
    font = _copy(plan.get("displayFont", "Arial"), ptr(path, "displayFont"))
    blocks = plan.get("blocks")
    if not isinstance(blocks, list) or not 1 <= len(blocks) <= 12:
        fail("E_FLAGSHIP", ptr(path, "blocks"), "Provide between one and twelve chapters")
    rail = min(w, 1000)
    inset = 28
    inner = rail - 2 * inset
    theme = _theme(plan, path)
    legacy = "theme" not in plan and "artDirection" not in plan
    nav_h = 64
    y = 0
    sections, reveal, names = [], [], set()

    def label(key, value, x, y, width, height, size, color, weight=400, tracking=0, leading=None, align=None):
        return {"id": key, "type": "label", "text": value, "x": x, "y": y, "w": width, "h": height,
                "fontSize": size, "fontFamily": font, "fontWeight": weight,
                "color": color, "letterSpacing": tracking, "wrap": True,
                **({"align": align} if align is not None else {}),
                **({"lineHeight": leading} if leading is not None else {})}

    def button(key, caption, x, y, width, action, *, height=42, nav=False, toggle=False):
        if nav:
            style, color = theme["navStyle"], theme["navText"]
            fill = "#00000000" if style != "pill" else theme["navButton"]
            stroke = theme["navBorder"] if style == "outline" else None
            radius = height / 2 if style == "pill" else theme["buttonRadius"] if stroke else 0
        else:
            style = theme["buttonStyle"]
            fill = theme["accent"] if style == "solid" and not toggle else "#00000000" if style == "outline" else (
                theme["darkSurface"] if toggle and legacy else surface if toggle else theme["lightButton"])
            color = theme["accentText"] if style == "solid" and not toggle else theme["darkText"] if toggle and legacy else text
            if style == "surface" and not toggle:
                color = theme["lightText"]
            stroke = theme["accent"] if style == "outline" else border if toggle and not legacy else None
            radius = height / 2 if legacy else theme["buttonRadius"]
        return {"id": key, "name": caption, "type": "button", "text": caption, "fontFamily": font,
                "x": x, "y": y, "w": width, "h": height, "radius": radius, "fontSize": 14,
                "fill": fill, "color": color, "strokeWidth": 1 if stroke else 0,
                **({"stroke": stroke} if stroke else {}), "on": {"click": [action]}}

    def stage_button(key, state, caption, x, y, width, first):
        control = button(f"{key}_{state}", caption, x, y, width, {
            "type": "set-panel-state", "target": f"{key}_views", "state": state,
            "enterAnimation": "fade", "enterDuration": 250,
            "exitAnimation": "fade", "exitDuration": 180,
        }, toggle=True)
        control.update({"selectionGroup": f"{key}_options", "selected": first,
                        "styles": {"selected": {"fill": theme["accent"], "color": theme["accentText"]}}})
        control["on"]["click"].append({"type": "set-selected", "target": control["id"], "selected": True})
        return control

    def box(key, width, height, children, **extra):
        return {"id": key, "type": "box", "w": width, "h": height, "layout": "stack",
                "children": children, **extra}

    def panel(key, name, y, height, children, backdrop, *, fixed=None):
        return {"id": key, "name": name, "type": "dynamic-panel", "x": 0, "y": y, "w": rail, "h": height,
                "fullWidth": True, **({"fixed": fixed} if fixed is not None else {}),
                "states": [{"id": "main", "backdrop": backdrop, "root": box("content", rail, height, children)}]}

    for i, block in enumerate(blocks):
        bp = ptr(ptr(path, "blocks"), i)
        role = _choose(block.get("role") if isinstance(block, dict) else None, ROLE_FIELDS, ptr(bp, "role"))
        fields(block, {"id", "role", "title", "eyebrow", "body", "tone", "reveal", *ROLE_FIELDS[role]}, bp)
        key = ident(block.get("id"), ptr(bp, "id"))
        if key in names or key == "masthead":
            fail("E_FLAGSHIP", ptr(bp, "id"), "Chapter IDs must be unique and cannot be masthead")
        names.add(key)
        headline = _copy(block.get("title", title if i == 0 else None), ptr(bp, "title"))
        eyebrow = _copy(block.get("eyebrow", ""), ptr(bp, "eyebrow"), empty=True)
        body = _copy(block.get("body", ""), ptr(bp, "body"), empty=True)
        tone = _choose(block.get("tone", "dark" if role == "hero" else "light"),
                       ("light", "dark"), ptr(bp, "tone"))
        text, secondary, surface, border = (theme[tone + key] for key in ("Text", "Muted", "Surface", "Border"))
        size, tracking, body_size = theme["headingSize"], theme["tracking"], theme["bodySize"]
        heading = label(f"{key}_title", headline, inset, 78, inner, 82, size, text, 700, tracking)
        children = [heading]
        if eyebrow:
            children.append(label(f"{key}_eyebrow", eyebrow, inset, 46, inner, 24, 13, secondary, 700, 1.2))
        if body:
            children.append(label(f"{key}_body", body, inset, 162, inner, 56, body_size, secondary))
        backdrop = {"fill": theme[tone + "Background"]}

        if "imagePlacement" in block and (role != "hero" or block["imagePlacement"] != "product"):
            fail("E_FLAGSHIP", ptr(bp, "imagePlacement"), "Only Hero supports product image placement")
        if "titleLines" in block and (role != "configurator" or type(block["titleLines"]) is not int or
                                      not 1 <= block["titleLines"] <= 3):
            fail("E_FLAGSHIP", ptr(bp, "titleLines"), "Configurator title occupies one to three lines")
        if role == "hero":
            if i != 0:
                fail("E_FLAGSHIP", bp, "Hero must be the first chapter")
            variant = _choose(block.get("variant", "split-left"), DESIGN["hero"], ptr(bp, "variant"))
            if "textSide" in block and variant != "editorial":
                fail("E_FLAGSHIP", ptr(bp, "textSide"), "Only editorial Hero accepts textSide")
            frame_w, frame_h = DESIGN["hero"][variant]["frame"]
            source = _copy(block.get("image"), ptr(bp, "image"))
            children = []
            if variant == "centered":
                hero = theme["heroSize"]
                heading_h = height_for(headline, hero, inner, hero + 4)
                title_y = 126
                body_y = title_y + heading_h + 14
                body_h = height_for(body, body_size, inner - 120, body_size + 7)
                cta_y = body_y + (body_h + 18 if body else 4)
                stage_y = cta_y + (66 if "cta" in block else 20)
                stage_h = round(inner * frame_h / frame_w)
                height = max(h, stage_y + stage_h + 32)
                if eyebrow:
                    children.append(label(f"{key}_eyebrow", eyebrow, inset, 94, inner, 24, 13, secondary, 700, 1.8, align="center"))
                children.append(label(f"{key}_title", headline, inset, title_y, inner, heading_h, hero, text, 700, theme["heroTracking"], hero + 4, "center"))
                if body:
                    children.append(label(f"{key}_body", body, inset + 60, body_y, inner - 120, body_h, body_size, secondary, leading=body_size + 7, align="center"))
                children.append({"id": f"{key}_stage", "name": "Hero stage", "type": "image", "src": source,
                                 "x": inset, "y": stage_y, "w": inner, "h": stage_h, "radius": theme["imageRadius"]})
                cta_x = (rail - 164) // 2
            elif variant == "editorial":
                height = frame_h
                backdrop["src"] = source
                hero, title_w = theme["heroSize"], min(inner, 812)
                text_side = _choose(block.get("textSide", "center"),
                                    ("left", "right", "top", "bottom", "center", "none"), ptr(bp, "textSide"))
                align = text_side if text_side in {"left", "right"} else "center"
                title_x = inset if align == "left" else rail - inset - title_w if align == "right" else (rail - title_w) // 2
                heading_h = height_for(headline, hero, title_w, hero + 1)
                body_w = min(title_w, 570)
                body_x = title_x if align == "left" else title_x + title_w - body_w if align == "right" else (rail - body_w) // 2
                body_h = height_for(body, body_size, body_w, body_size + 7)
                title_y = 150 if text_side == "top" else max(150, height - heading_h - body_h - 156) if text_side == "bottom" else 235
                if eyebrow:
                    children.append(label(f"{key}_eyebrow", eyebrow, title_x, title_y - 38, title_w, 24, 14, secondary, 700, 2.4, align=align))
                children.append(label(f"{key}_title", headline, title_x, title_y, title_w, heading_h, hero, text, 700, theme["heroTracking"], hero + 1, align))
                body_y = title_y + heading_h + 12
                if body:
                    children.append(label(f"{key}_body", body, body_x, body_y, body_w, body_h, body_size, secondary, leading=body_size + 7, align=align))
                cta_y = body_y + (body_h + 15 if body else 0)
                cta_x = title_x if align == "left" else title_x + title_w - 164 if align == "right" else (rail - 164) // 2
            else:
                height = min(h, 900)
                product = block.get("imagePlacement") == "product" or "variant" in block
                flipped = variant == "split-right"
                if product and rail < 1000:
                    fail("E_FLAGSHIP", bp, "Split Hero needs a 1000px content rail")
                text_x = 604 if flipped else inset
                hero = theme["heroSize"] if product or not legacy else 120
                if product:
                    children.append({"id": f"{key}_product", "name": "Hero product", "type": "image",
                                     "src": source, "x": 8 if flipped else 432, "y": 150, "w": frame_w, "h": frame_h})
                else:
                    backdrop["src"] = source
                children.extend([
                    label(f"{key}_title", headline, text_x, 221 if product else 216, 368 if flipped else 392 if product else min(520, inner),
                          193 if product else 264, hero, text, 700,
                          theme["heroTracking"] if product or not legacy else -5.4, hero + 2),
                    label(f"{key}_body", body, text_x + 4, 430 if product else 482, min(320, inner), 86, body_size, secondary, leading=body_size + 7),
                ])
                if eyebrow:
                    children.append(label(f"{key}_eyebrow", eyebrow, text_x + 4, 186, 368 if flipped else 390, 24, 14, secondary, 700, 2))
                cta_x, cta_y = text_x + 4, 530 if product else 594
            if "cta" in block:
                caption, action = _route(block["cta"], ptr(bp, "cta"))
                children.append(button(f"{key}_cta", caption, cta_x, cta_y, 164, action))
        elif role == "bento":
            variant = _choose(block.get("variant", "left-large"), DESIGN["bento"], ptr(bp, "variant"))
            treatment = _choose(block.get("treatment", "overlay"), ("overlay", "surface"), ptr(bp, "treatment"))
            rects = DESIGN["bento"][variant]
            tiles = _items(block.get("tiles"), len(rects), len(rects), ptr(bp, "tiles"))
            height = 282 + max(top + tile_h for _, top, _, tile_h in rects)
            heading.update({"y": 94})
            for item in children:
                if item["id"] == f"{key}_eyebrow":
                    item["y"] = 68
                elif item["id"] == f"{key}_body":
                    item["y"] = 168
            for j, (tile, (offset, top, width, tile_h)) in enumerate(zip(tiles, rects)):
                x, top, width = inset + round(offset * inner / 944), top + 224, round(width * inner / 944)
                tp = ptr(ptr(bp, "tiles"), j)
                fields(tile, {"id", "title", "body", "image", "focus", "icon"}, tp)
                tid = ident(tile.get("id"), ptr(tp, "id"))
                cap = _copy(tile.get("title"), ptr(tp, "title"))
                description = _copy(tile.get("body", ""), ptr(tp, "body"), empty=True)
                has_image = "image" in tile or treatment == "overlay"
                caption_h = DESIGN["tileCaption"]
                image_h = tile_h if treatment == "overlay" else tile_h - caption_h
                tile_children = []
                if has_image:
                    source = _copy(tile.get("image"), ptr(tp, "image"))
                    tile_children.append({"id": f"{tid}_photo", "type": "image", "w": width, "h": image_h,
                                          "radius": theme["cardRadius"], "src": source, "fit": "cover",
                                          **({"focus": tile["focus"]} if "focus" in tile else {})})
                if treatment == "overlay":
                    tile_children.append(box(f"{tid}_shade", width, 111, [], y=tile_h - 111, radius=theme["cardRadius"],
                                             corners=["bottomLeft", "bottomRight"], gradient={"type": "linear", "angle": 180,
                                             "stops": [theme["overlayStart"], theme["overlayEnd"]]}))
                    cap_y, body_y = tile_h - 76, tile_h - 38
                    cap_color, body_color = theme["overlayText"], theme["overlayMuted"]
                else:
                    cap_y = image_h + 12 if has_image else max(72, tile_h // 2 - 28)
                    body_y = cap_y + 37
                    cap_color, body_color = text, secondary
                tile_children.append(label(f"{tid}_title", cap, 22, cap_y, width - 44, 38, 26, cap_color, 700, -.5))
                if description:
                    tile_children.append(label(f"{tid}_body", description, 22, body_y, width - 44, 40 if treatment == "surface" else 32, 14, body_color))
                icon_color = theme["overlayText"] if treatment == "overlay" else theme["accent"]
                if tile.get("icon") == "wave":
                    bars = [box(f"bar_{k}", 3, bar, [], x=10 + k * 6, y=(42 - bar) // 2, fill=icon_color, radius=2)
                            for k, bar in enumerate((11, 20, 27, 16))]
                    tile_children.append(box(f"{tid}_icon", 42, 42, bars, x=22, y=22, radius=min(21, theme["cardRadius"]),
                                             fill="#20130D88" if treatment == "overlay" else surface,
                                             stroke="#FFFFFFBF" if treatment == "overlay" else border))
                elif "icon" in tile:
                    tile_children.append({"id": f"{tid}_icon", "type": "icon", "icon": tile["icon"],
                                          "color": icon_color, "x": 22, "y": 22, "w": 26, "h": 26})
                styling = {"fill": surface, "radius": theme["cardRadius"], "stroke": border, "strokeWidth": 1} if treatment == "surface" else {}
                children.append(box(tid, width, tile_h, tile_children, x=x, y=top, **styling))
        elif role == "detail":
            spacing = _choose(block.get("spacing", "standard"), DESIGN["detail"], ptr(bp, "spacing"))
            image_side = _choose(block.get("imageSide", "right"), ("left", "right"), ptr(bp, "imageSide"))
            source = _copy(block.get("image"), ptr(bp, "image"))
            side = inner // 2
            photo_h = DESIGN["detail"][spacing][1]
            margin = {"compact": 36, "standard": 54, "airy": 84}[spacing]
            height = 2 * margin + photo_h
            photo_x, text_x = (inset, inset + side + 38) if image_side == "left" else (inset + side, inset)
            title_y = 223 if spacing == "standard" and legacy else margin + round(photo_h * .28)
            title_w = side - (56 if image_side == "left" else 42)
            title_h = 159 if legacy else height_for(headline, size, title_w, size + 3)
            children = [
                {"id": f"{key}_photo", "type": "image", "src": source, "fit": "cover",
                 "x": photo_x, "y": margin, "w": side, "h": photo_h, "radius": theme["imageRadius"]},
                label(f"{key}_title", headline, text_x, title_y, title_w, title_h, size, text, 700, tracking),
            ]
            if eyebrow:
                children.append(label(f"{key}_eyebrow", eyebrow, text_x, title_y - 39, title_w, 24, 13, secondary, 700, 1.2))
            if body:
                children.append(label(f"{key}_body", body, text_x, title_y + title_h + 4, title_w, 110, body_size, secondary))
        elif role in {"statement", "metrics"}:
            align = _choose(block.get("align", "center"), ("left", "center", "right"), ptr(bp, "align"))
            display = (min(theme["heroSize"], 64) if designed else theme["heroSize"]) if role == "statement" else size
            title_y = 123 if role == "statement" else 116
            title_h = height_for(headline, display, inner, display + 3)
            body_w = min(inner, 660)
            body_x = inset if align == "left" else rail - inset - body_w if align == "right" else (rail - body_w) // 2
            body_y = title_y + title_h + 18
            body_h = height_for(body, body_size, body_w, body_size + 7)
            children = [label(f"{key}_title", headline, inset, title_y, inner, title_h, display, text, 700,
                              theme["heroTracking"] if role == "statement" else tracking, display + 3, align)]
            if eyebrow:
                children.append(label(f"{key}_eyebrow", eyebrow, inset, title_y - 38, inner, 24, 13, secondary, 700, 1.8, align=align))
            if body:
                children.append(label(f"{key}_body", body, body_x, body_y, body_w, body_h, body_size, secondary, leading=body_size + 7, align=align))
            height = max(400, body_y + body_h + 105)
            if role == "metrics":
                metrics = _items(block.get("metrics"), 2, 4, ptr(bp, "metrics"))
                width = inner // len(metrics)
                top = body_y + (body_h if body else 0) + 38
                for j, metric in enumerate(metrics):
                    mp = ptr(ptr(bp, "metrics"), j)
                    fields(metric, {"value", "label"}, mp)
                    x = inset + j * width
                    children.extend([
                        box(f"{key}_rule_{j}", width - 12, 1, [], x=x + 6, y=top, fill=border),
                        label(f"{key}_metric_{j}", _copy(metric.get("value"), ptr(mp, "value")), x, top + 28, width, 66, 53, theme["accent"], 700, -1.7, align="center"),
                        label(f"{key}_metric_{j}_label", _copy(metric.get("label"), ptr(mp, "label")), x, top + 101, width, 40, 15, secondary, align="center"),
                    ])
                height = top + 196
        elif role in {"showcase", "tabs"}:
            options = _items(block.get("options"), 2, 6, ptr(bp, "options"))
            frame_w, frame_h = DESIGN["showcase"]
            stage_h = round(inner * frame_h / frame_w)
            stage_y, states = (292 if body else 252), []
            gap = 8
            control_w = min(162, (inner - (len(options) - 1) * gap) // len(options))
            for j, option in enumerate(options):
                op = ptr(ptr(bp, "options"), j)
                fields(option, {"id", "label", "body", "image"}, op)
                state = ident(option.get("id"), ptr(op, "id"))
                caption = _copy(option.get("label"), ptr(op, "label"))
                photo = _copy(option.get("image"), ptr(op, "image"))
                content = [{"id": "photo", "type": "image", "src": photo, "w": inner, "h": stage_h,
                            "radius": theme["imageRadius"]}]
                info = _copy(option.get("body", ""), ptr(op, "body"), empty=True)
                if info:
                    content.append(label("caption", info, 20, stage_h + 12, inner - 40, 35, 15, secondary))
                states.append({"id": state, "root": box("view", inner, stage_h + 54, content)})
                children.append(stage_button(key, state, caption, inset + j * (control_w + gap), stage_y - 58, control_w, j == 0))
            children.append({"id": f"{key}_views", "name": f"{headline} · Views", "type": "dynamic-panel",
                             "x": inset, "y": stage_y, "w": inner, "h": stage_h + 54, "states": states})
            height = stage_y + stage_h + 108
        elif role in {"comparison", "tiers"}:
            tiers = _items(block.get("tiers"), 2, 4, ptr(bp, "tiers"))
            gap, top = 14, 234
            cell = (inner - gap * (len(tiers) - 1)) // len(tiers)
            cards = []
            for j, tier in enumerate(tiers):
                tp = ptr(ptr(bp, "tiers"), j)
                fields(tier, {"id", "title", "body", "items", "price", "featured"}, tp)
                tid = ident(tier.get("id"), ptr(tp, "id"))
                caption = _copy(tier.get("title"), ptr(tp, "title"))
                description = _copy(tier.get("body", ""), ptr(tp, "body"), empty=True)
                price = _copy(tier.get("price", ""), ptr(tp, "price"), empty=True)
                featured = tier.get("featured", False)
                if type(featured) is not bool:
                    fail("E_FLAGSHIP", ptr(tp, "featured"), "Expected a boolean")
                items = _items(tier.get("items"), 1, 5, ptr(tp, "items"))
                width = cell - 40
                card = [label(f"{tid}_title", caption, 20, 22, width, 42, 26, text, 700)]
                if price:
                    card.append(label(f"{tid}_price", price, 20, 70, width, 45, 34, text, 700, -1))
                next_y = 122 if any(t.get("price") for t in tiers) else 70
                if description:
                    card.append(label(f"{tid}_body", description, 20, next_y, width, 52, 15, secondary))
                next_y += 62
                card.append(box(f"{tid}_rule", width, 1, [], x=20, y=next_y, fill=border))
                next_y += 19
                for k, item in enumerate(items):
                    content = _copy(item, ptr(ptr(tp, "items"), k))
                    item_h = height_for(content, 15, width - 17, 20)
                    card.append(label(f"{tid}_item_{k}", "• " + content, 20, next_y, width, item_h, 15, text))
                    next_y += item_h + 7
                cards.append((tid, card, featured, next_y + 20))
            card_h = max(row[3] for row in cards)
            for j, (tid, card, featured, _) in enumerate(cards):
                children.append(box(tid, cell, card_h, card, x=inset + j * (cell + gap), y=top,
                                    fill=surface, radius=theme["cardRadius"], stroke=theme["accent"] if featured else border,
                                    strokeWidth=2 if featured else 1))
            height = top + card_h + 62
        elif role == "configurator":
            height = 655
            title_lines = block.get("titleLines", min(3, max(2, len(headline.splitlines()))))
            title_height = 54 * title_lines
            heading.update({"w": 282, "h": title_height, "y": 108, "fontSize": 48, "lineHeight": 54, "wrap": title_lines > 1})
            for item in children:
                if item["id"] == f"{key}_eyebrow":
                    item.update({"y": 78, "w": 282})
            if body:
                body_label = next(item for item in children if item["id"] == f"{key}_body")
                body_label.update({"w": 248, "h": 82, "y": 129 + title_height})
            options = block.get("options")
            if not isinstance(options, list) or not 2 <= len(options) <= 4:
                fail("E_FLAGSHIP", ptr(bp, "options"), "Provide two to four product views")
            states = []
            panel_width = inner - 302
            panel_height = round(panel_width * 2 / 3)
            for j, option in enumerate(options):
                op = ptr(ptr(bp, "options"), j)
                fields(option, {"id", "label", "image"}, op)
                state = ident(option.get("id"), ptr(op, "id"))
                caption = _copy(option.get("label"), ptr(op, "label"))
                photo = _copy(option.get("image"), ptr(op, "image"))
                states.append({"id": state, "root": box("view", panel_width, panel_height, [
                    {"id": "photo", "type": "image", "src": photo, "fit": "cover",
                     "w": panel_width, "h": panel_height, "radius": theme["imageRadius"]},
                ])})
                children.append(stage_button(key, state, caption, inset + (j % 2) * 130,
                                             230 + title_height + (j // 2) * 52, 120, j == 0))
            gallery = ({"radius": 35, "gradient": {"type": "radial", "stops": ["#FFFBF3", "#E8DBCF"]},
                        "shadow": [{"x": 1, "y": 12, "blur": 32, "color": "#46302433"},
                                   {"x": -2, "y": 4, "blur": 17, "color": "#7F552520"},
                                   {"inset": True, "x": 0, "y": 1, "blur": 4, "color": "#FFFFFFB0"}]}
                       if legacy else {"radius": theme["cardRadius"], "fill": surface, "stroke": border, "strokeWidth": 1})
            children.insert(0, box(f"{key}_gallery", panel_width + 16, panel_height + 16, [],
                                   x=inset + 294, y=91, **gallery))
            children.insert(1, {"id": f"{key}_views", "name": f"{headline} · Product views", "type": "dynamic-panel",
                                "x": inset + 302, "y": 99, "w": panel_width, "h": panel_height, "states": states})

        sections.append(panel(key, headline, y, height, children, backdrop))
        if "reveal" in block:
            if i == 0:
                fail("E_FLAGSHIP", ptr(bp, "reveal"), "Keep the first chapter visible at load")
            _choose(block["reveal"], ("fade", "rise"), ptr(bp, "reveal"))
            reveal.append({"target": key, "effect": block["reveal"], "offset": 100})
        y += height

    navigation = plan.get("navigation", [])
    if not isinstance(navigation, list) or len(navigation) > 4:
        fail("E_FLAGSHIP", ptr(path, "navigation"), "Provide up to four navigation links")
    links = [label("brand", brand, inset, 21, 260, 24, 17, theme["navText"], 700, 2.4)]
    for i, route in enumerate(navigation):
        caption, action = _route(route, ptr(ptr(path, "navigation"), i))
        links.append(button(f"nav_link_{i}", caption, rail - inset - (len(navigation) - i) * 122, 12,
                            112, action, nav=True, height=40))
    sections.append(panel("masthead", "Fixed navigation", 0, nav_h, links, {"fill": theme["navBackground"]},
                          fixed={"horizontal": "center", "vertical": "top"}))
    page.update({"canvas": {"w": rail, "h": h}, "alignment": "center", "root": box("flagship", rail, y, sections)})
    if reveal:
        page["reveal"] = [*page.get("reveal", []), *reveal]


def _copy(value, path, *, empty=False):
    if not isinstance(value, str) or (not empty and not value.strip()):
        fail("E_FLAGSHIP", path, "Expected text")
    return value


def _route(route, path):
    fields(route, {"label", "target"}, path)
    return _copy(route.get("label"), ptr(path, "label")), {
        "type": "scroll-to", "target": ident(route.get("target"), ptr(path, "target")),
        "direction": "vertical", "duration": 520, "easing": "easeOutCubic",
    }
