import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { generatePrototype, sessionTools } from '../scripts/mcp-tools.mjs';
import { readRp } from '../scripts/rp-read.mjs';
import { verifyOfficialPreview } from '../scripts/authoring-workflow.mjs';
import { nativeCheck } from '../scripts/native-check.mjs';

const read = name => JSON.parse(readFileSync(new URL('../examples/bound-flows/' + name + '.json', import.meta.url)));
const click = target => ({ action: 'click', target });
const fill = (target, value) => ({ action: 'fill', target, value });
const page = page => ({ action: 'expect', expect: { page } });
const state = (variable, equals) => ({ action: 'expect', expect: { variable, equals } });
const text = (target, text) => ({ action: 'expect', target, expect: { text } });
// Handwritten expectations deliberately do not read the charts under test.
const checks = {
  quiz: [click('quiz/next'), page('01 答题'), state('QuizStage', '答题中'),
    fill('quiz/answer', '8'), click('quiz/check'), text('quiz/feedback', '再想想：6 × 2 等于多少？'),
    fill('quiz/answer', '12'), click('quiz/check'), text('quiz/feedback', '回答正确，可以继续。'),
    state('QuizStage', '待继续'), click('quiz/next'), page('02 总结'), state('QuizStage', '已完成'),
    click('done/restart'), page('01 答题'), state('QuizStage', '答题中')],
  review: [click('review/action'), text('review/feedback', '请先输入审核意见。'), state('ReviewStage', '待审核'),
    fill('review/note', '缺少日期'), click('review/action'), page('02 补资料'), state('ReviewStage', '待补资料'),
    click('revision/submit'), page('01 审核'), state('ReviewStage', '待审核'),
    fill('review/note', '同意'), click('review/action'), page('03 批准'), state('ReviewStage', '已批准'),
    click('approved/reset'), page('01 审核'), state('ReviewStage', '待审核')]
};
const original = process.env.ZEE_FLOW_EVIDENCE;
const work = original || mkdtempSync(join(tmpdir(), 'zee-flow-kernel-'));
test.after(() => { if (!original) rmSync(work, { recursive: true, force: true }); });

for (const name of ['quiz', 'review']) test(name + ' generates visible native rule branches with no external runtime', { timeout: 90000 }, async t => {
  const spec = read(name), rp = join(work, name + '.rp');
  const gen = generatePrototype({ spec, output: rp, cwd: work, noCache: true, compact: false });
  assert.equal(gen.status, 'completed', JSON.stringify(gen.diagnostics ?? gen));
  const chart = spec.statecharts[name];
  const summary = readRp(readFileSync(rp), { includeUsage: true });
  const allCases = summary.pages.flatMap(p => p.widgets.flatMap(w => (w.interactions ?? []).flatMap(e => e.cases)));
  assert.equal(allCases.length, chart.transitions.length);
  for (const edge of chart.transitions) assert.ok(allCases.find(c => c.description === edge.label), edge.label);
  for (const kase of allCases) {
    assert.equal(kase.hasCondition, true);
    assert.equal(kase.usage?.expressions?.length ?? 0, 0, 'The editor should show native condition operands for this fixture');
  }
  const ir = JSON.parse(readFileSync(gen.artifacts.ir));
  assert.equal(ir.boundFlows[name].transitions.length, chart.transitions.length);
  const automatic = ir.boundFlows[name].scenarios;
  assert.equal(automatic.filter(item => item.status === "ready-to-run").length, name === "quiz" ? 3 : 4);
  assert.equal(automatic.filter(item => item.status === "needs-effect-assertion").length, 1);
  assert.equal(gen.flowVerification.total, chart.transitions.length);
  if (process.env.ZEE_VERIFY_BOUND_OFFICIAL === '1') {
    const native = await nativeCheck(rp, { compile: true });
    assert.equal(native.status, 'accepted', JSON.stringify(native));
    const r = await verifyOfficialPreview({ rp, cwd: work, engine: 'official', steps: checks[name], proofDirectory: false });
    if (original) writeFileSync(join(work, name + '-official.json'), JSON.stringify(r, null, 2) + '\n');
    assert.equal(r.status, 'completed', JSON.stringify(r.failedSteps ?? r.diagnostics));
    assert.equal(r.passed, checks[name].length);
    t.diagnostic(r.passed + ' official browser steps');
  }
});

test('unreachable states, lost refs, competing writes, and shadowed transitions fail before publishing', () => {
  const cases = [
    ['Unreachable', spec => {
      spec.statecharts.quiz.states.push('不可达');
      spec.statecharts.quiz.bind.pages['不可达'] = 'quiz';
    }],
    ['exact page/widget', spec => { spec.statecharts.quiz.bind.events.finish = 'missing/control'; }],
    ['already has an owner', spec => {
      spec.pages[0].root.children.find(w => w.id === 'next').on = { click: [{ goto: 'done' }] };
    }],
    ['is owned by flow', spec => {
      spec.pages[0].root.children.find(w => w.id === 'question').on = {
        click: [{ type:'set-variable', variable:'QuizStage', value:'已完成' }]
      };
    }],
    ['Page link bypasses flow', spec => {
      spec.pages[0].root.children.find(w => w.id === 'question').on = { click: [{ goto: 'done' }] };
    }],
    ['shadowed', spec => { const list = spec.statecharts.quiz.transitions; [list[0], list[1]] = [list[1], list[0]]; }],
  ];
  for (const [i, [reason, corrupt]] of cases.entries()) {
    const spec = read('quiz');
    corrupt(spec);
    const gen = generatePrototype({ spec, output: join(work, 'invalid-' + i + '.rp'), cwd: work });
    assert.equal(gen.status, 'failed');
    assert.match(JSON.stringify(gen.diagnostics), new RegExp(reason));
  }
});


test('one destination edit updates 100 native links without editing 100 rules', () => {
  const spec = read('quiz');
  const chart = spec.statecharts.quiz;
  chart.states = ['答题中', '已完成'];
  chart.initial = '答题中';
  chart.bind.pages = { 答题中: 'quiz', 已完成: 'done' };
  chart.bind.events = {};
  chart.transitions = [];
  const root = spec.pages[0].root;
  root.children = [];
  for (let i = 0; i < 100; i++) {
    const id = 'choice_' + i;
    chart.bind.events[id] = 'quiz/' + id;
    chart.transitions.push({ from: '答题中', on: id, to: '已完成' });
    root.children.push({ type: 'button', id, name: '入口 ' + i, text: '入口 ' + i, w: 100, h: 24, x: (i % 4) * 105, y: Math.floor(i / 4) * 25 });
  }
  root.layout = 'stack';
  root.h = 740;
  root.padding = 0;
  spec.pages.push({ ...structuredClone(spec.pages[1]), id: 'alternative', name: '03 改版总结' });
  const make = (label, destination) => {
    chart.bind.pages['已完成'] = destination;
    const rp = join(work, label + '.rp');
    const gen = generatePrototype({ spec, output: rp, cwd: work });
    assert.equal(gen.status, 'completed', JSON.stringify(gen.diagnostics));
    return readRp(readFileSync(rp)).pages[0].widgets.flatMap(w => (w.interactions ?? [])
      .flatMap(e => e.cases.flatMap(c => c.actions.filter(a => a.className.endsWith('LinkWindowAction')))));
  };
  const old = make('stress-before', 'done');
  const edited = make('stress-after', 'alternative');
  assert.equal(old.length, 100);
  assert.equal(edited.length, 100);
  assert.ok(old.every(a => a.human.includes('02 总结')));
  assert.ok(edited.every(a => a.human.includes('03 改版总结')));
});

if (process.env.ZEE_VERIFY_BOUND_ENTRY === '1') {
  test('the existing generation endpoint auto-replays ready paths and does not claim missing effect checks', { timeout: 120_000 }, async () => {
    const tool = sessionTools.find(t => t.name === 'generate_prototype');
    const result = await tool.handler({ spec: read('quiz'), output: join(work, 'quiz-one-call.rp'), cwd: work, verify: true });
    assert.equal(result.status, 'completed', JSON.stringify(result.behaviorVerification ?? result.diagnostics));
    assert.equal(result.behaviorVerification.status, 'partial');
    assert.equal(result.behaviorVerification.passed, 3);
    assert.equal(result.behaviorVerification.total, 4);
    assert.equal(result.verification.preview, false);
    if (original) writeFileSync(join(work, 'quiz-one-call-verify.json'), JSON.stringify(result.behaviorVerification, null, 2) + '\n');
  });
}
