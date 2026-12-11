"""Normalize director assets once before the RP/1 compiler draws native ImageBoxes."""
import hashlib
import json
import math
import sys

from PIL import Image, ImageChops, ImageOps, ImageStat


def digest(data):
    return hashlib.sha256(data).hexdigest()


def text_zone(side):
    return {
        "left": [0, .18, .34, .82], "right": [.66, .18, 1, .82],
        "top": [.24, 0, .76, .28], "bottom": [.24, .72, .76, 1],
        "center": [.29, .24, .71, .76],
    }.get(side)


def crop(image, slot):
    target = tuple(edge * 2 for edge in slot["frame"])
    width, height = image.size
    focus = [slot["focus"]["x"] * width, slot["focus"]["y"] * height]
    bounds = slot.get("bounds")
    if bounds:
        bounds = [value * edge for value, edge in zip(bounds, (*image.size, *image.size))]
    if slot["contain"]:
        # Preserve the whole source. Use the actual silhouette when the provider
        # supplied a cutout; only a flat image needs manually declared bounds.
        alpha = image.getchannel("A")
        silhouette = alpha.point(lambda n: 255 if n >= 32 else 0).getbbox()
        if silhouette and silhouette != (0, 0, width, height):
            bounds = silhouette
        if not bounds or any(a <= 0 for a in bounds[:2]) or bounds[2] >= width or bounds[3] >= height:
            raise ValueError("首屏产品素材需要透明轮廓或有效 bounds；源图主体必须和四边留有距离。")
        scale = min(target[0] / width, target[1] / height)
        size = tuple(round(edge * scale) for edge in image.size)
        offset = [round(max(0, min(t - s, t / 2 - c * scale))) for t, s, c in zip(target, size, focus)]
        frame = Image.new("RGBA", target)
        frame.paste(image.resize(size, Image.Resampling.LANCZOS), offset)
        placed = [round(value * scale + offset[i % 2], 2) for i, value in enumerate(bounds)]
        return frame, [0, 0, width, height], placed
    scale = max(target[0] / width, target[1] / height)
    window = [t / scale for t in target]
    side = slot["safeSide"]
    # Keep the quiet side in view while still honoring the declared focal point
    # and protected bounds. Center and none do not shift the focal crop.
    anchor = {"left": (.62, .5), "right": (.38, .5),
              "top": (.5, .60), "bottom": (.5, .40)}.get(side, (.5, .5))
    start = []
    for i, (edge, center, span) in enumerate(zip(image.size, focus, window)):
        lower, upper = 0, max(0, edge - span)
        if bounds:
            lower = max(lower, bounds[i + 2] - span)
            upper = min(upper, bounds[i])
            if lower > upper + 1e-6:
                raise ValueError("此比例无法保留声明的主体边界，请更换镜头或缩小主体。")
        start.append(max(lower, min(upper, center - span * anchor[i])))
    box = [*start, *(x + span for x, span in zip(start, window))]
    placed = [round((value - start[i % 2]) * scale, 2) for i, value in enumerate(bounds)] if bounds else None
    return image.resize(target, Image.Resampling.LANCZOS, box=box), box, placed


def look(image):
    # Normalize encoding, orientation, resolution and RGB behind transparency.
    matte = Image.new("RGBA", image.size, (34, 32, 29, 255))
    matte.alpha_composite(image)
    return matte.convert("RGB").resize((32, 32), Image.Resampling.LANCZOS)


def similar(a, b):
    error = ImageStat.Stat(ImageChops.difference(a, b)).rms
    return math.sqrt(sum(n * n for n in error) / 3) <= 2.5


def main(slots):
    assets, seen = [], []
    for slot in slots:
        try:
            with Image.open(slot["file"]) as source:
                if source.format not in ("PNG", "JPEG", "WEBP") or getattr(source, "is_animated", False):
                    raise ValueError("只接受静态 PNG、JPEG 或 WebP。")
                if min(source.size) < 128 or source.width * source.height > 36_000_000:
                    raise ValueError("素材短边至少 128 px，整图最多 3600 万像素。")
                image = ImageOps.exif_transpose(source).convert("RGBA")
            frame, box, bounds = crop(image, slot)
            original_look, framed_look = look(image), look(frame)
            if max(ImageStat.Stat(framed_look).stddev) < 3.5:
                raise ValueError("素材是空白、透明或近乎纯色；此槽位需要实际产品影像。")
            for name, original, framed in seen:
                if not slot.get("allowRepeatedSources") and (similar(original_look, original) or similar(framed_look, framed)):
                    return {"error": f"镜头与 {name} 重复或近乎相同，请选另一张。",
                            "code": "E_DIRECTOR_ASSET_DUPLICATE", "pointer": slot["at"]}
            seen.append((slot["shot"], original_look, framed_look))
            # Opaque assets need no alpha in the compiled source.
            if frame.getchannel("A").getextrema() == (255, 255):
                frame = frame.convert("RGB")
            frame.save(slot["output"], compress_level=4)
            with open(slot["output"], "rb") as output:
                assets.append({"shot": slot["shot"], "size": list(frame.size), "sha256": digest(output.read()),
                               "mode": "contain" if slot["contain"] else "cover",
                               "focus": slot["focus"], "textSafeZone": text_zone(slot["safeSide"]),
                               "sourceSize": list(image.size),
                               "crop": [round(n, 2) for n in box], "subjectInFrame": bounds})
        except (OSError, ValueError, Image.DecompressionBombError) as error:
            return {"error": str(error), "code": "E_DIRECTOR_ASSET", "pointer": slot["at"]}
    return {"assets": assets}


if __name__ == "__main__":
    print(json.dumps(main(json.load(sys.stdin)), ensure_ascii=False))
