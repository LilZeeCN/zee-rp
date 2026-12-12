import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getDesignGuidance } from '../studio/design-guidance.mjs';
import { benchmarkRoot, getDesignContext, verifyBenchmarkFiles } from '../studio/design-context.mjs';

const bytes = value => Buffer.byteLength(JSON.stringify(value));

test('blank and broad task categories get no implied design family', () => {
  for (const platform of ['mobile', 'web']) for (const intent of [undefined,'editorial','task','learning']) {
    const result = getDesignContext({ intent, platform, includeImages: true });
    const { guide, provenance, brief, reviewQuestions } = result.designGuidance;
    assert.equal(result.platform, platform);
    assert.equal(guide.id, 'task-first');
    assert.ok(guide.platforms.includes(platform));
    assert.equal(guide.palette, undefined);
    assert.equal(guide.typography, undefined);
    assert.deepEqual(result.designGuidance.availableGuides, []);
    assert.equal(result.reference, null);
    assert.equal(result.mcpImages, undefined);
    assert.equal(provenance.userAccepted, false);
    assert.ok(brief.content.includes('不编造'));
    assert.ok(brief.states.includes('期望'));
    assert.ok(reviewQuestions.length >= 4);
    assert.ok(bytes(result) <= 8192);
  }
});

test('known archival guide IDs can be intentionally read without offering a gallery', () => {
  const known={mobile:['field-story','learning-route','recall-focus','record-form','task-instrument'],
    web:['data-workspace','field-story','learning-route','record-form']};
  for (const [platform, ids] of Object.entries(known)) for (const id of ids) {
    const result=getDesignGuidance({platform,guideId:id}), {guide}=result;
    assert.equal(guide.id,id);
    assert.deepEqual(result.availableGuides, []);
    assert.equal(guide.explore.length, 3);
    assert.equal(new Set(guide.explore.map(direction => direction.structure)).size, 3);
    assert.ok(!Object.hasOwn(guide, 'root'));
    assert.ok(!Object.hasOwn(guide, 'commands'));
    for (const color of Object.values(guide.palette)) assert.match(color, /^#[0-9A-F]{6}$/);
  }
});

test('explicit cross-intent choices stay explicit while unsupported platforms fail with usable alternatives', () => {
  const result = getDesignGuidance({ intent: 'learning', platform: 'web', guideId: 'record-form' });
  assert.equal(result.guide.id, 'record-form');
  assert.equal(result.matchesIntent, false);
  assert.throws(() => getDesignContext({ platform: 'tablet' }), { code: 'E_DESIGN_PLATFORM' });
  assert.throws(() => getDesignContext({ intent: 'unknown' }), { code: 'E_DESIGN_INTENT' });
  assert.throws(() => getDesignContext({ platform: 'web', guideId: 'missing' }), error => error.code === 'E_DESIGN_GUIDE' && !/field-story|data-workspace|recall-focus/.test(error.message));
  assert.throws(() => getDesignContext({ platform: 'web', guideId: 'recall-focus' }), error => error.code === 'E_DESIGN_GUIDE_PLATFORM' && error.allowedPlatforms.includes('mobile'));
});

test('returned recipes and catalog entries do not share mutable state between calls', () => {
  const first = getDesignGuidance({ intent: 'learning', guideId:'recall-focus' });
  first.guide.palette.brand = 'changed';
  first.guide.composition.readingOrder.length = 0;
  first.guide.explore[0].structure = 'changed';
  first.availableGuides.push({ id:'leak' });
  const second = getDesignGuidance({ intent: 'learning', guideId:'recall-focus' });
  assert.equal(second.guide.palette.brand, '#3D4AC8');
  assert.ok(second.guide.composition.readingOrder.length);
  assert.notEqual(second.guide.explore[0].structure, 'changed');
  assert.deepEqual(second.availableGuides, []);
});

test('editorial references preserve complete metadata, exact page sources and opt-in image behavior', () => {
  const source = JSON.parse(readFileSync(join(benchmarkRoot, 'source.json')));
  const metadata = JSON.parse(readFileSync(join(benchmarkRoot, 'benchmark.json')));
  for (const pageId of ['home', 'species', 'record', 'saved']) {
    const plain = getDesignContext({ benchmarkId: metadata.id, pageId, includeImages: false });
    assert.equal(plain.reference.id, metadata.id);
    for (const [key, value] of Object.entries(metadata)) assert.deepEqual(plain.reference[key], value);
    assert.deepEqual(plain.reference.pageSource, source.pages.find(page => page.id === pageId));
    assert.equal(plain.reference.selectedPage, pageId);
    assert.equal(plain.mcpImages, undefined);
    const withImage = getDesignContext({ benchmarkId: metadata.id, pageId, includeImages: true });
    assert.deepEqual(Buffer.from(withImage.mcpImages[0].data, 'base64'), readFileSync(join(benchmarkRoot, 'previews', `${pageId}.png`)));
    assert.deepEqual(withImage.reference, plain.reference);
  }
  assert.throws(() => getDesignContext({ benchmarkId: metadata.id, pageId: 'missing' }), { code: 'E_REFERENCE_PAGE' });
  assert.equal(getDesignContext({ intent: 'learning', pageId: 'lesson' }).ok, true);
});

test('the benchmark verifier rejects both changed and missing frozen files without mutating fixtures', () => {
  const root = mkdtempSync(join(tmpdir(), 'zee-guidance-manifest-'));
  try {
    const original = 'frozen design';
    const sha = createHash('sha256').update(original).digest('hex');
    writeFileSync(join(root, 'source.json'), original);
    writeFileSync(join(root, 'manifest.json'), JSON.stringify({ files: { 'source.json': sha } }));
    verifyBenchmarkFiles(root);
    writeFileSync(join(root, 'source.json'), 'changed design');
    assert.throws(() => verifyBenchmarkFiles(root), { code: 'E_BENCHMARK_DRIFT' });
    assert.equal(readFileSync(join(root, 'source.json'), 'utf8'), 'changed design');
    rmSync(join(root, 'source.json'));
    assert.throws(() => verifyBenchmarkFiles(root), { code: 'E_BENCHMARK_DRIFT' });
    verifyBenchmarkFiles();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
