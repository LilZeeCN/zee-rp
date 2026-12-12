#!/usr/bin/env python3
"""Regression suite verifying idiomatic lowering (zero DispatchStep/交互调度/hashes) & expanded Axure native surface."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
from rp_language import compile_language, LanguageError, ReferenceRuntime
from rp_dsl import dsl_to_spec, spec_to_dsl
from rplang.native_program import lower_native_program


class IdiomaticAndNativeSuite(unittest.TestCase):
    def test_cjk_and_ui_symbol_require_real_glyphs_not_placeholders(self):
        from proto_engine.fonts import describe_unrenderable_glyphs

        missing = describe_unrenderable_glyphs("今日复习⌫\u0378", allow_fallback=True)
        self.assertEqual([glyph["codepoint"] for glyph in missing], ["U+0378"], missing)
        self.assertTrue(missing[0]["font"], missing)

    def test_idiomatic_program_lowering_eliminates_dispatcher_and_artifacts(self):
        spec = dsl_to_spec("""rp/1 target=9 name="手搓对照" domain=web theme=enterprise-light
var entry = "12"
var res = "0"
var x = 0
page #calc name="计算器" canvas=[400,600]
  box #root [400x600] layout=column gap=12 padding=16
    input #entry name="显示屏" [360x44] readOnly=true value="=$entry"
    button #d7 name="数字7" [80x44] "7"
    button #bk name="退格" [80x44] "⌫"
    button #eq name="等于" [80x44] "="
    label #out name="结果提示" [360x28] text="=$res"
""")
        program = {
            "page": "calc",
            "routines": {
                "step_only": [{"set": {"$res": "单次调用已内联"}}],
                "shared_eval": [
                    {"if": "$entry == ''", "then": [{"set": {"$entry": "0"}}]},
                    {"set": {"$res": "=$entry"}},
                ],
            },
            "on": {
                "d7": {"click": [{"call": "shared_eval"}]},
                "eq": {"click": [{"call": "shared_eval"}, {"call": "step_only"}]},
                "bk": {"click": [{"set": {"@entry": "=@entry.slice(0, -1)"}}]},
            },
        }
        lowered, report = lower_native_program(spec, program)
        self.assertEqual(len(report["callbacks"]), 1)
        self.assertFalse("交互调度" in json.dumps(lowered, ensure_ascii=False))
        _, ir = compile_language(lowered)
        serialized = json.dumps(ir, ensure_ascii=False)
        for forbidden in ("交互调度", "DispatchStep", "RP/1 click", "RP/1 value binding", "RP/1 initial hidden", "rp1_b_"):
            self.assertNotIn(forbidden, serialized)
        # No 12-hex hashes on static page widgets
        for sym in ir["symbols"]:
            self.assertNotRegex(sym["name"], r"-[0-9a-f]{12}$", sym)
        # step_only is single-caller so it gets inlined (no sub_step_only widget)
        names = {s["name"] for s in ir["symbols"]}
        self.assertFalse(any("step_only" in n for n in names))
        # shared_eval is multi-caller so it lowers to its own semantic handler widget
        self.assertTrue(any("shared_eval" in n for n in names))
        # Redundant Page OnLoad value binding is omitted when single-page variable is static initially
        page_ix = [ix for ix in ir["pages"][0]["interactions"] if ix["trigger"] == "page"]
        onload_texts = [a for ix in page_ix for ev in ix["events"] if ev["event"] == "OnLoad" for c in ev["cases"] for a in c["actions"] if a["type"] == "set-text"]
        self.assertEqual(onload_texts, [])

        rt = ReferenceRuntime((lowered, ir))
        self.assertTrue(rt.widgets[next(s["name"] for s in ir["symbols"] if s["id"] == "calc/entry")]["readOnly"])
        rt.trigger("calc/bk", "click")
        self.assertEqual(rt.snapshot()["widgets"][next(s["name"] for s in ir["symbols"] if s["id"] == "calc/entry")]["text"], "1")
        rt.trigger("calc/eq", "click")
        self.assertEqual(rt.variables["res"], "单次调用已内联")
        rt.trigger("calc/d7", "click")
        self.assertEqual(rt.variables["res"], "12")

    def test_native_build_emits_lvar_slice_readonly_and_clean_events(self):
        spec = dsl_to_spec("""rp/1 target=9 name="原生能力" domain=web theme=enterprise-light
var num = 0
var txt = "hello"
page #home name="主页" canvas=[420,640]
  box #root [420x640] layout=column gap=10 padding=16
    input #disp name="只读显示" [380x40] readOnly=true value="123"
    button #bk name="退格" [120x40] "退格"
      +onClick:
        set @disp = @disp.slice(0, -1)
    button #calc_btn name="数学日期" [120x40] "计算"
      +onClick:
        set $num = round(Math.pow(2, 3) + Math.sqrt(9) + (17 % 5))
        set $txt = concat(text(Date.UTC(2027, 0, 1) > Date.parse("2026-01-01T00:00:00Z")), "-", "abc".charAt(1))
    box #card [120x60] "卡片"
      +on.dblclick:
        rotate @card degree=45 rotateType=delta duration=0 easing=none
        set-opacity @card opacity=75 duration=0 easing=none
        bring-to-front @card
    label #lbl [380x32] "初始"
""")
        with tempfile.TemporaryDirectory() as td:
            td_path = Path(td)
            src_json = td_path / "app.json"
            src_json.write_text(json.dumps(spec, ensure_ascii=False), encoding="utf-8")
            rp_out = td_path / "app.rp"
            proc = subprocess.run(
                ["node", str(ROOT / "scripts/proto.mjs"), "generate", "--spec", str(src_json), "--out-dir", str(td_path / "build"), "--out-rp", str(rp_out)],
                check=True,
                capture_output=True,
                text=True,
            )
            gen_info = json.loads(proc.stdout)
            self.assertEqual(gen_info["rpBuilt"]["threeZeros"], {"danglingRefs": 0, "sentinelSlotsNonZero": 0, "problems": 0})
            read_proc = subprocess.run(
                ["node", "--input-type=module", "-e", "import { readFileSync } from 'node:fs'; import { readRp } from './scripts/rp-read.mjs'; console.log(JSON.stringify(readRp(readFileSync(process.argv[1]), { includeUsage: true })));", str(rp_out)],
                cwd=ROOT, check=True, capture_output=True, text=True,
            )
            rp_summary = json.loads(read_proc.stdout)
            widgets = {w["name"]: w for w in rp_summary["pages"][0]["widgets"]}
            self.assertIn("只读显示", widgets)
            self.assertTrue(widgets["只读显示"].get("readOnly"))
            bk_exprs = widgets["退格"]["interactions"][0]["cases"][0]["actions"][0]["usage"]["expressions"][0]["expression"]
            self.assertIn("LVAR1.slice(0,-1)", bk_exprs)
            self.assertNotIn("rpv", bk_exprs)
            calc_actions = widgets["数学日期"]["interactions"][0]["cases"][0]["actions"]
            calc_exprs = [e["expression"] for act in calc_actions for e in (act.get("usage") or {}).get("expressions", [])]
            self.assertTrue(any("Math.floor" in e and "Math.pow" in e and "%" in e for e in calc_exprs), calc_exprs)
            self.assertTrue(any("Date.UTC" in e and "Date.parse" in e and "charAt" in e and ".toString().toString()" not in e for e in calc_exprs), calc_exprs)
            card_name = next(n for n in widgets if "card" in n or "卡片" in n)
            self.assertEqual(widgets[card_name]["interactions"][0]["event"], "OnDoubleClick")

    def test_sto_forbidden_constructs_rejected_cleanly(self):
        for bad_expr in ("=new Date()", "='a,b'.split(',')[0]", "=String.fromCharCode(65)", "=Math.PI * 2"):
            with self.assertRaises(LanguageError) as ctx:
                compile_language(dsl_to_spec(f"""rp/1 target=9 name="t" domain=web theme=enterprise-light
page #home canvas=[360,240]
  box #root [360x240] layout=column
    label #lbl [200x30] "{bad_expr}"
"""))
            self.assertEqual(ctx.exception.diagnostic["code"], "E_EXPRESSION", bad_expr)

    def test_new_events_actions_and_dsl_roundtrip(self):
        dsl_text = """rp/1 target=9 name="动作往返" domain=web theme=enterprise-light
var angle = 0
page #home name="首页" canvas=[360,240]
  box #root [360x240] layout=column gap=8 padding=12
    box #box1 [100x40] "滑块"
      +on.keydown:
        rotate @box1 degree=15 rotateType=delta
        set-opacity @box1 opacity=60
        bring-to-front @box1
      +on.dblclick:
        send-to-back @box1
        close-current
"""
        spec = dsl_to_spec(dsl_text)
        _, ir = compile_language(spec)
        rt = ReferenceRuntime(spec)
        rt.trigger("home/box1", "keydown")
        bname = next(s["name"] for s in ir["symbols"] if s["id"] == "home/box1")
        self.assertEqual(rt.widgets[bname]["rotation"], 15)
        self.assertEqual(rt.widgets[bname]["opacity"], 60.0)
        self.assertEqual(rt.widgets[bname]["zOrder"], "front")
        rt.trigger("home/box1", "dblclick")
        self.assertEqual(rt.widgets[bname]["zOrder"], "back")
        self.assertTrue(rt.closed)
        round_spec = dsl_to_spec(spec_to_dsl(spec))
        self.assertEqual(compile_language(spec)[1]["semanticHash"], compile_language(round_spec)[1]["semanticHash"])

    def test_reserved_global_names_branch_elimination_and_clean_readback(self):
        spec = dsl_to_spec("""rp/1 target=9 name="保留字与分支消除" domain=mobile theme=mobile-hifi
var hours: number = 0
var minutes: number = 5
var day: number = 12
var entry: text = "0"
var value: number = 0
var fresh: number = 1
var pending: text = ""
var failed: number = 0
var digit: text = ""
var operator: text = ""
var hint: text = "就绪"
var summary: text = ""
page #calc name="智能测试页" canvas=[390,700]
  box #root name="测试根容器" [390x700] layout=column gap=10 padding=16
    input #entry name="显示屏" [320x44] readOnly=true value="=$entry"
    button #bk name="退格键" [120x40] "⌫"
    button #eq name="等于键" [120x40] "="
    button #plus name="加号" [80x40] "+"
    button #d5 name="数字5" [80x40] "5"
    button #tick name="计时更新" [160x40] "刷新时间"
      +onClick:
        set $hours = 3
        set $minutes = 25
        set $day = 7
        set $summary = concat(text($day), "天", text($hours), "小时", text($minutes), "分")
    label #hour_lbl name="小时读数" [160x32] "=$hours"
    label #sum_lbl name="汇总读数" [320x32] "=$summary"
    label #hint_lbl name="提示语" [320x28] "=$hint"
    label #fix_lbl name="小数格式" [200x28] "=(3.14159).toFixed(2)"
""")
        program = {
            "page": "calc",
            "routineLabels": {"push": "处理数字输入", "evaluate": "执行四则求值", "operate": "处理运算符", "equals": "触发等号结算"},
            "routines": {
                "push": [
                    {"if": "$failed == 1", "then": [{"set": {"$failed": 0, "$entry": "0", "$fresh": 1}}]},
                    {"if": "$fresh == 0 && length($entry) >= 15", "then": [{"set": {"$hint": "过长"}}],
                     "else": [
                         {"if": "$fresh == 1", "then": [{"set": {"$entry": "=$digit", "$fresh": 0}}],
                          "else": [{"set": {"$entry": "=concat($entry, $digit)"}}]},
                         {"set": {"$hint": "正常"}},
                     ]},
                ],
                "evaluate": [
                    {"if": "$pending == '÷' && number($entry) == 0",
                     "then": [{"set": {"$failed": 1, "$fresh": 1, "$pending": "", "$entry": "错误"}}],
                     "else": [
                         {"if": "$pending == ''", "then": [{"set": {"$value": "=number($entry)"}}],
                          "else": [{"match": "$pending", "cases": {
                              "+": [{"set": {"$value": "=$value + number($entry)"}}],
                              "÷": [{"set": {"$value": "=$value / number($entry)"}}],
                          }}]},
                         {"set": {"$value": "=number(fixed($value, 4))"}},
                         {"if": "$pending == ''", "then": [{"set": {"$hint": "初值"}}], "else": [{"set": {"$hint": "完成"}}]},
                         {"set": {"$entry": "=text($value)", "$fresh": 1}},
                     ]},
                ],
                "operate": [
                    {"if": "$failed == 0", "then": [
                        {"if": "$fresh == 0", "then": [{"call": "evaluate"}]},
                        {"if": "$failed == 0", "then": [{"set": {"$pending": "=$operator", "$fresh": 1}}]},
                    ]},
                ],
                "equals": [
                    {"if": "$failed == 0 && $fresh == 0", "then": [
                        {"call": "evaluate"},
                        {"if": "$failed == 0", "then": [{"set": {"$pending": "", "$hint": "算完"}}]},
                    ]},
                ],
            },
            "on": {
                "d5": {"click": [{"set": {"$digit": "5"}}, {"call": "push"}]},
                "plus": {"click": [{"set": {"$operator": "+"}}, {"call": "operate"}]},
                "eq": {"click": [{"call": "equals"}]},
                "bk": {"click": [
                    {"if": "length(@entry) <= 1", "then": [{"set": {"$entry": "0", "$fresh": 0}}],
                     "else": [{"set": {"@entry": "=@entry.slice(0, -1)"}}, {"set": {"$entry": "=@entry", "$fresh": 0}}]},
                ]},
            },
        }
        lowered, _ = lower_native_program(spec, program)
        _, ir = compile_language(lowered)
        # equals must hoist post-call continuation cleanly with ZERO _guard or branch_flag_* compiler variables!
        var_names = sorted(ir["variables"].keys())
        self.assertFalse(any(v.startswith("branch_flag_") for v in var_names), var_names)
        guards = [v for v in var_names if v.endswith("_guard")]
        self.assertEqual(guards, [], var_names)

        rt = ReferenceRuntime((lowered, ir))
        rt.trigger("calc/d5", "click")
        rt.trigger("calc/plus", "click")
        # Pressing '=' immediately after '+' (fresh==1) must NOT wipe $pending!
        rt.trigger("calc/eq", "click")
        self.assertEqual(rt.variables["pending"], "+")
        rt.trigger("calc/d5", "click")
        rt.trigger("calc/eq", "click")
        self.assertEqual(rt.variables["entry"], "10")
        self.assertEqual(rt.variables["pending"], "")
        rt.trigger("calc/bk", "click")
        self.assertEqual(rt.variables["entry"], "1")
        rt.trigger("calc/tick", "click")
        self.assertEqual(rt.variables["hours"], 3)
        self.assertEqual(rt.variables["summary"], "7天3小时25分")

        with tempfile.TemporaryDirectory() as td:
            td_path = Path(td)
            src_json = td_path / "clean.json"
            src_json.write_text(json.dumps(lowered, ensure_ascii=False), encoding="utf-8")
            rp_out = td_path / "clean.rp"
            build = subprocess.run(
                ["node", str(ROOT / "scripts/proto.mjs"), "generate", "--spec", str(src_json), "--out-dir", str(td_path / "b"), "--out-rp", str(rp_out)],
                capture_output=True, text=True, encoding="utf-8",
            )
            self.assertEqual(build.returncode, 0, f"{build.stdout}\n{build.stderr}")
            rp_data = json.loads(subprocess.check_output(
                ["node", "--input-type=module", "-e", "import { readFileSync } from 'node:fs'; import { readRp } from './scripts/rp-read.mjs'; console.log(JSON.stringify(readRp(readFileSync(process.argv[1]), { includeUsage: true })));", str(rp_out)],
                cwd=ROOT, text=True, encoding="utf-8",
            ))
            widgets = {w["name"]: w for w in rp_data["pages"][0]["widgets"]}
            # Zero legacy frame-/bg- wrappers on semantic display nodes
            self.assertFalse(any(n.startswith(("frame-", "bg-")) for n in widgets), list(widgets.keys()))
            # Zero 条件分支 / 其他情况 / 点击 sub_* / raw AST syntax tokens in Case descriptions
            all_ix = json.dumps(rp_data["pages"][0]["widgets"], ensure_ascii=False)
            for forbidden in ("条件分支", "其他情况", "点击 sub_", "设置富文本", "全局变量 LVAR", "var.hours", "set-function"):
                self.assertNotIn(forbidden, all_ix)
            case_descs = [c.get("description", "") for w in rp_data["pages"][0]["widgets"] for ev in (w.get("interactions") or []) for c in (ev.get("cases") or [])]
            for desc in case_descs:
                for tok in ("$", "@", "length(", "contains(", "btn-"):
                    self.assertNotIn(tok, desc, f"Raw DSL token {tok!r} leaked into Case title: {desc!r}")
            # Verify context-aware dark input surface + contrast prover catches cream-on-beige vs auto-transparent on $ink
            from proto_engine.compiler import compile_spec_bundle
            dark_ok_spec = dsl_to_spec("""rp/1 target=9 name="对比度自动继承" domain=mobile theme=mobile-hifi
var n: text = "96"
page #p1 name="测试页" canvas=[402,600]
  box #root [402x600] layout=column padding=16 gap=12 fill=$bg
    box #card [fillxhug] layout=column padding=16 gap=8 fill=$ink radius=16
      input #disp name="深底显示" [318x48] readOnly=true value="=$n" color=#FFF3E6 align=right
""")
            bad_spec = dsl_to_spec("""rp/1 target=9 name="隐形低对比" domain=mobile theme=mobile-hifi
var n: text = "96"
page #p1 name="测试页" canvas=[402,600]
  box #root [402x600] layout=column padding=16 gap=12 fill=$bg
    input #bad name="隐形框" [318x48] readOnly=true value="=$n" fill=#F2E3D4 color=#FFF3E6
""")
            ok_plan = compile_spec_bundle(compile_language(dark_ok_spec)[0], str(td_path / "ok-contrast"))
            self.assertTrue(ok_plan["audit"]["structural_gates"]["no_invisible_text"], ok_plan["audit"])
            bad_plan = compile_spec_bundle(compile_language(bad_spec)[0], str(td_path / "bad-contrast"))
            self.assertFalse(bad_plan["audit"]["structural_gates"]["no_invisible_text"], bad_plan["audit"])
            self.assertGreater(bad_plan["audit"]["metrics"]["invisible_text_count"], 0)
            # Backspace displays Set Text with LVAR1.slice(0,-1) directly in human output and has only 1 SetWidgetFormText in else branch
            bk_else = widgets["退格键"]["interactions"][0]["cases"][1]["actions"]
            self.assertEqual(bk_else[0]["type"], "set-text")
            self.assertIn("LVAR1.slice(0,-1)", bk_else[0]["human"])
            self.assertEqual(sum(1 for a in bk_else if a["type"] == "set-text" and "显示屏" in a["human"]), 1)
            # Verify real Chrome + virtualClock Chrome handle declared $hours without colliding with Now.getHours()
            if (Path("/Applications/Axure RP 9.app").exists() or os.environ.get("AXURE_MCP_EXPORT_HOST") == "1"):
                verify_res = json.loads(subprocess.check_output([
                    "node", "--input-type=module", "-e",
                    "import { verifyOfficialPreview } from './scripts/authoring-workflow.mjs'; const r = await verifyOfficialPreview({ rp: process.argv[1], page: '智能测试页', virtualClock: true, proofDirectory: process.argv[2], steps: [{ action: 'click', target: '计时更新' }, { action: 'expect', target: '小时读数', expect: { text: '3' } }, { action: 'expect', target: '汇总读数', expect: { text: '7天3小时25分' } }, { action: 'expect', target: '小数格式', expect: { text: '3.14' } }] }); console.log(JSON.stringify({ passed: r.passed, total: r.total, errors: r.errors, hours: r.final?.variables?.hours }));",
                    str(rp_out), str(td_path / "proof"),
                ], cwd=ROOT, text=True))
                self.assertEqual(verify_res["passed"], verify_res["total"], verify_res)
                self.assertEqual(verify_res["errors"], [], verify_res)
                self.assertEqual(verify_res["hours"], "3")


if __name__ == "__main__":
    unittest.main(verbosity=2)
