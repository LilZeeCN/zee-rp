"""Content-addressed storage for compiler-owned page artifacts."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import tempfile

import PIL
from .fonts import ASSETS_SPEC_DIR, FONT_PATHS, FALLBACK_FONT_PATHS, image_asset_bytes, load_image_asset


def fingerprint():
    scripts = Path(__file__).resolve().parents[1]
    inputs = [scripts / "rp_language.py", scripts / "rp_dsl.py", scripts / "proto.py"]
    for folder in ("proto_engine", "rplang"):
        inputs.extend(sorted((scripts / folder).glob("*.py")))
    digest = hashlib.sha256(PIL.__version__.encode())
    for path in inputs:
        digest.update(path.read_bytes())
    # Device shells can use the bundled manifest and raster slices implicitly.
    # The .spec also carries absolute asset paths; don't reuse those across installs.
    assets = Path(ASSETS_SPEC_DIR)
    digest.update(str(assets).encode())
    for path in sorted(assets.rglob("*")):
        if path.is_file():
            digest.update(str(path.relative_to(assets)).encode())
            digest.update(hashlib.sha256(image_asset_bytes(path)).digest())
    for name in (*FONT_PATHS, *FALLBACK_FONT_PATHS):
        try:
            info = os.stat(name)
            digest.update(f"{name}:{info.st_size}:{info.st_mtime_ns}".encode())
        except OSError:
            pass
    return digest.hexdigest()


def image_dependencies(root, base_dir):
    """Hash exactly the ordinary lowered image sources, including in panel/row trees.

    Return None for dependencies this index does not understand. Compilation
    then runs uncached and still emits its normal errors/diagnostics.
    """
    result = {}

    def visit(node):
        if isinstance(node, list):
            return all(visit(child) for child in node)
        if not isinstance(node, dict):
            return True
        if node.get("type") == "image":
            ref = node.get("src") or node.get("image") or node.get("file")
            if not isinstance(ref, str) or not ref.strip():
                return False
            try:
                if ref not in result:
                    image = load_image_asset(ref, base_dir=base_dir)
                    result[ref] = (ref, image["path"], image["sha256"])
            except OSError:
                return False
        elif any(key in node for key in ("src", "image", "file", "leftIcon")):
            return False
        backdrop = node.get("backdrop")
        if isinstance(backdrop, dict) and "src" in backdrop and not visit({"type": "image", "src": backdrop["src"]}):
            return False
        # Only visit typed layout branches, never arbitrary data records.
        return all(visit(node.get(key)) for key in ("children", "states", "root", "tree", "template"))

    return [result[key] for key in sorted(result)] if visit(root) else None


def page_key(context, page, slug, name, dependencies):
    data = json.dumps([context, page, slug, name, dependencies], ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(data.encode()).hexdigest()


def rebase(value, old, new):
    if isinstance(value, str) and value.startswith(old):
        suffix = value[len(old):]
        if suffix[:1] in (os.sep, os.altsep):
            return new + suffix
    if isinstance(value, list):
        return [rebase(item, old, new) for item in value]
    if isinstance(value, dict):
        return {key: rebase(item, old, new) for key, item in value.items()}
    return value


def restore(directory, key, output):
    entry = Path(directory, key)
    try:
        if entry.is_symlink():
            return None
        record = json.loads((entry / "bundle.json").read_text(encoding="utf-8"))
        sources = []
        for relative in record["files"]:
            path = Path(relative)
            source = entry / path
            if path.is_absolute() or ".." in path.parts or not source.is_file() or source.is_symlink():
                return None
            sources.append((source, Path(output, path)))
        for source, target in sources:
            shutil.copyfile(source, target)
        os.utime(entry, None)
        return rebase(record["content"], "@output", output)
    except (OSError, ValueError, KeyError, TypeError):
        return None


def store(directory, key, output, files, content):
    root = Path(directory)
    target = root / key
    try:
        root.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix=".stage-", dir=root) as stage:
            entry = Path(stage) / "entry"
            entry.mkdir()
            for relative in files:
                target_file = entry / relative
                target_file.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(Path(output, relative), target_file)
            record = {"files": sorted(files), "content": rebase(content, output, "@output")}
            (entry / "bundle.json").write_text(json.dumps(record, ensure_ascii=False), encoding="utf-8")
            if not target.exists():
                entry.rename(target)
    except OSError:
        pass
