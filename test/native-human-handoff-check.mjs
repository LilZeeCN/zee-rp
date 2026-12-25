import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { generatePrototype } from '../scripts/mcp-tools.mjs';
import { readRp } from '../scripts/rp-read.mjs';
import { nativeCheck } from '../scripts/native-check.mjs';
import { verifyOfficialPreview } from '../scripts/authoring-workflow.mjs';

const demo = () => JSON.parse(readFileSync(new URL('../examples/handoff/refund-request.json', import.meta.url)));
const submit = spec => spec.pages[0].root.children.find(node => node.id === 'submit');
const originalMessage = '请先填写退款原因，再提交。';

async function replay(rp, work, buttonText, proof) {
  const result = await verifyOfficialPreview({ rp, cwd: work, engine: 'official', page: '01 申请退款', proofDirectory: proof ?? false,
    steps: [
      { action: 'expect', target: '提交退款按钮', expect: { text: buttonText } },
      { action: 'click', target: '提交退款按钮' },
      { action: 'expect', expect: { page: '01 申请退款' } },
      { action: 'expect', target: '退款提示', expect: { text: originalMessage } },
      { action: 'fill', target: '退款原因输入框', value: '商品损坏' },
      { action: 'click', target: '提交退款按钮' },
      { action: 'expect', expect: { page: '02 退款已受理' } },
      { action: 'click', target: '返回申请按钮' },
      { action: 'expect', expect: { page: '01 申请退款' } },
    ] });
  assert.equal(result.status, 'completed', JSON.stringify(result.failedSteps ?? result.diagnostics ?? result));
  assert.equal(result.passed, 9);
  return result;
}

test('from blank: names and literal Case titles are stored on native Axure objects', async t => {
  const work = mkdtempSync(join(tmpdir(), 'zee-human-handoff-'));
  try {
    const rp = join(work, 'refund.rp');
    const spec = demo();
    // Looks like a logical reference, but an author-supplied label is not a template.
    const literal = '核对 @reason（保留原话）';
    submit(spec).on.click.cases[0].label = literal;
    const source = join(work, 'source.json');
    writeFileSync(source, JSON.stringify(spec));
    const built = generatePrototype({ source, output: rp, cwd: work });
    assert.equal(built.status, 'completed', JSON.stringify(built.diagnostics ?? built));
    const model = readRp(readFileSync(rp), { includeUsage: true });
    assert.equal(model.counts.pages, 2);
    const widgets = model.pages.find(p => p.name === '01 申请退款').widgets;
    assert.equal(widgets.find(w => w.name === '退款原因输入框').type, 'TextBox');
    const cases = widgets.find(w => w.name === '提交退款按钮').interactions.find(e => e.event === 'OnClick').cases;
    assert.deepEqual(cases.map(c => c.description), [literal, '退款原因已填：打开受理页']);
    assert.deepEqual(cases.map(c => c.actions.length), [1, 1]);
    assert.equal(cases[0].hasCondition, true);
    assert.equal(cases[0].usage?.expressions?.length ?? 0, 0, 'A simple condition must not appear as an LVAR formula');
    assert.match(cases[0].actions[0].human, /退款提示/);
    assert.match(cases[1].actions[0].human, /02 退款已受理/);
    assert.equal(model.counts.danglingRefs, 0);
    assert.equal(model.counts.problems, 0);
    if (process.env.ZEE_VERIFY_HANDOFF_OFFICIAL === '1') {
      assert.equal((await nativeCheck(rp, { compile: true })).status, 'accepted');
      await replay(rp, work, '提交退款');
    } else t.diagnostic('Set ZEE_VERIFY_HANDOFF_OFFICIAL=1 for Axure official-browser checks');
  } finally { rmSync(work, { recursive: true, force: true }); }
});

const dir = process.env.ZEE_HANDOFF_PROOF;
if (dir) {
  test('standalone generated RP and editor-saved copy run the intended native actions', async () => {
    for (const [rp, buttonText, proof] of [
      ['退款申请.rp', '提交退款', 'generated-playback'],
      ['退款申请-人工改稿.rp', '确认退款', 'edited-replay'],
    ].slice(0, process.env.ZEE_HANDOFF_ORIGINAL_ONLY === '1' ? 1 : 2)) {
      const result = await replay(join(dir, rp), dir, buttonText, join(dir, proof));
      writeFileSync(join(dir, proof + '.json'), JSON.stringify(result, null, 2) + '\n');
    }
  });
}

test('strict RP9 events preserve deliberate labels, including template-like ones, and omit only unconditional defaults',t=>{
  const cwd=mkdtempSync(join(tmpdir(),'zee-case-titles-'));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const actions=[{type:'set-text',target:'status',text:'已核对'}];
  const button=(id,y,click)=>({type:'button',id,x:18,y,w:150,h:36,text:id,on:{click}});
  const cases=[{label:'已经填写',when:'=@reason.text != ""',actions},{label:'需要补充',else:true,actions}];
  const page={id:'work',name:'申请',canvasRoot:true,anonymousStatic:true,canvas:{w:390,h:600},
    on:{load:actions},root:{type:'box',id:'root',layout:'stack',w:390,h:600,children:[
      {type:'input',id:'reason',x:18,y:12,w:260,h:40,on:{change:actions}},
      {type:'label',id:'status',x:18,y:70,w:200,h:32,text:'等待核对'},
      button('save',110,actions),button('open',160,{cases:[{actions}]}),
      button('review',210,{cases:[{label:'点击 btn-review',actions}]}),
      button('check',260,{cases}),button('conditional',310,{cases:[{when:cases[0].when,actions}]})
    ]}};
  const build=name=>{
    const source=join(cwd,name+'.json'),output=join(cwd,name+'.rp');
    writeFileSync(source,JSON.stringify({language:'rp/1',target:9,pages:[page]}));
    return generatePrototype({cwd,source,output,nativeHandoff:'strict',compact:false});
  };
  const built=build('clean');assert.equal(built.status,'completed',JSON.stringify(built.diagnostics));
  assert.equal(built.editorHandoff.status,'passed');
  const native=readRp(readFileSync(built.output),{full:true}).pages[0];
  const byId=id=>native.widgets.find(w=>w.name.endsWith('-'+id)).interactions[0];
  assert.equal(native.interactions[0].cases[0].description,'');
  assert.equal(byId('reason').event,'OnTextChange');
  for(const id of ['reason','save','open'])assert.equal(byId(id).cases[0].description,'');
  assert.equal(byId('review').cases[0].description,'点击 btn-review');
  assert(byId('conditional').cases[0].hasCondition);assert(byId('conditional').cases[0].description);
  assert.deepEqual(byId('check').cases.map(c=>c.description),['已经填写','需要补充']);
  for(const [id,label] of [['numbered','Case 1'],['duplicate','已经填写']]){
    cases[1].label=label;
    const bad=build(id);assert.equal(bad.status,'failed');assert(bad.diagnostics.some(d=>d.code==='E_HANDOFF_CASE_NAME'),JSON.stringify(bad.diagnostics));
  }
});
