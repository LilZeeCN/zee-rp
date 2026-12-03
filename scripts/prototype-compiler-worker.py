"""Internal pipe protocol for repeated compile requests, not a network service."""
import contextlib
import io
import json
import sys

import proto
from proto_engine.fonts import _measure_line_with_fallbacks, _wrap_shaped_text

MAX_LINE = 1024 * 1024
for line in sys.stdin:
    stdout, stderr = io.StringIO(), io.StringIO()
    request_id = None
    try:
        if len(line) > MAX_LINE:
            raise ValueError("Compile request exceeds 1 MiB")
        request = json.loads(line)
        request_id = request["id"]
        argv = request["args"]
        if not isinstance(argv, list) or not argv or argv[0] != "compile" or not all(isinstance(x, str) for x in argv):
            raise ValueError("Expected compile arguments")
        # Cache shaping within an authored plan, not across plans. Preserve
        # loaded fonts and modules, never reuse previous document measurements.
        _measure_line_with_fallbacks.cache_clear()
        _wrap_shaped_text.cache_clear()
        with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            status = proto.run_cli(argv)
        message = {"id": request_id, "status": status, "stdout": stdout.getvalue(), "stderr": stderr.getvalue()}
    except Exception as error:
        message = {"id": request_id, "status": 1, "stdout": "", "stderr": str(error)}
    print(json.dumps(message, ensure_ascii=False), flush=True)
