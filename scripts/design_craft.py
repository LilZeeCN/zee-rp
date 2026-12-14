"""Shared measurements for text and surfaces in native authoring."""
import json
from pathlib import Path

CRAFT = json.loads(Path(__file__).with_name("design-craft.json").read_text(encoding="utf-8"))
