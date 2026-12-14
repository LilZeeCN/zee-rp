import test from 'node:test';
import assert from 'node:assert/strict';
import {
  componentAliases, previewCandidateNames, previewSymbolKeys, resolvePreviewSymbol, selectVerifyEngine,
} from '../scripts/preview-contract.mjs';
import { resolveRp1WorkflowInput } from '../scripts/authoring-workflow.mjs';
import { pickVersionActionInput, unknownVersionActionKeys } from '../studio/history-contract.mjs';

test('preview target contract owns aliases, candidate names, ambiguity errors, and explicit engine precedence', () => {
  const symbol = {
    id: 'list/resourcesPanel/ready/resources/item/entry/open',
    logicalId: 'list/resourcesPanel/ready/resources/item/entry/open',
    name: 'btn-open', display: 'open', label: 'open', aliases: ['entry_open'],
  };
  assert.deepEqual(componentAliases(symbol), ['entry__open']);
  const keys = previewSymbolKeys(symbol);
  for (const key of ['entry__open', 'entry_open', 'btn-open', symbol.id]) assert(keys.includes(key));
  const names = previewCandidateNames(symbol, 'entry__open');
  assert.equal(names[0], 'entry__open');
  assert(names.includes('entry__open') && names.includes('btn-open'));
  assert.deepEqual(previewCandidateNames(null, 'direct'), ['direct']);

  const map = { symbols: [symbol] };
  assert.equal(resolvePreviewSymbol(map, 'entry__open'), symbol);
  assert.equal(resolvePreviewSymbol(map, symbol.logicalId), symbol);

  const duplicates = { pages: [{ id: 'home', name: 'Home' }, { id: 'detail', name: 'Detail' }], symbols: [
    { id: 'home/open', pageId: 'home', name: 'open' },
    { id: 'detail/open', pageId: 'detail', name: 'open' },
  ] };
  assert.equal(resolvePreviewSymbol(duplicates, 'open', { activePageId: 'detail' }).id, 'detail/open');
  assert.throws(() => resolvePreviewSymbol(duplicates, 'open'), error => error.code === 'E_PREVIEW_TARGET' && error.candidates.length === 2);
  assert.throws(() => resolvePreviewSymbol({ symbols: [] }, 'missing'), error => error.code === 'E_PREVIEW_TARGET');

  assert.equal(selectVerifyEngine({ engine: 'official', fast: true }), 'official');
  assert.equal(selectVerifyEngine({ engine: 'studio-html', fast: false }), 'studio-html');
  assert.equal(selectVerifyEngine({ fast: true }), 'studio-html');
  assert.equal(selectVerifyEngine({}), 'auto');
});

test('diagnose/probe input contract distinguishes inline text from paths once', () => {
  const resolveInput = value => `/resolved/${value}`;
  assert.equal(resolveRp1WorkflowInput({ rp1: 'rp/1 target=9\npage #home name="Home"' }, resolveInput).kind, 'inline');
  assert.equal(resolveRp1WorkflowInput({ rp1: 'source.rp1' }, resolveInput).input, '/resolved/source.rp1');
  assert.deepEqual(
    resolveRp1WorkflowInput({ rp1: 'fallback.rp1', source: 'preferred.rp1', spec: 'spec.json' }, resolveInput),
    { kind: 'file', input: '/resolved/preferred.rp1' },
  );
  assert.deepEqual(resolveRp1WorkflowInput({}, resolveInput), { kind: 'missing', input: null });
});

test('version history wire fields come from one contract for adapter and server', () => {
  const args = {
    action: 'list', baseRevision: 7, name: 'v1', includeDoc: true, includeScene: true,
    maxBytes: 2048, verbose: true, unknown: 1,
  };
  assert.deepEqual(pickVersionActionInput(args), { action: 'list', baseRevision: 7, name: 'v1' });
  assert.deepEqual(unknownVersionActionKeys(args), ['includeDoc', 'includeScene', 'maxBytes', 'verbose', 'unknown']);
  for (const clean of [{ action: 'create', name: 'v1' }, { action: 'list' }, { action: 'restore', versionId: 'x', simulateCrashStage: 'mid-write' }]) {
    assert.deepEqual(unknownVersionActionKeys(clean), []);
  }
});
