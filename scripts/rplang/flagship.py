"""Lower a flagship page into the same editable RP/1 nodes as other pages."""

from .core import fail, fields, ident, ptr


def compile_flagship(page, plan, path):
    fields(plan, {"layout", "brand", "title", "blocks", "navigation", "displayFont"}, path)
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
    cream, ink, muted, pale = "#F4F0EA", "#211916", "#6A5A50", "#F7EEE4"
    nav_h = 64
    y = 0
    sections, reveal, names = [], [], set()

    def label(key, value, x, y, width, height, size, color, weight=400, tracking=0, leading=None):
        return {"id": key, "type": "label", "text": value, "x": x, "y": y, "w": width, "h": height,
                "fontSize": size, "fontFamily": font, "fontWeight": weight,
                "color": color, "letterSpacing": tracking, "wrap": True,
                **({"lineHeight": leading} if leading is not None else {})}

    def button(key, text, x, y, width, action, dark=False, height=42):
        return {"id": key, "name": text, "type": "button", "text": text, "fontFamily": font,
                "x": x, "y": y, "w": width, "h": height, "radius": height / 2, "fontSize": 14,
                "fill": "#30241F" if dark else "#F4E2D2", "color": pale if dark else ink,
                "strokeWidth": 0, "on": {"click": [action]}}

    def box(key, width, height, children, **extra):
        return {"id": key, "type": "box", "w": width, "h": height, "layout": "stack",
                "children": children, **extra}

    def panel(key, name, y, height, children, backdrop, *, fixed=None, full=True):
        return {"id": key, "name": name, "type": "dynamic-panel", "x": 0, "y": y, "w": rail, "h": height,
                "fullWidth": full, **({"fixed": fixed} if fixed is not None else {}),
                "states": [{"id": "main", "backdrop": backdrop, "root": box("content", rail, height, children)}]}

    for i, block in enumerate(blocks):
        bp = ptr(ptr(path, "blocks"), i)
        fields(block, {"id", "role", "title", "eyebrow", "body", "image", "cta", "tone",
                       "tiles", "options", "reveal", "imagePlacement", "titleLines"}, bp)
        key = ident(block.get("id"), ptr(bp, "id"))
        if key in names:
            fail("E_FLAGSHIP", ptr(bp, "id"), "Chapter IDs must be unique")
        names.add(key)
        role = block.get("role")
        headline = _copy(block.get("title", title if i == 0 else None), ptr(bp, "title"))
        eyebrow = _copy(block.get("eyebrow", ""), ptr(bp, "eyebrow"), empty=True)
        body = _copy(block.get("body", ""), ptr(bp, "body"), empty=True)
        tone = block.get("tone", "dark" if role == "hero" else "light")
        if tone not in ("light", "dark"):
            fail("E_FLAGSHIP", ptr(bp, "tone"), "Choose light or dark")
        dark = tone == "dark"
        text, secondary = (pale, "#DBC5B4") if dark else (ink, muted)
        background = "#17110F" if dark else cream
        heading = label(f"{key}_title", headline, inset, 78, inner, 78, 56, text, 700, -2.1)
        children = [heading]
        if eyebrow:
            children.append(label(f"{key}_eyebrow", eyebrow, inset, 46, inner, 28, 13, secondary, 700, 1.2))
        if body:
            children.append(label(f"{key}_body", body, inset, 152, inner, 64, 18, secondary))
        backdrop = {"fill": background}

        if "imagePlacement" in block and (role != "hero" or block["imagePlacement"] != "product"):
            fail("E_FLAGSHIP", ptr(bp, "imagePlacement"), "Only Hero supports product image placement")
        if "titleLines" in block and (role != "configurator" or type(block["titleLines"]) is not int or
                                      not 1 <= block["titleLines"] <= 3):
            fail("E_FLAGSHIP", ptr(bp, "titleLines"), "Configurator title occupies one to three lines")
        if role == "hero":
            if i != 0:
                fail("E_FLAGSHIP", bp, "Hero must be the first chapter")
            height = min(h, 900)
            product = block.get("imagePlacement") == "product"
            source = _copy(block.get("image"), ptr(bp, "image"))
            if product and rail < 1000:
                fail("E_FLAGSHIP", bp, "Product Hero needs a 1000px content rail")
            if not product:
                backdrop["src"] = source
            children = [
                label(f"{key}_title", headline, inset, 216, min(520, inner), 264, 120, text, 700, -5.4, 122),
                label(f"{key}_body", body, inset + 4, 482, min(320, inner), 86, 18, secondary, leading=25),
            ]
            if product:
                children[0].update({"y": 221, "w": 392, "h": 193, "fontSize": 92,
                                    "lineHeight": 94, "letterSpacing": -4.8})
                children[1].update({"y": 430, "h": 82})
                children.insert(0, {"id": f"{key}_product", "name": "Hero product", "type": "image",
                                    "src": source, "x": 432, "y": 150, "w": 560, "h": 520})
            if eyebrow:
                children.append(label(f"{key}_eyebrow", eyebrow, inset + 4, 186, 390, 24, 14, secondary, 700, 2))
            if "cta" in block:
                caption, action = _route(block["cta"], ptr(bp, "cta"))
                children.append(button(f"{key}_cta", caption, inset + 4, 530 if product else 594, 164, action))
        elif role == "bento":
            tiles = block.get("tiles")
            if not isinstance(tiles, list) or len(tiles) != 3:
                fail("E_FLAGSHIP", ptr(bp, "tiles"), "Bento requires one wide tile and two stacked tiles")
            height = 766
            heading.update({"y": 94})
            for item in children:
                if item["id"] == f"{key}_eyebrow":
                    item.update({"y": 68})
                elif item["id"] == f"{key}_body":
                    item.update({"y": 165})
            gap = 16
            left = round(inner * 0.61)
            right = inner - left - gap
            rects = [(inset, 224, left, 484), (inset + left + gap, 224, right, 234),
                     (inset + left + gap, 474, right, 234)]
            for j, (tile, (x, top, width, tile_h)) in enumerate(zip(tiles, rects)):
                tp = ptr(ptr(bp, "tiles"), j)
                fields(tile, {"id", "title", "body", "image", "focus", "icon"}, tp)
                tid = ident(tile.get("id"), ptr(tp, "id"))
                cap = _copy(tile.get("title"), ptr(tp, "title"))
                description = _copy(tile.get("body", ""), ptr(tp, "body"), empty=True)
                source = _copy(tile.get("image"), ptr(tp, "image"))
                tile_children = [
                    {"id": f"{tid}_photo", "type": "image", "w": width, "h": tile_h, "radius": 24,
                     "src": source, "fit": "cover", **({"focus": tile["focus"]} if "focus" in tile else {})},
                    box(f"{tid}_shade", width, 111, [], y=tile_h - 111, radius=24,
                        corners=["bottomLeft", "bottomRight"], gradient={"type": "linear", "angle": 180,
                        "stops": ["#21150A00", "#130B06EA"]}),
                    label(f"{tid}_title", cap, 22, tile_h - 76, width - 44, 38, 26, "#FFFFFF", 700, -0.5),
                    label(f"{tid}_body", description, 22, tile_h - 38, width - 44, 32, 14, "#F8EDE4"),
                ]
                if tile.get("icon") == "wave":
                    bars = [box(f"bar_{k}", 3, size, [], x=10 + k * 6, y=(42 - size) // 2, fill="#FFFFFF", radius=2)
                            for k, size in enumerate((11, 20, 27, 16))]
                    tile_children.append(box(f"{tid}_icon", 42, 42, bars, x=22, y=22, radius=21,
                                             fill="#20130D88", stroke="#FFFFFFBF"))
                elif "icon" in tile:
                    tile_children.append({"id": f"{tid}_icon", "type": "icon", "icon": tile["icon"],
                                          "color": "#FFFFFF", "x": 22, "y": 22, "w": 26, "h": 26})
                children.append(box(tid, width, tile_h, tile_children, x=x, y=top))
        elif role == "detail":
            height = 610
            source = _copy(block.get("image"), ptr(bp, "image"))
            side = inner // 2
            children = [
                {"id": f"{key}_photo", "type": "image", "src": source, "fit": "cover",
                 "x": inset + side, "y": 54, "w": inner - side, "h": 502, "radius": 28},
                label(f"{key}_eyebrow", eyebrow, inset, 184, side - 32, 24, 13, secondary, 700, 1.2),
                label(f"{key}_title", headline, inset, 223, side - 42, 159, 56, text, 700, -2),
                label(f"{key}_body", body, inset, 386, side - 56, 110, 18, secondary),
            ]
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
                     "w": panel_width, "h": panel_height, "radius": 28},
                ])})
                option_button = button(f"{key}_{state}", caption, inset + (j % 2) * 130, 230 + title_height + (j // 2) * 52, 120, {
                    "type": "set-panel-state", "target": f"{key}_views", "state": state,
                    "enterAnimation": "fade", "enterDuration": 250,
                    "exitAnimation": "fade", "exitDuration": 180,
                }, dark=True)
                option_button.update({"selectionGroup": f"{key}_options", "selected": j == 0,
                                      "styles": {"selected": {"fill": "#9B542F", "color": "#FFFFFF"}}})
                option_button["on"]["click"].append({"type": "set-selected", "target": option_button["id"], "selected": True})
                children.append(option_button)
            children.insert(0, box(f"{key}_gallery", panel_width + 16, panel_height + 16, [],
                                   x=inset + 294, y=91, radius=35,
                                   gradient={"type": "radial", "stops": ["#FFFBF3", "#E8DBCF"]},
                                   shadow=[{"x": 1, "y": 12, "blur": 32, "color": "#46302433"},
                                           {"x": -2, "y": 4, "blur": 17, "color": "#7F552520"},
                                           {"inset": True, "x": 0, "y": 1, "blur": 4, "color": "#FFFFFFB0"}]))
            children.insert(1, {"id": f"{key}_views", "name": f"{headline} · Product views", "type": "dynamic-panel",
                                "x": inset + 302, "y": 99, "w": panel_width, "h": panel_height, "states": states})
        else:
            fail("E_FLAGSHIP", ptr(bp, "role"), "Choose hero, bento, detail, or configurator")

        sections.append(panel(key, headline, y, height, children, backdrop))
        if "reveal" in block:
            if role == "hero":
                fail("E_FLAGSHIP", ptr(bp, "reveal"), "Keep the first chapter visible at load")
            reveal.append({"target": key, "effect": block["reveal"], "offset": 100})
        y += height

    navigation = plan.get("navigation", [])
    if not isinstance(navigation, list) or len(navigation) > 4:
        fail("E_FLAGSHIP", ptr(path, "navigation"), "Provide up to four navigation links")
    links = [label("brand", brand, inset, 21, 260, 24, 17, pale, 700, 2.4)]
    for i, route in enumerate(navigation):
        caption, action = _route(route, ptr(ptr(path, "navigation"), i))
        links.append(button(f"nav_link_{i}", caption, rail - inset - (len(navigation) - i) * 122, 12,
                            112, action, dark=True, height=40))
    sections.append(panel("masthead", "Fixed navigation", 0, nav_h, links, {"fill": "#17110F"},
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
