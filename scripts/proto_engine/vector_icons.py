"""UI glyphs drawn from editable RP9 rectangles, rings and rotated strokes."""
from math import atan2, degrees, hypot

# Geometry uses a 24px drawing grid. Each polyline is drawn with constant-width strokes.
GLYPHS = {
    "search": ([[[14, 14], [20, 20]]], [(10, 10, 6)], []),
    "arrow-left": ([[[11, 5], [4, 12], [11, 19]], [[4, 12], [21, 12]]], [], []),
    "home": ([[[3, 11], [12, 4], [21, 11]], [[6, 10], [6, 20], [18, 20], [18, 10]], [[10, 20], [10, 14], [14, 14], [14, 20]]], [], []),
    "ticket": ([[[3, 4], [21, 4], [21, 20], [3, 20], [3, 4]], [[14, 8], [14, 10]], [[14, 13], [14, 16]]], [], []),
    "message": ([[[4, 5], [20, 5], [20, 16], [11, 16], [6, 20], [6, 16], [4, 16], [4, 5]], [[8, 9], [16, 9]], [[8, 12], [14, 12]]], [], []),
    "user": ([[[5, 20], [5, 17], [8, 14], [16, 14], [19, 17], [19, 20]]], [(12, 7, 3.5)], []),
    "heart": ([[[12, 21], [4, 13], [3, 9], [5, 5], [9, 4], [12, 7], [15, 4], [19, 5], [21, 9], [20, 13], [12, 21]]], [], []),
    "share": ([[[8, 11], [16, 6]], [[8, 13], [16, 18]]], [(6, 12, 2.2), (18, 5, 2.2), (18, 19, 2.2)], []),
    "pin": ([[[6, 10], [6, 7], [8, 4], [12, 3], [16, 4], [18, 7], [18, 10], [12, 21], [6, 10]]], [(12, 8.5, 1.8)], []),
    "clock": ([[[12, 6], [12, 12], [16, 14]]], [(12, 12, 8)], []),
    "plus": ([[[5, 12], [19, 12]], [[12, 5], [12, 19]]], [], []),
    "minus": ([[[5, 12], [19, 12]]], [], []),
    "edit": ([[[5, 15], [15, 5], [19, 9], [9, 19], [4, 20], [5, 15]], [[13, 7], [17, 11]]], [], []),
    "trash": ([[[5, 6], [19, 6]], [[7, 6], [8, 20], [16, 20], [17, 6]], [[10, 6], [10, 3], [14, 3], [14, 6]], [[11, 9], [11, 16]], [[13, 9], [13, 16]]], [], []),
    "filter": ([[[4, 5], [20, 5], [15, 12], [13, 13], [13, 19], [11, 20], [11, 13], [9, 12], [4, 5]]], [], []),
    "trend": ([[[4, 17], [9, 12], [13, 15], [20, 7]], [[15, 7], [20, 7], [20, 12]]], [], []),
    "signal": ([], [], [(4, 15, 2.5, 5), (8, 12, 2.5, 8), (12, 9, 2.5, 11), (16, 5, 2.5, 15)]),
    "wifi": ([[[3, 8], [7, 5], [12, 4], [17, 5], [21, 8]], [[6, 12], [10, 9], [14, 9], [18, 12]], [[9, 15], [12, 13], [15, 15]]], [], [(11, 17, 2, 2)]),
    "battery": ([[[3, 7], [20, 7], [20, 17], [3, 17], [3, 7]], [[22, 10], [22, 14]]], [], [(5, 9, 13, 6)]),
    "box": ([[[4, 7], [12, 3], [20, 7], [20, 17], [12, 21], [4, 17], [4, 7], [12, 11], [20, 7]], [[12, 11], [12, 21]]], [], []),
    "users": ([[[3, 20], [3, 17], [6, 14], [12, 14], [15, 17], [15, 20]], [[16, 14], [19, 15], [21, 18], [21, 20]]], [(9, 7, 3), (17, 8, 2.4)], []),
    "chart": ([[[4, 4], [4, 20], [21, 20]], [[8, 16], [8, 12]], [[13, 16], [13, 8]], [[18, 16], [18, 5]]], [], []),
    "calendar": ([[[4, 6], [20, 6], [20, 20], [4, 20], [4, 6]], [[4, 10], [20, 10]], [[8, 4], [8, 8]], [[16, 4], [16, 8]]], [], []),
    "check": ([[[5, 12], [10, 17], [20, 7]]], [], []),
    "close": ([[[6, 6], [18, 18]], [[18, 6], [6, 18]]], [], []),
    "chevron": ([[[9, 5], [16, 12], [9, 19]]], [], []),
    "grid": ([], [], [(4, 4, 6, 6), (14, 4, 6, 6), (4, 14, 6, 6), (14, 14, 6, 6)]),
    "star": ([[[12, 3], [15, 9], [21, 10], [17, 14], [18, 21], [12, 18], [6, 21], [7, 14], [3, 10], [9, 9], [12, 3]]], [], []),
    "sparkles": ([[[12, 3], [15, 9], [21, 12], [15, 15], [12, 21], [9, 15], [3, 12], [9, 9], [12, 3]]], [], []),
    "lightning": ([[[13, 3], [5, 13], [11, 13], [10, 21], [19, 10], [13, 10], [13, 3]]], [], []),
    "shield": ([[[12, 3], [20, 6], [19, 15], [12, 21], [5, 15], [4, 6], [12, 3]]], [], []),
    "bell": ([[[5, 16], [7, 13], [7, 8], [9, 5], [15, 5], [17, 8], [17, 13], [19, 16], [5, 16]], [[10, 19], [14, 19]]], [], []),
    "external": ([[[7, 17], [17, 7]], [[10, 7], [17, 7], [17, 14]]], [], []),
    "book": ([[[12, 7], [4, 4], [4, 18], [12, 21], [20, 18], [20, 4], [12, 7], [12, 21]]], [], []),
}
ALIASES = {
    **dict.fromkeys(("ai", "magic", "wand"), "sparkles"),
    **dict.fromkeys(("zap", "bolt", "flash"), "lightning"),
    **dict.fromkeys(("safe", "security", "guard"), "shield"),
    **dict.fromkeys(("layers", "stack", "cpu", "chip", "model"), "box"),
    **dict.fromkeys(("sliders", "tune", "settings"), "filter"),
    **dict.fromkeys(("activity", "pulse"), "trend"),
    "back": "arrow-left", "find": "search", "add": "plus", "done": "check", "ok": "check",
    "alert": "bell", "arrow-up-right": "external",
}


def editable_icon(glyph, name, x, y, w, h, color, next_id, shape):
    glyph = ALIASES.get(glyph, glyph)
    if glyph not in GLYPHS or not color:
        raise ValueError(f"Native icon {name}: cannot emit {glyph!r} without geometry and visible ink")
    paths, rings, rectangles = GLYPHS[glyph]
    sx, sy = w / 24, h / 24
    stroke = max(1.45, min(sx, sy) * 1.9)
    items = []

    def emit(px, py, width, height, **style):
        items.append(shape(next_id(), f"{name}--vector-{len(items) + 1}", px, py, width, height, **style))

    for points in paths:
        for (x0, y0), (x1, y1) in zip(points, points[1:]):
            dx, dy = (x1 - x0) * sx, (y1 - y0) * sy
            length = hypot(dx, dy) + stroke
            emit(x + (x0 + x1) * sx / 2 - length / 2, y + (y0 + y1) * sy / 2 - stroke / 2,
                 length, stroke, fill_hex=color, radius=1, rotation=degrees(atan2(dy, dx)))
    for cx, cy, radius in rings:
        emit(x + (cx - radius) * sx, y + (cy - radius) * sy, 2 * radius * sx, 2 * radius * sy,
             stroke_hex=color, stroke_width=stroke, radius=99)
    for px, py, width, height in rectangles:
        emit(x + px * sx, y + py * sy, width * sx, height * sy, fill_hex=color, radius=1)
    return {"itemType": 0, "id": next_id(), "name": name, "visible": True,
            "rect": {"location": {"x": x, "y": y}, "size": {"width": w, "height": h}},
            "scene": {"items": items}}
