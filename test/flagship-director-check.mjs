import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileURLToPath } from 'node:url';
import { generatePrototype } from '../scripts/mcp-tools.mjs';
import { spawnPythonSync } from '../scripts/python.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const sample = () => JSON.parse(readFileSync(new URL('../examples/flagship-director/storyboard.json', import.meta.url)));
const assets = plan => plan.chapters.flatMap(chapter => chapter.asset ? [chapter.asset] :
  (chapter.tiles ?? chapter.options ?? []).flatMap(row => row.asset ? [row.asset] : []));

test('fresh MCP retains the explicit legacy brief option and existing director workflow', async () => {
  const client = new Client({ name: 'director-check', version: '1.0.0' });
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(root, 'bin/mcp.mjs'), '--profile=author'] }));
    // 默认引导只允许 HTML-first 流程；brief/director 仍可由内部函数显式调用，但不再对外广告。
    assert.match(client.getInstructions(), /first freely design ordinary HTML\/CSS\/SVG/);
    assert.doesNotMatch(client.getInstructions(), /generate_prototype\(\{brief\}\)/);
    const call = async input => generatePrototype(input);
    for (const brief of ['原创品牌官网', '商品库存后台', '校园活动 App']) {
      assert.equal((await call({ brief })).status, 'needs-design-decisions');
    }
    for (const brief of ['给我的新硬件做个产品页', '帮我设计一个原创器材品牌官网', 'A product launch for a coffee brewer']) {
      const result = await call({ brief, legacyBrief: true });
      assert.equal(result.status, 'needs-storyboard');
      assert.deepEqual(result.storyboard.chapters.map(ch => ch.role), ['hero', 'bento', 'detail', 'configurator']);
      assert.equal(result.storyboard.chapters[0].asset.safeSide, 'left');
    }
    const software = (await call({ brief: '给我们的 SaaS 协作工具做产品官网', legacyBrief: true })).storyboard;
    assert.equal(software.theme, 'cold-white');
    assert.equal(software.chapters[0].variant, 'centered');
    assert.equal(software.chapters[0].tone, 'light');
    assert.ok(software.chapters.some(section => section.role === 'showcase'));
    assert.ok(software.chapters.every(section => section.role !== 'configurator'));
    const editorial = (await call({ brief: '为建筑与声音艺术空间做品牌官网', legacyBrief: true })).storyboard;
    assert.equal(editorial.theme, 'editorial');
    assert.deepEqual(editorial.chapters.map(section => section.role), ['hero', 'statement', 'detail', 'detail']);
    for (const brief of ['做一个产品库存后台，能筛选库存列表', '给订单审批做表单', 'Build a dashboard for approvals']) {
      assert.equal((await call({ brief, legacyBrief: true })).status, 'needs-business-source');
    }
    assert.equal((await call({ director: sample() })).status, 'storyboard-valid');
  } finally { await client.close(); }
});

test('storyboard gate validates chapter count, theme tokens, asset geometry, duplication and navigation', () => {
  const check = edit => {
    const plan = sample();
    edit(plan);
    return generatePrototype({ director: plan }).diagnostics[0];
  };
  assert.match(check(plan => { plan.chapters.splice(2); }).pointer, /chapters$/);
  assert.match(check(plan => { plan.theme = { preset: 'deep-space', navBackground: '#00000088' }; }).pointer, /navBackground$/);
  assert.match(check(plan => { plan.chapters[0].asset.safeSide = 'right'; }).pointer, /safeSide$/);
  assert.match(check(plan => { plan.chapters[0].asset.ratio = [16, 9]; }).pointer, /ratio$/);
  assert.equal(check(plan => { assets(plan)[2].shot = assets(plan)[1].shot; }).code, 'E_DIRECTOR_ASSET_DUPLICATE');
  assert.match(check(plan => { plan.navigation[1].target = 'missing'; }).pointer, /target$/);
});

test('offline asset fallback builds native editable RP9, while renamed duplicate or blank pixels fail', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'zee-director-check-'));
  const plan = sample();
  try {
    const fixture = spawnPythonSync(['-c', [
      'from PIL import Image, ImageDraw', 'from pathlib import Path',
      'for i in range(7):',
      ' img = Image.new("RGBA", (480, 320), (0, 0, 0, 0) if i == 0 else (15+32*i, 20+22*i, 110+14*i,255))',
      ' d=ImageDraw.Draw(img)',
      ' d.ellipse((70+i*13,30,385,250-i*10), fill=(180-20*i, 70+25*i, 30+16*i,255))',
      ' d.rectangle((150-i*9,90+i*8,330,155+i*8), fill=(222,215-i*13,188,255))',
      ' img.save(f"fixture-{i}.png")',
      ' if i==1: img.convert("RGB").save("same-shot.jpg", quality=95)',
      'Image.new("RGB",(480,320),(120,120,120)).save("blank.png")',
    ].join('\n')], { cwd, encoding: 'utf8' });
    assert.equal(fixture.status, 0, fixture.stderr);
    const slots = assets(plan);
    slots.forEach((slot, i) => { slot.source = { kind: 'blender', path: 'missing.blend', scene: slot.shot, fallback: 'fixture-' + i + '.png' }; });
    const completed = generatePrototype({ director: plan, cwd, output: 'field.rp', verifyMode: 'fast' });
    assert.equal(completed.status, 'completed', JSON.stringify(completed.diagnostics));
    assert.equal(completed.counts.problems, 0);
    const report = JSON.parse(readFileSync(completed.director.manifest, 'utf8'));
    assert.equal(report.length, 7);
    assert.ok(report.every(asset => asset.provider === 'image-fallback'));
    assert.equal(report[0].mode, 'contain');
    assert.equal(report[1].mode, 'cover');
    assert.ok(report[0].subjectInFrame[0] > 0 && report[0].subjectInFrame[2] < report[0].size[0]);
    slots[2].source.fallback = 'same-shot.jpg';
    let failed = generatePrototype({ director: plan, cwd, output: 'duplicate.rp' });
    assert.equal(failed.diagnostics[0].code, 'E_DIRECTOR_ASSET_DUPLICATE');
    slots[2].source.fallback = 'blank.png';
    failed = generatePrototype({ director: plan, cwd, output: 'blank.rp' });
    assert.equal(failed.diagnostics[0].code, 'E_DIRECTOR_ASSET');
    assert.match(failed.diagnostics[0].message, /纯色/);
  } finally { rmSync(cwd, { force: true, recursive: true }); }
});

test('free chapter sequences compile to native light surfaces, links and tabs with shared crop geometry', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'zee-director-variants-'));
  try {
    const fixture = spawnPythonSync(['-c', [
      'from PIL import Image, ImageDraw',
      'for i in range(5):',
      ' img=Image.new("RGB",(565,250),(20+i*35,40+i*20,151-i*21))',
      ' d=ImageDraw.Draw(img); d.rectangle((27+i*51,81,194+i*38,174),fill=(216,200-i*22,115+i*19))',
      ' img.save(f"frame-{i}.png")',
    ].join('\n')], { cwd, encoding: 'utf8' });
    assert.equal(fixture.status, 0, fixture.stderr);
    const blurb = (id, role, values) => ({ id, role, title: id, tone: 'light', visualIntent: 'Test the RP9 composition.', ...values });
    const shot = (index, ratio, safeSide) => ({
      shot: 'shot' + index, subject: 'Scene ' + index, ratio, safeSide,
      focus: { x: .5, y: .5 }, source: { kind: 'image', path: 'frame-' + index + '.png' },
    });
    const plan = {
      version: 1, brand: 'Studio', title: 'New suite', displayFont: 'Arial',
      theme: { preset: 'cold-white', accent: '#1839BA', lightBackground: '#FDFEFF', heroTracking: -2.6 },
      navigation: [{ label: 'Stages', target: 'work' }],
      chapters: [
        blurb('intro', 'hero', { variant: 'centered', asset: shot(0, [944, 416], 'none') }),
        blurb('work', 'tabs', { options: [
          { id: 'first', label: 'First', asset: shot(1, [944, 416], 'none') },
          { id: 'second', label: 'Second', asset: shot(2, [944, 416], 'none') },
        ] }),
        blurb('features', 'bento', { variant: 'two-wide', treatment: 'surface', tiles: [
          { id: 'interface', title: 'Interface', asset: shot(3, [464, 248], 'none') },
          { id: 'copy', title: 'Pure type', body: 'No image is required.' },
        ] }),
        blurb('story', 'detail', { imageSide: 'left', spacing: 'airy', asset: shot(4, [472, 558], 'right') }),
        blurb('signal', 'metrics', { metrics: [{ value: '01', label: 'Workspace' }, { value: '03', label: 'Views' }] }),
        blurb('plans', 'tiers', { tiers: [
          { id: 'basic', title: 'Basic', items: ['Shared view'] },
          { id: 'team', title: 'Team', items: ['Multiple views'], featured: true },
        ] }),
      ],
    };
    const validate = generatePrototype({ director: plan, cwd });
    assert.equal(validate.status, 'storyboard-valid', JSON.stringify(validate.diagnostics));
    assert.deepEqual(validate.slots.map(row => row.frame), [[944, 416], [944, 416], [944, 416], [464, 248], [472, 558]]);
    const result = generatePrototype({ director: plan, cwd, output: 'suite.rp', verifyMode: 'fast' });
    assert.equal(result.status, 'completed', JSON.stringify(result.diagnostics));
    assert.equal(result.counts.problems, 0);
    const report = JSON.parse(readFileSync(result.director.manifest));
    assert.equal(report.length, 5);
    assert.deepEqual(report[3].size, [928, 496]);
    const native = JSON.parse(readFileSync(join(cwd, 'suite.assets', 'language-ir.json')));
    const ir = JSON.stringify(native);
    assert.match(ir, /#FDFEFF/);
    assert.match(ir, /#1839BA/);
    assert.match(ir, /work_views/);
    assert.doesNotMatch(ir, /configurator|interface_shade/);
    const three = structuredClone(plan);
    three.chapters = three.chapters.slice(0, 3);
    assert.equal(generatePrototype({ director: three, cwd }).status, 'storyboard-valid');
    three.chapters[0] = blurb('intro', 'statement', { align: 'left' });
    assert.equal(generatePrototype({ director: three, cwd }).status, 'storyboard-valid');
  } finally { rmSync(cwd, { force: true, recursive: true }); }
});

test('every composition variant resolves its own frame and text-safe placement', () => {
  const plan = sample();
  const hero = plan.chapters[0];
  for (const [variant, ratio, safeSide] of [
    ['split-right', [560, 520], 'right'], ['centered', [944, 416], 'none'],
    ...['left', 'right', 'top', 'bottom', 'center', 'none'].map(side => ['editorial', [1920, 820], side]),
  ]) {
    hero.variant = variant;
    Object.assign(hero.asset, { ratio, safeSide });
    const result = generatePrototype({ director: plan });
    assert.equal(result.status, 'storyboard-valid', JSON.stringify(result.diagnostics));
    assert.deepEqual(result.slots[0].frame, ratio);
  }
  const values = {
    'right-large': [[576, 484], [352, 234], [352, 234]],
    'two-wide': [[464, 360], [464, 360]],
    'three-across': [[304, 334], [304, 334], [304, 334]],
    asymmetric: [[544, 318], [384, 318], [384, 292], [544, 292]],
  };
  const bento = plan.chapters[1];
  const seed = bento.tiles[0];
  for (const [variant, frames] of Object.entries(values)) {
    bento.variant = variant;
    bento.tiles = frames.map((ratio, i) => ({...seed, id:'feature' + i, asset: {
      ...seed.asset, ratio, shot:'feature' + i, source:{kind:'image',path:'feature' + i + '.png'},
    }}));
    const result = generatePrototype({ director: plan });
    assert.equal(result.status, 'storyboard-valid', JSON.stringify(result.diagnostics));
    assert.deepEqual(result.slots.slice(1, 1 + frames.length).map(slot => slot.frame), frames);
  }
});
