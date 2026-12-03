"""Lower ordered business logic to editable RP9 event graphs."""
from copy import deepcopy
from dataclasses import dataclass, field
import json
import re

from .core import EVENTS, fail, fields, ptr

RESET_CASE_TITLE = "重置任务状态"

_SEMANTIC_ROUTINE_LABELS = {
    "push": "输入数字处理",
    "clearAll": "清空复位",
    "decimal": "小数点输入",
    "evaluate": "运算求值",
    "operate": "运算符处理",
    "equals": "等号求值",
    "back": "退格删除",
    "sync": "同步状态",
    "compute": "计算倒计时",
    "startClock": "启动倒计时",
    "checkMail": "校验邮箱",
    "checkPwd": "校验密码",
    "checkCfm": "校验确认密码",
    "checkCap": "校验验证码",
    "refresh": "刷新验证码",
    "publish": "发布状态",
}


def lower_native_program(spec, program=None, *, programs=None, shared_routines=None):
    if (program is None) == (programs is None):
        fail("E_PROGRAM_INPUT", "/programs", "Supply either program or programs")
    spec = deepcopy(spec)
    sources = programs if programs is not None else [program]
    shared = shared_routines if shared_routines is not None else {}
    if not isinstance(sources, list) or not sources:
        fail("E_PROGRAM_INPUT", "/programs", "Expected programs on one or more pages")
    if not isinstance(shared, dict):
        fail("E_PROGRAM_ROUTINE", "/sharedRoutines", "Expected a named routine map")
    reports, seen = [], set()
    for index, item in enumerate(sources):
        path = f"/programs/{index}" if programs is not None else "/program"
        if isinstance(item, dict) and isinstance(item.get("page"), str):
            if item["page"] in seen:
                fail("E_PROGRAM_PAGE", ptr(path, "page"), "Only one program per page is allowed")
            seen.add(item["page"])
        spec, report = ProgramLowering(spec, item, path=path, shared=shared).compile()
        reports.append(report)
    return spec, reports[0] if programs is None else {"pages": reports}


def _uses_wait(value, routines, seen=()):
    if isinstance(value, list):
        return any(_uses_wait(item, routines, seen) for item in value)
    if not isinstance(value, dict):
        return False
    if "wait" in value or value.get("type") == "wait" or "intervalMs" in value:
        return True
    if ("repeat" in value or "while" in value) and type(value.get("limit")) is int and value["limit"] > 32:
        return True
    name = value.get("call")
    if isinstance(name, str) and name in routines and name not in seen:
        if _uses_wait(routines[name], routines, (*seen, name)):
            return True
    return any(_uses_wait(child, routines, seen) for child in value.values())


_reference_token = re.compile(r"""(?P<quoted>"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|(?P<scope>\$|@|\bvar\.|\bwidget\.)(?P<name>[A-Za-z_][\w-]*)""")


def _localize(node, names, targets, field=None):
    if isinstance(node, list):
        return [_localize(value, names, targets, field) for value in node]
    if isinstance(node, dict):
        def key_of(key):
            if field == "set" and key.startswith(("$", "@")):
                aliases = names if key.startswith("$") else targets
                return key[0] + aliases.get(key[1:], key[1:])
            if field == "set" and key.startswith("var."):
                return "var." + names.get(key[4:], key[4:])
            return key
        return {key_of(key): _localize(value, names, targets, key) for key, value in node.items()}
    if not isinstance(node, str):
        return node
    if field == "variable" and node.startswith("$"):
        return "$" + names.get(node[1:], node[1:])
    if field in {"variable", "var", "globalVariable", "set-variable"}:
        return names.get(node, node)
    if field in {"target", "widget", "panel", "repeater", "widgetPath", "ref"}:
        return targets.get(node, node)
    if node.startswith(("=", "[[")) or field in {"if", "match", "while", "when", "expr", "repeat"}:
        def token(match):
            scope, name = match.group("scope"), match.group("name")
            aliases = names if scope in {"$", "var."} else targets
            return scope + aliases[name] if name in aliases else match.group()
        return _reference_token.sub(token, node)
    return node


def _expr(value):
    return {"expr": value} if isinstance(value, str) else value


def _both(left, right):
    return {"op": "&&", "left": _expr(left), "right": _expr(right)}


def _extract_routine_spec(raw):
    if isinstance(raw, dict) and "do" in raw and ("actions" not in raw):
        return raw["do"], raw.get("label") or raw.get("name")
    if isinstance(raw, dict) and "actions" in raw:
        return raw["actions"], raw.get("label") or raw.get("name")
    return raw, None


def _count_calls(node, counts, seen_routines=None, all_routines=None):
    if isinstance(node, list):
        for item in node:
            _count_calls(item, counts, seen_routines, all_routines)
    elif isinstance(node, dict):
        if "call" in node and isinstance(node["call"], str):
            name = node["call"]
            times = len(node["targets"]) if isinstance(node.get("targets"), dict) and node.get("targets") else 1
            counts[name] = counts.get(name, 0) + times
            if all_routines is not None and seen_routines is not None and name in all_routines and name not in seen_routines:
                seen_routines.add(name)
                _count_calls(all_routines[name], counts, seen_routines, all_routines)
        else:
            for v in node.values():
                _count_calls(v, counts, seen_routines, all_routines)


@dataclass
class Task:
    name: str
    source: str
    policy: str
    body: list
    names: dict
    defaults: dict
    # The stored value is idle (0), executing (-1), or a parked continuation (>0).
    resume: str
    native_prefix: str
    wait_ms: str | None = None
    wake_signal: str | None = None
    entry: dict | None = None
    entry_actions: list | None = None
    steps: list = field(default_factory=list)
    wakes: dict = field(default_factory=dict)


class ProgramLowering:
    def __init__(self, spec, program, *, path, shared):
        self.spec = spec
        self.path = path
        fields(program, {"page", "on", "bind", "routines", "routineLabels", "locals", "targets", "tasks"}, self.path)
        self.program = program
        page_id = program.get("page")
        matches = [page for page in spec.get("pages", []) if page.get("id") == page_id]
        if not isinstance(page_id, str) or len(matches) != 1:
            fail("E_PROGRAM_PAGE", ptr(path, "page"), "Choose an existing page ID")
        self.page = matches[0]
        self.page_index = spec["pages"].index(self.page)
        self.root = self.page.get("root", {})
        if not isinstance(self.root.get("children"), list):
            fail("E_PROGRAM_PAGE", ptr(path, "page"), "The program page needs an editable root container with children")
        self.widgets = {}
        self.index(self.root)
        routines = program.get("routines", {})
        if not isinstance(routines, dict):
            fail("E_PROGRAM_ROUTINE", ptr(path, "routines"), "Expected named action blocks")
        explicit_labels = program.get("routineLabels", {})
        if explicit_labels and not isinstance(explicit_labels, dict):
            fail("E_PROGRAM_ROUTINE", ptr(path, "routineLabels"), "Expected a map of routine labels")
        self.routine_labels = dict(explicit_labels or {})
        self.callbacks = {}
        self.nodes = {}
        self.routine_entries = {}
        self.continuations = {}
        self.statement_count = 0
        self.variables = []
        self.generated_variables = []
        self.loops = 0
        self.async_loops = 0
        self.native_prefix = self.name_part(page_id, "Page")
        self.prefix = f"{self.native_prefix}_sub"
        variables = self.spec.get("variables", {})
        if isinstance(variables, list):
            variable_names = [v.get("name", v.get("id", "")) for v in variables if isinstance(v, dict)]
        else:
            variable_names = variables if isinstance(variables, dict) else ()
        self.variable_names = {str(name).lower() for name in variable_names}
        self.triggers = []
        self.entries = []
        local_names = self.local_variables(program.get("locals", {}), self.native_prefix, ptr(path, "locals"))
        self.page_local_keys = set(local_names.keys())
        self.target_names = program.get("targets", {})
        if not isinstance(self.target_names, dict) or any(not isinstance(value, str) for value in self.target_names.values()):
            fail("E_PROGRAM_TARGET", ptr(path, "targets"), "For RP/1 source, targets maps aliases to widget IDs")
        merged_raw = {**shared, **routines}
        self.raw_routines = {}
        for rname, rval in merged_raw.items():
            body, lbl = _extract_routine_spec(rval)
            self.raw_routines[rname] = body
            if lbl and rname not in self.routine_labels:
                self.routine_labels[rname] = str(lbl)
        self.routines = _localize(self.raw_routines, local_names, self.target_names)
        self.routine_paths = {name: ptr(ptr(path, "routines") if name in routines else "/sharedRoutines", name)
                              for name in self.routines}
        self.call_counts = {}
        _count_calls(program.get("on", {}), self.call_counts, set(), self.raw_routines)
        _count_calls(program.get("bind", []), self.call_counts, set(), self.raw_routines)
        for tdef in (program.get("tasks", {}) or {}).values():
            if isinstance(tdef, dict):
                _count_calls(tdef.get("do", []), self.call_counts, set(), self.raw_routines)
        self.tasks = self.declare_tasks(program.get("tasks", {}), local_names)
        for key in ("on", "bind"):
            if key in program:
                self.program[key] = _localize(program[key], local_names, self.target_names)
        self.asynchronous = any(_uses_wait(self.program.get(key), self.routines) for key in ("on", "bind"))
        self.busy = (self.add_variable(f"{self.native_prefix}_Running", {"type": "number", "value": 0}, path)
                     if self.asynchronous else None)

    @staticmethod
    def name_part(value, fallback):
        label = re.sub(r"[^A-Za-z0-9_]+", "_", value).strip("_")
        if not label:
            return fallback
        return f"{fallback}_{label}" if label[0].isdigit() else label

    def local_variables(self, declarations, prefix, source):
        if not isinstance(declarations, dict):
            fail("E_PROGRAM_VARIABLE", source, "Expected a map of local variable declarations")
        names = {}
        for name, definition in declarations.items():
            origin = ptr(source, name)
            if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", name):
                fail("E_PROGRAM_VARIABLE", origin, "Expected a variable identifier")
            private = f"{prefix}_{name}"
            names[name] = self.add_variable(private, definition, origin)
        return names

    def _uses_task_locals(self, name, task, seen=None):
        if task is None:
            return False
        task_only = {k for k in task.names if k not in getattr(self, "page_local_keys", ())}
        if not task_only:
            return False
        seen = set() if seen is None else seen
        if name in seen:
            return False
        seen.add(name)
        raw = self.raw_routines.get(name)
        if raw is None:
            return False
        pat = re.compile(r"\$(" + "|".join(re.escape(k) for k in task_only) + r")\b")
        def walk(val):
            if isinstance(val, str):
                return bool(pat.search(val))
            if isinstance(val, list):
                return any(walk(x) for x in val)
            if isinstance(val, dict):
                if "call" in val and isinstance(val["call"], str) and self._uses_task_locals(val["call"], task, seen):
                    return True
                return any(walk(v) for v in val.values())
            return False
        return walk(raw)

    def semantic_routine_label(self, name):
        if name in self.routine_labels:
            return self.routine_labels[name]
        if name in _SEMANTIC_ROUTINE_LABELS:
            return _SEMANTIC_ROUTINE_LABELS[name]
        return f"过程_{name}"

    def _alloc_handler_id(self, stem):
        cand = self.name_part(stem, "handler")
        suffix = 2
        while cand in self.nodes or cand in self.widgets:
            cand = f"{self.name_part(stem, 'handler')}_{suffix}"
            suffix += 1
        return cand

    def declare_tasks(self, declarations, page_names):
        source = ptr(self.path, "tasks")
        if not isinstance(declarations, dict):
            fail("E_PROGRAM_TASK", source, "Expected a map of named tasks")
        tasks = {}
        for name, task in declarations.items():
            at = ptr(source, name)
            fields(task, {"policy", "locals", "do"}, at)
            policy = task.get("policy", "restart")
            if policy not in ("restart", "ignore"):
                fail("E_PROGRAM_TASK_POLICY", ptr(at, "policy"), "Choose restart or ignore")
            body = task.get("do")
            if not isinstance(body, list) or not body:
                fail("E_PROGRAM_BLOCK", ptr(at, "do"), "Expected a nonempty task body")
            prefix = f"{self.native_prefix}_{self.name_part(name, 'Task')}"
            definitions = task.get("locals", {})
            names = self.local_variables(definitions, f"{prefix}_local", ptr(at, "locals"))
            resume = self.add_variable(f"{prefix}_NextStep", {"type": "number", "value": 0}, at)
            tasks[name] = Task(name, at, policy, body, {**page_names, **names},
                               {key: (variable, definitions[key]["value"]) for key, variable in names.items()},
                               resume, prefix)
        return tasks

    def index(self, node):
        if not isinstance(node, dict):
            return
        if isinstance(node.get("id"), str):
            self.widgets.setdefault(node["id"], []).append(node)
        for child in node.get("children", []):
            self.index(child)
        for state in node.get("states", []):
            if isinstance(state, dict):
                self.index(state.get("root"))
        self.index(node.get("template"))

    def reserve_callback(self, source, *, name=None, label="子程序处理"):
        if len(self.callbacks) >= 256:
            fail("E_PROGRAM_SIZE", source, "Program exceeds 256 native control-flow blocks")
        name = name or self._alloc_handler_id(f"handler_{len(self.callbacks) + 1}")
        if name in self.widgets:
            fail("E_PROGRAM_NAME", source, f"Generated ID {name} collides with a widget")
        widget = {"type": "label", "id": name, "name": label, "text": "", "hidden": True,
                  "_hidden_lookup": True, "x": 0, "y": 0, "w": 1, "h": 1}
        self.callbacks[name] = {
            "sourcePointer": source,
            "label": label,
            "loweredPointer": f"/pages/{self.page_index}/root/children/{len(self.root['children'])}",
        }
        self.nodes[name] = widget
        self.root["children"].append(widget)
        return widget

    @staticmethod
    def jump(widget):
        return {"type": "raise-event", "target": {"ref": widget["id"]}}

    def continuation(self, actions, source, label="后续步骤"):
        if not actions:
            return actions
        if len(actions) == 1 and isinstance(actions[0], dict):
            target = actions[0].get("target")
            if actions[0].get("type") == "raise-event" and isinstance(target, dict) and target.get("ref") in self.nodes:
                return actions
        key = json.dumps(actions, sort_keys=True, ensure_ascii=False)
        if key not in self.continuations:
            cid = self._alloc_handler_id(f"cont_{len(self.continuations) + 1}")
            callback = self.reserve_callback(source, name=cid, label=label)
            callback["on"] = {"click": actions}
            self.continuations[key] = callback
        return [self.jump(self.continuations[key])]

    def add_variable(self, name, definition, source):
        if not isinstance(definition, dict) or "value" not in definition:
            fail("E_PROGRAM_VARIABLE", source, "Define a variable with type and value")
        variables = self.spec.setdefault("variables", {})
        stem = name
        suffix = 2
        while name.lower() in self.variable_names:
            name = f"{stem}_{suffix}"
            suffix += 1
        if isinstance(variables, list):
            variables.append({**definition, "name": name})
        elif isinstance(variables, dict):
            variables[name] = definition
        else:
            fail("E_PROGRAM_VARIABLE", "/variables", "Expected a variable map or array")
        self.generated_variables.append(name)
        self.variable_names.add(name.lower())
        return name

    def counter(self, source, numeric_limit, idx):
        name = self.add_variable(f"{self.native_prefix}_Loop{idx}_Count",
                                 {"type": "number", "value": 0}, source)
        self.variables.append({"name": name, "limit": numeric_limit, "sourcePointer": source})
        return name

    def _ensure_task_widget(self, task):
        if task.entry is None:
            task.wait_ms = task.wait_ms or self.add_variable(f"{task.native_prefix}_WaitMs", {"type": "number", "value": 0}, task.source)
            task.wake_signal = task.wake_signal or self.add_variable(f"{task.native_prefix}_WakeMs", {"type": "number", "value": 0}, task.source)
            tid = self._alloc_handler_id(f"task_{task.name}")
            task.entry = self.reserve_callback(task.source, name=tid, label=f"任务·{task.name}")
            body = _localize(task.body, task.names, self.target_names)
            finish = [{"set": {f"${task.resume}": 0}}]
            task.entry_actions = self.block(body, ptr(task.source, "do"), finish, task=task)

    def _finalize_task_widget(self, task):
        if task.entry is None:
            return
        cases, case_pointers = [], []
        for step_id, ms, step_actions, step_src in task.steps:
            pending = task.wakes[ms]
            guard = f"${task.wake_signal} == {ms} && ${pending} == 1 && ${task.wait_ms} == {ms} && ${task.resume} == {step_id}"
            cases.append({
                "when": guard,
                "_program_case": f"恢复 {task.name} ({ms}ms)",
                "actions": [{"set": {f"${task.wake_signal}": 0, f"${pending}": 0}}, *step_actions],
            })
            case_pointers.append(step_src)
        for ms, pending in task.wakes.items():
            cases.append({
                "when": f"${task.wake_signal} == {ms} && ${pending} > 0",
                "_program_case": f"跳过过期唤醒 {task.name} ({ms}ms)",
                "actions": [{"set": {f"${task.wake_signal}": 0, f"${pending}": f"=${pending} - 1"}}],
            })
            case_pointers.append(task.source)
            cases.append({
                "when": f"${task.wake_signal} == {ms}",
                "_program_case": f"复位空闲唤醒 {task.name} ({ms}ms)",
                "actions": [{"set": {f"${task.wake_signal}": 0}}],
            })
            case_pointers.append(task.source)
        cases.append({
            "when": f"${task.resume} == -1",
            "_program_case": f"启动 {task.name}",
            "actions": task.entry_actions,
        })
        case_pointers.append(task.source)
        task.entry["on"] = {"click": {"cases": cases}}
        self.callbacks[task.entry["id"]]["casePointers"] = case_pointers

    def start_task(self, task, overrides, source):
        if not isinstance(overrides, dict) or any(key not in task.defaults for key in overrides):
            fail("E_PROGRAM_TASK_LOCAL", ptr(source, "with"), "Only declared task locals can be initialized")
        self._ensure_task_widget(task)
        assignments = {f"${variable}": overrides.get(name, {"_program_literal": default})
                       for name, (variable, default) in task.defaults.items()}
        start = [{"set": {f"${task.resume}": -1, f"${task.wake_signal}": 0, **assignments}}, self.jump(task.entry)]
        condition = f"${task.resume} == 0" if task.policy == "ignore" else f"${task.resume} >= 0"
        return {"cases": [{"when": condition, "_program_case": f"启动任务 {task.name}", "actions": start}]}

    def suspend(self, task, ms, actions, source):
        # Axure Wait uses window.setTimeout. Normalize short waits so restarted waits
        # preserve submission order across equal effective delays.
        ms = max(ms, 4)
        self._ensure_task_widget(task)
        if ms not in task.wakes:
            pending = self.add_variable(f"{task.native_prefix}_Pending{ms}ms", {"type": "number", "value": 0}, task.source)
            task.wakes[ms] = pending
        pending = task.wakes[ms]
        step_id = len(task.steps) + 1
        task.steps.append((step_id, ms, actions, source))
        return [
            {"set": {f"${task.wait_ms}": ms, f"${pending}": f"=${pending} + 1", f"${task.resume}": step_id}},
            {"type": "wait", "ms": ms},
            {"set": {f"${task.wake_signal}": ms}},
            self.jump(task.entry),
        ]

    @classmethod
    def _humanize_when_expr(cls, expr):
        if not isinstance(expr, str):
            return ""
        s = expr.lstrip("=").strip()
        # Strip var. / $ prefixes cleanly
        s = re.sub(r"\bvar\.([A-Za-z_][A-Za-z0-9_]*)", r"\1", s)
        s = re.sub(r"\$([A-Za-z_][A-Za-z0-9_]*)", r"\1", s)
        # Empty string checks before generic == / !=
        s = re.sub(r"([A-Za-z0-9_@.]+)\s*==\s*(?:''|\"\")", r"\1为空", s)
        s = re.sub(r"([A-Za-z0-9_@.]+)\s*!=\s*(?:''|\"\")", r"\1非空", s)
        # Friendly function translations (iterative inside-out for nested calls)
        for _ in range(3):
            s2 = re.sub(r"\blength\(([^()]+)\)", r"\1长度", s)
            s2 = re.sub(r"\bnumber\(([^()]+)\)", r"\1数值", s2)
            s2 = re.sub(r"\blower\(([^()]+)\)", r"\1小写", s2)
            s2 = re.sub(r"\bupper\(([^()]+)\)", r"\1大写", s2)
            s2 = re.sub(r"\btrim\(([^()]+)\)", r"\1去空格", s2)
            s2 = re.sub(r"\bcontains\(([^(),]+),\s*([^()]+)\)", r"\1含\2", s2)
            s2 = re.sub(r"\bstartsWith\(([^(),]+),\s*([^()]+)\)", r"\1开头为\2", s2)
            s2 = re.sub(r"\bendsWith\(([^(),]+),\s*([^()]+)\)", r"\1结尾为\2", s2)
            if s2 == s:
                break
            s = s2
        s = re.sub(r"\s*&&\s*", " 且 ", s)
        s = re.sub(r"\s*\|\|\s*", " 或 ", s)
        s = re.sub(r"\s*<=\s*", " ≤ ", s)
        s = re.sub(r"\s*>=\s*", " ≥ ", s)
        s = re.sub(r"\s*!=\s*", " ≠ ", s)
        s = re.sub(r"\s*==\s*", " = ", s)
        s = re.sub(r"\s+", " ", s).strip()
        return s

    @staticmethod
    def _summarize_first_action(actions):
        if not isinstance(actions, list) or not actions:
            return ""
        # Inspect set literals & common calculator/timer/form outcomes across first few actions
        for act in actions[:4]:
            if not isinstance(act, dict):
                continue
            if "set" in act and isinstance(act["set"], dict):
                smap = act["set"]
                val_entry = str(smap.get("$entry", ""))
                if ".slice(" in val_entry and "-1" in val_entry:
                    return "删除末位"
                if "concat(" in val_entry and ("'.'" in val_entry or '"."' in val_entry):
                    return "追加小数点"
                if "concat(" in val_entry and "$digit" in val_entry:
                    return "拼接数字"
                if smap.get("$entry") == "0.":
                    return "输入 0."
                if smap.get("$failed") == 1 or "不能除以零" in val_entry:
                    return "除零报错"
                if "$remain" in smap and "时间到" in str(smap.get("$remain")):
                    return "到期「时间到！」"
                if "$days" in smap and "floor" in str(smap.get("$days")):
                    return "更新天时分秒"
                if "$pending" in smap and smap.get("$pending") == "":
                    return "清空运算符"
        first = actions[0]
        if not isinstance(first, dict):
            return ""
        atype = first.get("type")
        if atype == "set-panel-state":
            return f"切换状态→{first.get('state') or first.get('mode') or ''}".rstrip("→")
        if atype in ("show", "hide"):
            tgt = first.get("target")
            tname = tgt.get("ref") if isinstance(tgt, dict) else str(tgt or "")
            return f"{'显示' if atype == 'show' else '隐藏'}{tname}".strip()
        if atype == "raise-event":
            tgt = first.get("target")
            tname = tgt.get("ref") if isinstance(tgt, dict) else str(tgt or "")
            return f"触发{tname}" if tname else ""
        if "set" in first and isinstance(first["set"], dict) and first["set"]:
            k0, v0 = next(iter(first["set"].items()))
            kclean = k0.lstrip("$@")
            if v0 == "0" or v0 == 0:
                if kclean in ("entry", "ticks", "days"):
                    return f"{kclean}归零"
            return f"更新{kclean}"
        return ""

    @classmethod
    def _case_title(cls, when_expr, actions, *, is_else=False, explicit_label=None):
        if explicit_label and isinstance(explicit_label, str) and explicit_label.strip():
            return explicit_label.strip()
        summary = cls._summarize_first_action(actions)
        if is_else:
            return f"否则 · {summary}" if summary else "否则"
        if isinstance(when_expr, str):
            clean = cls._humanize_when_expr(when_expr)
            title = f"若 {clean} · {summary}" if (summary and len(clean) + len(summary) <= 36) else (f"若 {clean}" if clean else "满足条件")
            return title if len(title) <= 44 else (title[:41] + "…")
        return f"条件 · {summary}" if summary else "满足条件"

    def block(self, statements, source, following=(), stack=(), in_repeat=False, depth=0, task=None):
        if depth >= 24:
            fail("E_PROGRAM_DEPTH", source, "Program nesting exceeds 24 levels")
        if not isinstance(statements, list) or not statements:
            fail("E_PROGRAM_BLOCK", source, "Expected a nonempty array of actions")
        self.statement_count += len(statements)
        if self.statement_count > 4096:
            fail("E_PROGRAM_SIZE", source, "Program expands beyond 4096 statements")
        actions = list(following)
        for index in range(len(statements) - 1, -1, -1):
            step = statements[index]
            at = ptr(source, index)
            if not isinstance(step, dict):
                fail("E_PROGRAM_ACTION", at, "Expected an RP/1 action object or an if, repeat, or call block")
            async_following = task is not None and bool(actions) and _uses_wait(actions, self.routines)
            if "call" in step:
                fields(step, {"call"}, at)
                name = step["call"]
                if not isinstance(name, str) or name not in self.routines:
                    fail("E_PROGRAM_ROUTINE", ptr(at, "call"), f"Unknown routine {name!r}")
                if name in stack:
                    fail("E_PROGRAM_RECURSION", ptr(at, "call"), "Routine cycle: " + " → ".join((*stack, name)))
                origin = self.routine_paths[name]
                routine_uses_wait = _uses_wait(self.routines[name], self.routines)
                routine_body = (_localize(self.raw_routines[name], task.names, self.target_names)
                                if task else self.routines[name])
                if task is not None and routine_uses_wait:
                    # Wait-suspending call inside an async task must park/resume in this task's state machine.
                    actions = self.block(routine_body, origin, actions, (*stack, name), in_repeat, depth + 1, task)
                elif task is not None and self._uses_task_locals(name, task):
                    # Routine reads/writes task-scoped locals (e.g. $channel/$left/$deadline), so specialize inside this task.
                    inline_acts = self.block(routine_body, origin, (), (*stack, name), False, depth + 1, task)
                    actions = [*inline_acts, *actions]
                elif routine_uses_wait:
                    # Async routines cannot resume the caller's synchronous continuation via Raise Event;
                    # bind any post-call tail directly into the async routine's exit continuation.
                    if self.call_counts.get(name, 0) <= 1 and not in_repeat:
                        actions = self.block(routine_body, origin, actions, (*stack, name), False, depth + 1, None)
                    else:
                        tail_key = json.dumps(actions, sort_keys=True, ensure_ascii=False)
                        key = ("async", name, tail_key)
                        if key not in self.routine_entries:
                            hid = self._alloc_handler_id(f"sub_{name}")
                            label = self.semantic_routine_label(name)
                            body = self.block(routine_body, origin, actions, (*stack, name), in_repeat, depth + 1, None)
                            routine = self.reserve_callback(origin, name=hid, label=label)
                            routine["on"] = {"click": body}
                            self.routine_entries[key] = routine
                        actions = [self.jump(self.routine_entries[key])]
                elif self.call_counts.get(name, 0) <= 1 and not in_repeat:
                    # Single-caller synchronous routine inlines directly on the caller without helper bloat.
                    inline_acts = self.block(routine_body, origin, (), (*stack, name), False, depth + 1, None)
                    actions = [*inline_acts, *actions]
                else:
                    key = (None, name)
                    if key not in self.routine_entries:
                        hid = self._alloc_handler_id(f"sub_{name}")
                        label = self.semantic_routine_label(name)
                        body = self.block(routine_body, origin, (), (*stack, name), in_repeat, depth + 1, None)
                        routine = self.reserve_callback(origin, name=hid, label=label)
                        routine["on"] = {"click": body}
                        self.routine_entries[key] = routine
                    actions = [self.jump(self.routine_entries[key]), *actions]
            elif "if" in step:
                fields(step, {"if", "then", "else", "label", "elseLabel"}, at)
                branch_uses_wait = task is not None and (_uses_wait(step.get("then"), self.routines) or _uses_wait(step.get("else"), self.routines) or async_following)
                if_lbl = step.get("label")
                else_lbl = step.get("elseLabel")
                if branch_uses_wait:
                    next_block = self.continuation(actions, at, label="分支后续") if actions else []
                    yes = self.block(step.get("then"), ptr(at, "then"), next_block, stack, in_repeat, depth + 1, task)
                    no = self.block(step["else"], ptr(at, "else"), next_block, stack, in_repeat, depth + 1, task) if "else" in step else next_block
                    cases = [{"when": step["if"], "_program_case": self._case_title(step["if"], yes, explicit_label=if_lbl), "actions": yes}]
                    if no:
                        cases.append({"else": True, "_program_case": self._case_title(step["if"], no, is_else=True, explicit_label=else_lbl), "actions": no})
                    actions = [{"cases": cases}]
                else:
                    yes = self.block(step.get("then"), ptr(at, "then"), (), stack, in_repeat, depth + 1, None)
                    no = self.block(step["else"], ptr(at, "else"), (), stack, in_repeat, depth + 1, None) if "else" in step else None
                    cases = [{"when": step["if"], "_program_case": self._case_title(step["if"], yes, explicit_label=if_lbl), "actions": yes}]
                    if no:
                        cases.append({"else": True, "_program_case": self._case_title(step["if"], no, is_else=True, explicit_label=else_lbl), "actions": no})
                    actions = [{"cases": cases}, *actions]
            elif "match" in step:
                fields(step, {"match", "cases", "else", "caseLabels", "elseLabel"}, at)
                cases = step.get("cases")
                case_labels = step.get("caseLabels") or {}
                else_lbl = step.get("elseLabel")
                if not isinstance(step["match"], str) or not isinstance(cases, dict) or not cases:
                    fail("E_PROGRAM_MATCH", at, "Match needs a text expression and a nonempty value-to-actions map")
                branch_uses_wait = task is not None and (_uses_wait(list(cases.values()), self.routines) or _uses_wait(step.get("else"), self.routines) or async_following)
                if branch_uses_wait:
                    next_block = self.continuation(actions, at, label="匹配后续") if actions else []
                    compiled = [{"when": {"op": "==", "left": {"expr": step["match"]}, "right": {"expr": json.dumps(key, ensure_ascii=False)}},
                                 "_program_case": str(case_labels.get(key) or f"匹配 {key}"),
                                 "actions": self.block(body, ptr(ptr(at, "cases"), key), next_block, stack, in_repeat, depth + 1, task)}
                                for key, body in cases.items()]
                    fallback = self.block(step["else"], ptr(at, "else"), next_block, stack, in_repeat, depth + 1, task) if "else" in step else next_block
                    if fallback:
                        compiled.append({"else": True, "_program_case": self._case_title(None, fallback, is_else=True, explicit_label=else_lbl), "actions": fallback})
                    actions = [{"cases": compiled}]
                else:
                    compiled = [{"when": {"op": "==", "left": {"expr": step["match"]}, "right": {"expr": json.dumps(key, ensure_ascii=False)}},
                                 "_program_case": str(case_labels.get(key) or f"匹配 {key}"),
                                 "actions": self.block(body, ptr(ptr(at, "cases"), key), (), stack, in_repeat, depth + 1, None)}
                                for key, body in cases.items()]
                    if "else" in step:
                        no_match = self.block(step["else"], ptr(at, "else"), (), stack, in_repeat, depth + 1, None)
                        compiled.append({"else": True, "_program_case": self._case_title(None, no_match, is_else=True, explicit_label=else_lbl),
                                         "actions": no_match})
                    actions = [{"cases": compiled}, *actions]
            elif "repeat" in step or "while" in step:
                fields(step, {"repeat", "while", "limit", "intervalMs", "do", "then", "else"}, at)
                condition = step.get("while")
                counted = "repeat" in step
                if counted == ("while" in step):
                    fail("E_PROGRAM_LOOP", at, "Use either repeat or while")
                interval = step.get("intervalMs")
                if "intervalMs" in step and (type(interval) is not int or not 1 <= interval <= 30000):
                    fail("E_PROGRAM_INTERVAL", ptr(at, "intervalMs"), "Interval must be from 1 to 30000 milliseconds")
                limit = step.get("limit", 32)
                yielding = interval is not None or (type(limit) is int and limit > 32) or _uses_wait(step.get("do"), self.routines)
                maximum = 1024 if yielding else 32
                if type(limit) is not int or not 1 <= limit <= maximum:
                    fail("E_PROGRAM_LOOP_LIMIT", ptr(at, "limit"), f"Loop limit must be an integer from 1 to {maximum}")
                self.loops += 1
                loop_idx = self.loops
                self.async_loops += int(yielding)
                counter = self.counter(at, limit, loop_idx)
                loop_id = self._alloc_handler_id(f"loop_{loop_idx}")
                loop_label = f"定时循环_{loop_idx}" if interval else f"循环处理_{loop_idx}"
                loop = self.reserve_callback(at, name=loop_id, label=loop_label)
                repeat_jump = [self.jump(loop)]
                body = self.block(step.get("do"), ptr(at, "do"), repeat_jump, stack, not yielding, depth + 1, task)
                iteration = [{"set": {f"${counter}": f"=${counter} - 1"}}]
                if yielding:
                    if not task:
                        body = [{"type": "wait", "ms": interval or 0}, *body]
                    elif interval is not None or limit > 32:
                        body = self.suspend(task, interval or 0, body, at)
                iteration.extend(body)
                tail_continuation = actions if yielding else []
                finished = self.block(step["then"], ptr(at, "then"), tail_continuation, stack, in_repeat, depth + 1, task) if "then" in step else tail_continuation
                failed = self.block(step["else"], ptr(at, "else"), tail_continuation, stack, in_repeat, depth + 1, task) if "else" in step else tail_continuation
                if counted:
                    cases = [{"when": f"${counter} > 0", "_program_case": "执行循环体", "actions": iteration}]
                    if finished:
                        cases.append({"else": True, "_program_case": "循环结束", "actions": finished})
                    gate_cases = [{"when": f"${counter} >= 0 && ${counter} <= {limit} && number(fixed(${counter}, 0)) == ${counter}",
                                   "_program_case": "启动计数循环", "actions": repeat_jump}]
                    if failed:
                        gate_cases.append({"else": True, "_program_case": "循环次数越界", "actions": failed})
                    loop["on"] = {"click": {"cases": cases}}
                    actions = [{"set": {f"${counter}": step["repeat"]}}, {"cases": gate_cases}, *( [] if yielding else actions )]
                else:
                    cases = [{"when": _both(f"${counter} > 0", condition), "_program_case": "满足条件继续循环", "actions": iteration}]
                    if failed:
                        cases.append({"when": condition, "_program_case": "达到循环上限", "actions": failed})
                    elif finished:
                        cases.append({"when": {"fn": "not", "args": [_expr(condition)]}, "_program_case": "循环结束", "actions": finished})
                    if failed and finished:
                        cases.append({"else": True, "_program_case": "循环结束", "actions": finished})
                    loop["on"] = {"click": {"cases": cases}}
                    actions = [{"set": {f"${counter}": limit}}, self.jump(loop), *( [] if yielding else actions )]
            elif "start" in step or "cancel" in step:
                command = "start" if "start" in step else "cancel"
                fields(step, {"start", "with"} if command == "start" else {"cancel"}, at)
                name = step[command]
                if task:
                    fail("E_PROGRAM_TASK_SCOPE", at, "Start and cancel tasks in page event handlers")
                if not isinstance(name, str) or name not in self.tasks:
                    fail("E_PROGRAM_TASK", ptr(at, command), f"Unknown task {name!r}")
                flow = self.tasks[name]
                if command == "start":
                    actions.insert(0, self.start_task(flow, step.get("with", {}), at))
                else:
                    actions.insert(0, {"set": {f"${flow.resume}": 0}})
            elif task and ("wait" in step or step.get("type") == "wait"):
                fields(step, {"wait"} if "wait" in step else {"type", "ms"}, at)
                ms = step.get("wait", step.get("ms"))
                if type(ms) is not int or not 0 <= ms <= 2147483647:
                    fail("E_PROGRAM_TASK_WAIT", at, "Wait must be a nonnegative integer in milliseconds")
                actions = self.suspend(task, ms, actions, at)
            else:
                if in_repeat and ("wait" in step or step.get("type") in {"wait", "raise-event"}):
                    fail("E_PROGRAM_LOOP_ACTION", at, "Repeat bodies must complete synchronously")
                actions.insert(0, step)
        return actions

    def bind(self, target, event, statements, source):
        native = EVENTS.get(event, event) if isinstance(event, str) else None
        if native not in EVENTS.values():
            fail("E_PROGRAM_EVENT", source, f"Unknown event {event!r}")
        target = self.target_names.get(target, target)
        if target == "$page":
            node = self.page
        else:
            found = self.widgets.get(target, [])
            if len(found) != 1:
                fail("E_PROGRAM_TARGET", source, f"Target {target!r} matches {len(found)} widgets on this page")
            node = found[0]
        declarations = node.setdefault("on", {})
        if any(EVENTS.get(key, key) == native for key in declarations):
            fail("E_PROGRAM_EVENT", source, f"{event!r} already exists on {target!r}")
        if self.busy and (not self.tasks or _uses_wait(statements, self.routines)):
            lock = {"set": {f"${self.busy}": 1}}
            release = {"set": {f"${self.busy}": 0}}
            body = self.block(statements, source, [release])
            declarations[event] = {"cases": [{"when": f"${self.busy} == 0", "_program_case": "防重入执行", "actions": [lock, *body]}]}
        else:
            declarations[event] = self.block(statements, source)
        self.entries.append((declarations, event))
        self.triggers.append({"widget": target, "event": native, "sourcePointer": source})

    def reset_on_load(self, slots):
        declarations = self.page.setdefault("on", {})
        # Existing source load handlers may declare the canonical event or its
        # normal RP/1 shorthand. The reset precedes both, including conditional cases.
        load = next((key for key in declarations if EVENTS.get(key, key) == "OnLoad"), "load")
        payload = declarations.get(load)
        if payload is None:
            payload = self.page.pop("onLoad", [])
        reset = {"_program_case": RESET_CASE_TITLE, "actions": [{"set": {f"${slot}": 0 for slot in slots}}]}
        if isinstance(payload, dict) and "cases" in payload:
            declarations[load] = {"_program_groups": True, "cases": [reset, *payload["cases"]]}
        elif payload:
            declarations[load] = {"cases": [{**reset,
                "actions": [*reset["actions"], *(payload if isinstance(payload, list) else [payload])]}]}
        else:
            declarations[load] = {"cases": [reset]}
            self.triggers.append({"widget": "$page", "event": "OnLoad", "sourcePointer": self.path, "resetOnly": True})

    def optimize(self):
        """Inline single-use trivial callbacks and retain clean per-routine/loop/task handlers."""
        original = len(self.nodes)

        def target(action):
            if not isinstance(action, dict):
                return None
            ref = action.get("target")
            if action.get("type") == "raise-event" and isinstance(ref, dict):
                return ref.get("ref")
            return None

        def inline_in_seq(seq, seen=()):
            out = []
            for action in seq:
                if isinstance(action, dict) and "cases" in action:
                    out.append({
                        **action,
                        "cases": [{**c, "actions": inline_in_seq(c["actions"], seen)} for c in action["cases"]],
                    })
                    continue
                name = target(action)
                hook = self.nodes.get(name, {}).get("on", {}).get("click") if name else None
                if name and name not in seen and isinstance(hook, list) and len(hook) <= 4 and all(target(a) != name for a in hook):
                    if sum(1 for a in self._iter_all_refs() if a == name) <= 1:
                        out.extend(inline_in_seq(hook, (*seen, name)))
                        continue
                out.append(action)
            return out

        def rewrite_payload(payload):
            if isinstance(payload, list):
                return inline_in_seq(payload)
            return {**payload, "cases": [{**case, "actions": inline_in_seq(case["actions"])} for case in payload["cases"]]}

        self._cached_refs = None
        for declarations, event in self.entries:
            declarations[event] = rewrite_payload(declarations[event])
        for widget in self.nodes.values():
            if "on" in widget and "click" in widget["on"]:
                widget["on"]["click"] = rewrite_payload(widget["on"]["click"])

        def actions_of(payload):
            items = payload if isinstance(payload, list) else [action for case in payload["cases"] for action in case["actions"]]
            for item in items:
                if isinstance(item, dict) and "cases" in item:
                    yield from actions_of(item)
                else:
                    yield item

        pending = [target(a) for declarations, event in self.entries for a in actions_of(declarations[event]) if target(a)]
        live = set()
        while pending:
            name = pending.pop()
            if name in self.nodes and name not in live:
                live.add(name)
                for a in actions_of(self.nodes[name]["on"]["click"]):
                    t = target(a)
                    if t:
                        pending.append(t)

        self.root["children"] = [
            child for child in self.root["children"]
            if child.get("id") not in self.nodes or child.get("id") in live
        ]
        self.callbacks = {name: meta for name, meta in self.callbacks.items() if name in live}
        self.nodes = {name: node for name, node in self.nodes.items() if name in live}
        for name, meta in self.callbacks.items():
            payload = self.nodes[name]["on"]["click"]
            count = 1 if isinstance(payload, list) else len(payload.get("cases", []))
            meta.setdefault("casePointers", [meta["sourcePointer"]] * count)
        return original

    def _iter_all_refs(self):
        def walk(val):
            if isinstance(val, list):
                for item in val:
                    yield from walk(item)
            elif isinstance(val, dict):
                if val.get("type") == "raise-event" and isinstance(val.get("target"), dict) and "ref" in val["target"]:
                    yield val["target"]["ref"]
                for k, v in val.items():
                    if k != "target":
                        yield from walk(v)
        for declarations, event in self.entries:
            yield from walk(declarations[event])
        for widget in self.nodes.values():
            if "on" in widget and "click" in widget["on"]:
                yield from walk(widget["on"]["click"])

    def compile(self):
        bindings = self.program.get("on", {})
        if not isinstance(bindings, dict):
            fail("E_PROGRAM_EVENT", ptr(self.path, "on"), "Expected a map of widgets and their events")
        for target, events in bindings.items():
            source = ptr(ptr(self.path, "on"), target)
            if not isinstance(events, dict) or not events:
                fail("E_PROGRAM_EVENT", source, "Expected a nonempty event map")
            for event, block in events.items():
                self.bind(target, event, block, ptr(source, event))
        groups = self.program.get("bind", [])
        if not isinstance(groups, list):
            fail("E_PROGRAM_BIND", ptr(self.path, "bind"), "Expected a list of parameterized event bindings")
        for index, group in enumerate(groups):
            at = ptr(ptr(self.path, "bind"), index)
            fields(group, {"targets", "variable", "event", "call"}, at)
            targets = group.get("targets")
            variable = group.get("variable")
            if not isinstance(targets, dict) or not targets or not isinstance(variable, str) or not variable.startswith("$"):
                fail("E_PROGRAM_BIND", at, "Provide a widget-to-value map and a $variable")
            for target, value in targets.items():
                self.bind(target, group.get("event", "click"), [{"set": {variable: value}}, {"call": group.get("call")}],
                          ptr(ptr(at, "targets"), target))
        if not self.triggers:
            fail("E_PROGRAM_EVENT", self.path, "The program needs at least one event binding")
        for task in self.tasks.values():
            if task.entry is not None:
                self._finalize_task_widget(task)
        original_callbacks = self.optimize()
        active_tasks = {name: task for name, task in self.tasks.items() if task.entry is not None}
        reset_slots = [self.busy] if self.busy else []
        for task in active_tasks.values():
            reset_slots.extend([s for s in (task.resume, task.wake_signal, *(pending for pending in task.wakes.values())) if s])
        if reset_slots:
            self.reset_on_load(reset_slots)
        return self.spec, {"page": self.page["id"], "triggers": self.triggers, "callbacks": self.callbacks,
                           "loopCount": self.loops, "asyncLoopCount": self.async_loops, "reentry": "skip-while-active" if self.busy else None,
                           "unoptimizedCallbackCount": original_callbacks, "counters": self.variables,
                           "generatedVariables": self.generated_variables, "resetSlots": reset_slots, "routines": list(self.routines),
                           "tasks": [{"name": name, "policy": task.policy} for name, task in active_tasks.items()]}
