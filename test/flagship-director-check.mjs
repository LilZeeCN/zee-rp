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
  (chapter.tiles ?? chapter.options).map(row => row.asset));

test('fresh MCP advertises the two beats and routes vague product pages and operational forms separately', async () => {
  const client = new Client({ name: 'director-check', version: '1.0.0' });
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(root, 'bin/mcp.mjs'), '--profile=author'] }));
    assert.match(client.getInstructions(), /generate_prototype\(\{brief\}\)/);
    const call = async input => (await client.callTool({ name: 'generate_prototype', arguments: input })).structuredContent;
    for (const brief of ['给我的新硬件做个产品页', '帮我设计一个原创器材品牌官网', 'A product launch for a coffee brewer']) {
      const result = await call({ brief });
      assert.equal(result.status, 'needs-storyboard');
      assert.deepEqual(result.storyboard.chapters.map(ch => ch.role), ['hero', 'bento', 'detail', 'configurator']);
      assert.equal(result.storyboard.chapters[0].asset.safeSide, 'left');
    }
    for (const brief of ['做一个产品库存后台，能筛选库存列表', '给订单审批做表单', 'Build a dashboard for approvals']) {
      assert.equal((await call({ brief })).status, 'needs-business-source');
    }
    assert.equal((await call({ director: sample() })).status, 'storyboard-valid');
  } finally { await client.close(); }
});

test('storyboard gate rejects weak narrative, captions on the wrong side, duplicate shots and invalid navigation', () => {
  const check = edit => {
    const plan = sample();
    edit(plan);
    return generatePrototype({ director: plan }).diagnostics[0];
  };
  assert.match(check(plan => plan.chapters.pop()).pointer, /chapters$/);
  assert.equal(check(plan => { plan.chapters[1].tone = plan.chapters[2].tone = 'dark'; }).code, 'E_DIRECTOR_STORYBOARD');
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
