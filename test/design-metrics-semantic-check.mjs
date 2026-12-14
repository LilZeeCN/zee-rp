import test from 'node:test';
import assert from 'node:assert/strict';
import { gridAlignment, visualHierarchy } from '../studio/design-metrics.mjs';

test('grid sampling is a single ledger including padding/gap and infers a coherent 2px editorial rhythm', () => {
  const nodes = [
    { id: 'root', type: 'box', w: 1000, h: 800 },
    { id: 'cardA', type: 'box', parentId: 'root', parentLayout: 'column', x: 12, y: 12, w: 325, h: 220, gap: 10, padding: 14 },
    { id: 'cardB', type: 'box', parentId: 'root', parentLayout: 'column', x: 12, y: 250, w: 382, h: 220, gap: 6, padding: 10 },
    { id: 'button', type: 'button', parentId: 'root', parentLayout: 'row', x: 12, y: 490, w: 150, h: 44, gap: 11, padding: 8 },
  ];
  const board = { screenW: 1000, screenH: 800 };
  const g = gridAlignment(nodes, 4, board);
  assert.equal(g.preferredGrid, 4);
  assert.equal(g.grid, 2, '4px fits poorly and 2px explains the authored spacing better');
  assert.equal(g.total - g.aligned, g.offenderCount, 'ledger must remain exact for every sampled property');
  assert(g.offenders.some(o => o.id === 'button' && o.prop === 'gap' && o.value === 11));
  assert(g.offenders.some(o => o.id === 'cardA' && o.prop === 'w' && o.value === 325));

  // A coherent 4px mobile board still uses 4px and flags the single odd width.
  const strict = gridAlignment([
    { id: 'root', type: 'box', w: 402, h: 874 },
    { id: 'odd', type: 'box', parentId: 'root', parentLayout: 'stack', x: 12, y: 12, w: 103, h: 44 },
    { id: 'grid', type: 'box', parentId: 'root', parentLayout: 'stack', x: 12, y: 64, w: 100, h: 44 },
  ], 4, { screenW: 402, screenH: 874 });
  assert.equal(strict.grid, 4);
  assert(strict.offenders.some(o => o.id === 'odd' && o.prop === 'w' && o.value === 103));
  assert.equal(strict.total - strict.aligned, strict.offenderCount);
});

test('hierarchy merges vertically wrapped same-style title lines into one visual block', () => {
  const base = { type: 'label', parentId: 'body', fontSize: 64, fontWeight: 700, color: '#FFFFFF', fill: '#123333' };
  const nodes = [
    { id: 'root', type: 'box', parentId: null, w: 800, h: 600, fill: '#123333', childrenIds: ['body'] },
    { id: 'body', type: 'box', parentId: 'root', w: 700, h: 550, fill: '#123333', childrenIds: ['heroA', 'heroB', 'feature', 'meta'] },
    { ...base, id: 'heroA', text: '去潮池，', x: 40, y: 60, w: 240, h: 90, contentH: 90 },
    { ...base, id: 'heroB', text: '赴一场低潮的约。', x: 40, y: 164, w: 480, h: 90, contentH: 90 },
    { type: 'label', parentId: 'body', id: 'feature', text: '沿着退潮线找到邻居', x: 40, y: 310, w: 420, h: 53, contentH: 53, fontSize: 38, fontWeight: 700, color: '#FFFFFF', fill: '#123333' },
    { type: 'label', parentId: 'body', id: 'meta', text: '潮汐观测手记', x: 40, y: 400, w: 260, h: 28, contentH: 28, fontSize: 18, fontWeight: 400, color: '#FFFFFF', fill: '#123333' },
  ];
  const byId = new Map(nodes.map(n => [n.id, n]));
  const h = visualHierarchy({ board: { screenW: 800, screenH: 600 } }, nodes, byId);
  assert.equal(h.topThree[0].id, 'heroA');
  assert.deepEqual(h.topThree[0].fragmentIds, ['heroA', 'heroB']);
  assert(h.dominanceRatio > 2.2, `wrapped title must count as one block, got ${h.dominanceRatio}`);
  assert(!h.reasons.some(r => r.code === 'low-dominance'));
});
