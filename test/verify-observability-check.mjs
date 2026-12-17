import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { exportPrototype, runWorkflow, verifyOfficialPreview } from '../scripts/authoring-workflow.mjs';
import { generatePrototype, sessionTools } from '../scripts/mcp-tools.mjs';
import { nativeCheck } from '../scripts/native-check.mjs';
import { readRp } from '../scripts/rp-read.mjs';
import { findChromeExecutable, launchChrome } from '../studio/cdp.mjs';
import { fillNativeTextControl } from '../scripts/preview-runtime.mjs';

const HAS_RP9_APP = existsSync('/Applications/Axure RP 9.app');

test('verify-observability: compact 瘦身、无静默丢步、失败置顶与跨页 tab 点击不崩溃', { timeout: 90_000 }, async t => {
  try { findChromeExecutable(); } catch { return t.skip('未检测到 Chrome/Chromium'); }
  const work = mkdtempSync(join(tmpdir(), 'zee-verify-obs-'));
  try {
    const rpOut = join(work, 'multi-tab.rp');
    const rp1 = [
      'rp/1 target=9 name="VerifyObservability"',
      'page #home name="首页"',
      '  box #root1 [375x667] layout=column gap=12 padding=16',
      '    label #home_title [320x32] "首页标题"',
      '    button #home_btn [160x40] "点我"',
      '      +onClick [{"type":"set-text","target":"home_title","text":"已点击"}]',
      '    box #tab_bar [340x52] layout=row gap=8',
      '      button #tab_home [160x44] "首页Tab" goto="home"',
      '      button #tab_detail [160x44] "详情Tab" goto="detail"',
      'page #detail name="详情页"',
      '  box #root2 [375x667] layout=column gap=12 padding=16',
      '    label #detail_title [320x32] "详情页内容"',
      '    button #back_btn [160x40] "回首页" goto="home"',
    ].join('\n');

    const gen = generatePrototype({ rp1, output: rpOut, cwd: work });
    assert.equal(gen.status, 'completed', JSON.stringify(gen.diagnostics));

    // 1. compact: true strips initial.widgets and keeps payload compact
    const compactOk = await verifyOfficialPreview({
      rp: gen.output,
      source: gen.source,
      engine: 'studio-html',
      compact: true,
      cwd: work,
      steps: [
        { action: 'click', target: 'home_btn' },
        { action: 'expect', target: 'home_title', expect: { text: '已点击' } },
      ],
    }, { runWorkflow, exportHtml: exportPrototype });
    assert.equal(compactOk.status, 'completed', JSON.stringify(compactOk));
    assert.equal(compactOk.passed, 2);
    assert.equal(compactOk.initial.widgets, undefined);
    assert.ok(compactOk.initial.widgetCount >= 5);
    assert.ok(JSON.stringify(compactOk).length < 10_000);

    // 2. Unresolved target is NEVER dropped silently; failedStep & diagnostics appear FIRST
    const unresolvedFail = await verifyOfficialPreview({
      rp: gen.output,
      source: gen.source,
      engine: 'studio-html',
      compact: true,
      cwd: work,
      steps: [
        { action: 'expect', target: 'home_title', expect: { text: '首页标题' } },
        { action: 'click', target: 'missing_widget_id' },
        { action: 'expect', target: 'home_title', expect: { text: '不会执行到' } },
      ],
    }, { runWorkflow, exportHtml: exportPrototype });
    assert.equal(unresolvedFail.status, 'failed');
    assert.equal(unresolvedFail.passed, 1);
    assert.equal(unresolvedFail.failed, 2);
    assert.equal(unresolvedFail.notRun, 0);
    assert.equal(unresolvedFail.total, 3);
    assert.equal(unresolvedFail.steps.length, 3);
    assert.equal(unresolvedFail.steps[0].status, 'passed');
    assert.equal(unresolvedFail.steps[1].status, 'failed');
    assert.ok(unresolvedFail.steps[1].code);
    assert.ok(unresolvedFail.steps[1].error);
    assert.equal(unresolvedFail.failedStep.index, 1);
    assert.equal(unresolvedFail.diagnostics[0].stepIndex, 1);
    assert.ok(Array.isArray(unresolvedFail.diagnostics[0].availableTargets) && unresolvedFail.diagnostics[0].availableTargets.length > 0);
    const keys = Object.keys(unresolvedFail);
    assert.ok(keys.indexOf('diagnostics') < keys.indexOf('steps'), `Expected diagnostics before steps: ${keys.join(',')}`);
    assert.ok(keys.indexOf('failedStep') < keys.indexOf('initial'), `Expected failedStep before initial: ${keys.join(',')}`);

    // 3. Cross-page bottom tab click must survive navigation cleanly and land on detail page
    const crossPage = await verifyOfficialPreview({
      rp: gen.output,
      source: gen.source,
      engine: 'studio-html',
      compact: true,
      cwd: work,
      steps: [
        { action: 'click', target: 'tab_detail' },
        { action: 'expect', target: 'detail_title', expect: { text: '详情页内容', visible: true } },
      ],
    }, { runWorkflow, exportHtml: exportPrototype });
    assert.equal(crossPage.status, 'completed', JSON.stringify(crossPage.diagnostics));
    assert.equal(crossPage.passed, 2);
    assert.equal(crossPage.total, 2);

    if (HAS_RP9_APP) {
      const crossOfficial = await verifyOfficialPreview({
        rp: gen.output,
        source: gen.source,
        engine: 'official',
        compact: true,
        cwd: work,
        steps: [
          { action: 'click', target: 'tab_detail' },
          { action: 'expect', target: 'detail_title', expect: { text: '详情页内容', visible: true } },
        ],
      }, { runWorkflow, exportHtml: exportPrototype });
      assert.equal(crossOfficial.status, 'completed', JSON.stringify(crossOfficial.diagnostics));
      assert.equal(crossOfficial.passed, 2);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('rp/1 textarea, input multiline=true, and nested if/elif/else work end-to-end across native RP, Chrome, and decompile', { timeout: 120_000 }, async t => {
  try { findChromeExecutable(); } catch { return t.skip('未检测到 Chrome/Chromium'); }
  const work = mkdtempSync(join(tmpdir(), 'zee-rp1-textarea-nested-'));
  try {
    const rpOut = join(work, 'textarea-nested.rp');
    const rp1 = [
      'rp/1 target=9 name="TextareaAndNestedIf"',
      'var mode: number = 1',
      'var sub: number = 0',
      'page #home name="首页"',
      '  box #root [390x720] layout=column gap=12 padding=16',
      '    textarea #bio [350x96] value="" placeholder="请输入简介"',
      '      +onChange:',
      '        set bio_out = @bio',
      '        if @bio == "a":',
      '          set fill_trap = "unexpected-a"',
      '    input #notes [350x96] multiline=true value="初始多行"',
      '    label #bio_out [350x28] "等待输入"',
      '    label #fill_trap [350x28] "clean"',
      '    label #branch_out [350x28] "待判定"',
      '    button #btn_toggle_mode [160x40] "切换mode=0"',
      '      +onClick:',
      '        set $mode = 0',
      '    button #btn_eval [160x40] "执行嵌套判断"',
      '      +onClick:',
      '        if var.mode == 1',
      '          if var.sub == 1',
      '            set branch_out = "hit_m1_s1"',
      '        else',
      '          if var.sub == 1',
      '            set branch_out = "hit_m0_s1"',
      '          else',
      '            set branch_out = "hit_m0_s0"',
    ].join('\n');

    const gen = generatePrototype({ rp1, output: rpOut, cwd: work });
    assert.equal(gen.status, 'completed', JSON.stringify(gen.diagnostics));

    const summary = readRp(readFileSync(rpOut));
    const bioWidget = summary.pages[0].widgets.find(w => w.name?.includes('bio'));
    const notesWidget = summary.pages[0].widgets.find(w => w.name?.includes('notes'));
    assert.equal(bioWidget?.type, 'TextArea');
    assert.equal(notesWidget?.type, 'TextArea');

    if (HAS_RP9_APP) {
      const nc = await nativeCheck(rpOut, { version: 9, compile: true });
      assert.equal(nc.status, 'accepted', JSON.stringify(nc));
      assert.equal(nc.officialCompile?.status, 'accepted', JSON.stringify(nc));
    }

    const syncTool = sessionTools.find(tool => tool.name === 'sync_prototype');
    const decompiled = await syncTool.handler({ mode: 'decompile', rp: rpOut, outSource: join(work, 'lifted.rp1'), output: join(work, 'lifted-editable.rp'), cwd: work });
    assert.equal(decompiled.ok, true, JSON.stringify(decompiled));
    const liftedText = readFileSync(join(work, 'lifted.rp1'), 'utf8');
    assert.match(liftedText, /textarea #/);

    for (const engine of (HAS_RP9_APP ? ['studio-html', 'official'] : ['studio-html'])) {
      const verifyRes = await verifyOfficialPreview({
        rp: gen.output,
        source: gen.source,
        engine,
        compact: true,
        cwd: work,
        steps: [
          { action: 'fill', target: 'bio', value: '多行反馈文本' },
          { action: 'expect', target: 'bio_out', expect: { text: '多行反馈文本' } },
          { action: 'expect', target: 'fill_trap', expect: { text: 'clean' } },
          // mode=1, sub=0: incomplete inner if must NOT fall into outer else ("hit_m0_s0")
          { action: 'click', target: 'btn_eval' },
          { action: 'expect', target: 'branch_out', expect: { text: '待判定' } },
          // switch mode=0 -> hits outer else -> inner else ("hit_m0_s0")
          { action: 'click', target: 'btn_toggle_mode' },
          { action: 'click', target: 'btn_eval' },
          { action: 'expect', target: 'branch_out', expect: { text: 'hit_m0_s0' } },
        ],
      }, { runWorkflow, exportHtml: exportPrototype });
      assert.equal(verifyRes.status, 'completed', `${engine}: ${JSON.stringify(verifyRes.diagnostics)}`);
      assert.equal(verifyRes.passed, 8);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('rp/1 mixed imperative control flow (actions + if/else + sequential if + wait continuation) works across dual engines', { timeout: 120_000 }, async t => {
  try { findChromeExecutable(); } catch { return t.skip('未检测到 Chrome/Chromium'); }
  const work = mkdtempSync(join(tmpdir(), 'zee-rp1-mixed-flow-'));
  try {
    const rpOut = join(work, 'mixed-flow.rp');
    const rp1 = [
      'rp/1 target=9 name="MixedImperativeFlow"',
      'var n: number = 0',
      'var a: number = 2',
      'page #home name="首页"',
      '  box #root [390x720] layout=column gap=12 padding=16',
      '    label #out_n [350x28] "0"',
      '    label #out_tier [350x28] "init"',
      '    label #out_vip [350x28] "普通"',
      '    label #out_branch [350x28] "a=2"',
      '    button #btn_step [180x40] "加一分流"',
      '      +onClick:',
      '        set $n = var.n + 1',
      '        if var.n >= 2:',
      '          set out_tier = "达标"',
      '        else:',
      '          set out_tier = "未达标"',
      '        if var.n >= 3:',
      '          set out_vip = "VIP"',
      '        set out_n = "${var.n}"',
      '    button #btn_dec [180x40] "扣减外层变量"',
      '      +onClick:',
      '        if var.a > 0:',
      '          set $a = var.a - 1',
      '          if var.a == 0:',
      '            set out_branch = "归零"',
      '          else:',
      '            set out_branch = "剩余"',
      '        else:',
      '          set out_branch = "本来0"',
    ].join('\n');

    const gen = generatePrototype({ rp1, output: rpOut, cwd: work });
    assert.equal(gen.status, 'completed', JSON.stringify(gen.diagnostics));

    if (HAS_RP9_APP) {
      const nc = await nativeCheck(rpOut, { version: 9, compile: true });
      assert.equal(nc.status, 'accepted', JSON.stringify(nc));
      assert.equal(nc.officialCompile?.status, 'accepted', JSON.stringify(nc));
    }

    for (const engine of (HAS_RP9_APP ? ['studio-html', 'official'] : ['studio-html'])) {
      const verifyRes = await verifyOfficialPreview({
        rp: gen.output,
        source: gen.source,
        engine,
        compact: true,
        cwd: work,
        steps: [
          // Step 1: n=0 -> 1 (not >=2, not >=3)
          { action: 'click', target: 'btn_step' },
          { action: 'expect', target: 'out_n', expect: { text: '1' } },
          { action: 'expect', target: 'out_tier', expect: { text: '未达标' } },
          { action: 'expect', target: 'out_vip', expect: { text: '普通' } },
          // Step 2: n=1 -> 2 (>=2, not >=3)
          { action: 'click', target: 'btn_step' },
          { action: 'expect', target: 'out_n', expect: { text: '2' } },
          { action: 'expect', target: 'out_tier', expect: { text: '达标' } },
          { action: 'expect', target: 'out_vip', expect: { text: '普通' } },
          // Step 3: n=2 -> 3 (>=2 and >=3)
          { action: 'click', target: 'btn_step' },
          { action: 'expect', target: 'out_n', expect: { text: '3' } },
          { action: 'expect', target: 'out_vip', expect: { text: 'VIP' } },
          // Tier 3: a=2 -> 1 ("剩余") -> 0 ("归零") -> 0 ("本来0")
          { action: 'click', target: 'btn_dec' },
          { action: 'expect', target: 'out_branch', expect: { text: '剩余' } },
          { action: 'click', target: 'btn_dec' },
          { action: 'expect', target: 'out_branch', expect: { text: '归零' } },
          { action: 'click', target: 'btn_dec' },
          { action: 'expect', target: 'out_branch', expect: { text: '本来0' } },
        ],
      }, { runWorkflow, exportHtml: exportPrototype });
      assert.equal(verifyRes.status, 'completed', `${engine}: ${JSON.stringify(verifyRes.diagnostics)}`);
      assert.equal(verifyRes.passed, 17);
    }

    if (HAS_RP9_APP) {
      const waitOut = join(work, 'wait-cont.rp');
      const waitRp1 = [
        'rp/1 target=9 name="WaitContinuationBrowser"',
        'var ok: number = 1',
        'page #home name="首页"',
        '  box #root [390x720] layout=column gap=12 padding=16',
        '    label #status [350x28] "idle"',
        '    button #btn_async [180x40] "异步分支"',
        '      +onClick:',
        '        set status = "loading"',
        '        wait 300ms',
        '        if var.ok == 1:',
        '          set status = "done"',
        '        else:',
        '          set status = "fail"',
      ].join('\n');
      const waitGen = generatePrototype({ rp1: waitRp1, output: waitOut, cwd: work });
      assert.equal(waitGen.status, 'completed', JSON.stringify(waitGen.diagnostics));
      const waitVerify = await verifyOfficialPreview({
        rp: waitGen.output,
        source: waitGen.source,
        engine: 'official',
        compact: true,
        cwd: work,
        steps: [
          { action: 'click', target: 'btn_async' },
          { action: 'expect', target: 'status', expect: { text: 'loading' } },
          { action: 'advanceTime', ms: 350 },
          { action: 'expect', target: 'status', expect: { text: 'done' } },
        ],
      }, { runWorkflow, exportHtml: exportPrototype });
      assert.equal(waitVerify.status, 'completed', JSON.stringify(waitVerify.diagnostics));
      assert.equal(waitVerify.passed, 4);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('repeater actions follow visual rows and refresh visible and dataset aggregates in both browsers', { timeout: 90_000 }, async t => {
  try { findChromeExecutable(); } catch { return t.skip('未检测到 Chrome/Chromium'); }
  const work = mkdtempSync(join(tmpdir(), 'zee-verify-repeater-'));
  try {
    const eq = (name, value) => ({ op: '==', left: { item: name }, right: value });
    const action = (id, data) => ({
      type: 'button', id, text: id, w: 90,
      on: { click: { target: 'items', ...data } },
    });
    const total = (id, scope) => ({
      id, type: 'label', text: { fn: 'text', args: [{ variable: scope }] }, w: 110,
    });
    const spec = {
      language: 'rp/1', target: 9, name: 'Repeater replay',
      models: { Item: { id: 'id', qty: 'number' } },
      datasets: { goods: { model: 'Item', rows: ['a', 'b', 'c'].map((id, i) => ({ id, qty: i + 1 })) } },
      computed: Object.fromEntries(['visible', 'dataset'].map(scope => [scope, { dataset: 'goods', scope, op: 'sum', field: 'qty' }])),
      pages: [{
        id: 'home', canvas: { w: 480, h: 520 }, root: {
          type: 'box', id: 'root', layout: 'column', gap: 12, padding: 16, children: [
            { type: 'repeater', id: 'items', dataset: 'goods', key: 'id', rowHeight: 40, pageSize: 2, w: 300, h: 100,
              template: { type: 'label', id: 'row_label', text: '=item.id', w: 80, h: 30 } },
            total('visible_total', 'visible'), total('dataset_total', 'dataset'),
            action('sort', { type: 'data-sort', column: 'id', direction: 'descending' }),
            action('filter', { type: 'data-filter', name: 'only_c', where: eq('id', 'c') }),
            action('update', { type: 'data-update', where: eq('id', 'c'), set: { qty: 7 } }),
          ],
        },
      }],
    };
    const generated = generatePrototype({ spec, output: join(work, 'repeater.rp'), cwd: work });
    assert.equal(generated.status, 'completed', JSON.stringify(generated.diagnostics));
    const click = target => ({ action: 'click', target });
    const expectText = (target, text, rowIndex) => ({ action: 'expect', target, rowIndex, expect: { text } });
    const steps = [
      expectText('row_label', 'a', 0), expectText('visible_total', '3'), expectText('dataset_total', '6'),
      click('sort'), expectText('row_label', 'c', 0), expectText('row_label', 'b', 1), expectText('visible_total', '5'),
      click('filter'), expectText('visible_total', '3'), expectText('dataset_total', '6'),
      click('update'), expectText('visible_total', '7'), expectText('dataset_total', '10'),
    ];
    for (const engine of HAS_RP9_APP ? ['official', 'studio-html'] : ['studio-html']) {
      const verified = await verifyOfficialPreview({
        rp: generated.output, source: generated.source, engine, cwd: work, steps,
      }, { runWorkflow, exportHtml: exportPrototype });
      assert.equal(verified.passed, steps.length, JSON.stringify(verified.failedStep ?? verified.diagnostics));
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('原生文本输入事务只用可信浏览器事件，提交目标值、Unicode、清空与首次空值', { timeout: 90_000 }, async t => {
  try { findChromeExecutable(); } catch { return t.skip('未检测到 Chrome/Chromium'); }
  // Constructed browser model of the official RP9 hint lifecycle observed on this tree:
  // keydown retires an active hint, input changes the DOM, keyup commits OnTextChange,
  // and an empty value reactivates the grey hint (including on blur).
  const html = `<!doctype html><meta charset="utf-8">
    <input id="hinted" value="name@example.com" style="color:rgb(153,153,153)">
    <script>
      const input = document.getElementById('hinted');
      const HINT = 'name@example.com';
      let hinted = true;
      window.__hintState = '';
      window.__commits = [];
      window.__untrusted = [];
      input.addEventListener('keydown', () => {
        if (!hinted) return;
        input.value = '';
        hinted = false;
        input.style.color = 'rgb(17,17,17)';
        window.__hintState = '';
      });
      input.addEventListener('keyup', () => {
        window.__hintState = hinted ? '' : input.value;
        window.__commits.push(window.__hintState);
      });
      input.addEventListener('input', () => {
        // Like Axure: DOM-only edits while the hint is active never enter state.
        if (hinted) return;
        if (!input.value) {
          hinted = true;
          input.value = HINT;
          input.style.color = 'rgb(153,153,153)';
        } else {
          hinted = false;
          input.style.color = 'rgb(17,17,17)';
        }
      });
      input.addEventListener('blur', () => {
        if (!hinted && input.value === '') {
          hinted = true;
          input.value = HINT;
          input.style.color = 'rgb(153,153,153)';
        }
      });
      for (const type of ['keydown', 'keyup', 'beforeinput', 'input', 'change', 'focus', 'blur']) {
        input.addEventListener(type, event => {
          if (!event.isTrusted) window.__untrusted.push(type);
        });
      }
    </script>`;
  const browser = await launchChrome({ headless: true, width: 640, height: 360, dpr: 1 });
  try {
    const openFixture = async () => {
      const page = await browser.openPage('data:text/html;charset=utf-8,' + encodeURIComponent(html));
      const read = () => page.evaluate(`(() => {
        const el = document.getElementById('hinted');
        return { value: el.value, color: el.style.color, state: window.__hintState,
          commits: window.__commits, untrusted: window.__untrusted };
      })()`);
      return { page, read };
    };
    const first = await openFixture();
    assert.deepEqual(await first.read(), { value: 'name@example.com', color: 'rgb(153, 153, 153)', state: '', commits: [], untrusted: [] });
    await fillNativeTextControl(first.page, 'hinted', 'alice@example.com');
    assert.deepEqual(await first.read(), { value: 'alice@example.com', color: 'rgb(17, 17, 17)', state: 'alice@example.com', commits: ['alice@example.com'], untrusted: [] });
    await fillNativeTextControl(first.page, 'hinted', '张伟@例子.测试');
    assert.deepEqual(await first.read(), { value: '张伟@例子.测试', color: 'rgb(17, 17, 17)', state: '张伟@例子.测试', commits: ['alice@example.com', '张伟@例子.测试'], untrusted: [] });
    await fillNativeTextControl(first.page, 'hinted', 'abc');
    await fillNativeTextControl(first.page, 'hinted', '');
    assert.deepEqual(await first.read(), { value: 'name@example.com', color: 'rgb(153, 153, 153)', state: '', commits: ['alice@example.com', '张伟@例子.测试', 'abc', ''], untrusted: [] });

    // Clearing a pristine hint must still commit the empty value and restore the placeholder.
    const pristine = await openFixture();
    await fillNativeTextControl(pristine.page, 'hinted', '');
    assert.deepEqual(await pristine.read(), { value: 'name@example.com', color: 'rgb(153, 153, 153)', state: '', commits: [''], untrusted: [] });
    await fillNativeTextControl(pristine.page, 'hinted', '张伟@例子.测试');
    assert.deepEqual(await pristine.read(), { value: '张伟@例子.测试', color: 'rgb(17, 17, 17)', state: '张伟@例子.测试', commits: ['', '张伟@例子.测试'], untrusted: [] });
  } finally {
    await browser.close();
  }
});
