import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { applyNativeStatePass, indexRp1Widgets, mapActionTree, resolveScopedTarget } from '../studio/native-state-pass.mjs';

function fixture() {
  return {
    pages: [
      {
        id: 'home', name: 'Home', on: { load: { cases: [
          { when: '=var.existing', actions: [{ type: 'set-variable', variable: 'marker', value: 'a' }] },
          { else: true, actions: [{ type: 'set-variable', variable: 'marker', value: 'b' }] },
        ] } },
        root: { id: 'root', type: 'box', children: [
          { id: 'time', type: 'label', text: '06:20' },
          { id: 'card', type: 'box', visible: true },
          { id: 'evening', type: 'button', on: { click: [
            { type: 'set-text', target: 'time', text: '17:40' },
            { type: 'set-text', target: 'home/time', text: { fn: 'text', args: ['dynamic'] } },
          ] } },
          { id: 'hideCard', type: 'button', on: { click: { actions: [{ type: 'hide', target: 'card' }] } } },
          { id: 'toggleCard', type: 'button', on: { click: { cases: [{ when: '=true', actions: [{ type: 'toggle', target: 'card' }] }] } } },
          { id: 'rows', type: 'repeater', template: { id: 'row', type: 'box', children: [
            { id: 'rowText', type: 'label', text: 'row' },
            { id: 'rowBtn', type: 'button', on: { click: [{ type: 'set-text', target: 'rowText', text: 'changed in row' }] } },
          ] } },
        ] },
      },
      {
        id: 'other', name: 'Other', root: { id: 'otherRoot', type: 'box', children: [
          { id: 'back', type: 'button', on: { click: [
            { type: 'set-text', target: 'home/time', text: '09:00' },
            { type: 'show', target: 'home/card' },
            { type: 'link', page: 'home' },
          ] } },
        ] },
      },
    ],
  };
}

test('native state pass is the single deterministic projection for nested text + visibility writers', () => {
  const spec = fixture();
  const timeVar = `studio_text_${createHash('sha256').update('home/time').digest('hex').slice(0, 12)}`;
  spec.variables = { [timeVar]: 'occupied', existing: true };
  const out = applyNativeStatePass(spec);
  assert.deepEqual(out.stats, { textTargets: 1, visibilityTargets: 1, variablesAdded: 2, restoreActionsAdded: 3 });
  assert.equal(out.crossPageTextState.length, 1);
  assert.equal(out.pageWidgetState.length, 1);
  const allocTime = out.crossPageTextState[0].variable;
  const vis = out.pageWidgetState[0].variable;
  assert.equal(allocTime, `${timeVar}_`);
  assert.match(vis, /^studio_vis_/);
  assert.equal(spec.variables[timeVar], 'occupied', 'existing variable must not be overwritten');
  assert.equal(spec.variables[allocTime], '06:20');
  assert.equal(spec.variables[vis], true);

  const evening = spec.pages[0].root.children.find(n => n.id === 'evening');
  // Two writes to the same label share one slot: literal stays readable, dynamic avoids double evaluation.
  assert.deepEqual(evening.on.click[0], {
    type: 'set-variable', variable: allocTime, value: { fn: 'text', args: ['17:40'] },
  });
  assert.equal(evening.on.click[1].text, '17:40');
  assert.equal(evening.on.click[2].variable, allocTime);
  assert.deepEqual(evening.on.click[3].text, { variable: allocTime });

  const hideCard = spec.pages[0].root.children.find(n => n.id === 'hideCard');
  assert.equal(hideCard.on.click.actions[0].type, 'set-variable');
  assert.equal(hideCard.on.click.actions[0].value, false);
  const toggleCard = spec.pages[0].root.children.find(n => n.id === 'toggleCard');
  const toggle = toggleCard.on.click.cases[0].actions[0];
  assert.equal(toggle.cases[0].actions[0].type, 'hide');
  assert.equal(toggle.cases[1].actions[0].type, 'show');
  assert.equal(toggle.cases[0].actions.at(-1).value, false);
  assert.equal(toggle.cases[1].actions.at(-1).value, true);

  const back = spec.pages[1].root.children.find(n => n.id === 'back').on.click;
  assert.deepEqual(back.map(a => a.type), ['set-variable', 'set-variable', 'link']);
  assert.deepEqual(back[0].value, { fn: 'text', args: ['09:00'] });
  assert.equal(back[1].value, true);
  assert.equal(back[1].variable, vis);

  // Existing page-load cases each receive both restore actions, preserving their branches.
  const homeLoad = spec.pages[0].on.load.cases;
  assert.equal(homeLoad.length, 2);
  for (const branch of homeLoad) {
    assert.equal(branch.actions.length, 3);
    assert(branch.actions.some(a => a.type === 'set-text' && a.text.variable === allocTime));
    assert(branch.actions.some(a => Array.isArray(a.cases) && a.cases[0].actions[0].type === 'show'));
    assert.equal(branch.actions.at(-1).variable, 'marker');
  }
});

test('native state pass leaves row-template local writes untouched and rejects unsafe cross-page row text', () => {
  const spec = fixture();
  applyNativeStatePass(spec);
  const rows = spec.pages[0].root.children.find(n => n.id === 'rows');
  assert.equal(rows.template.children[1].on.click[0].text, 'changed in row', 'row-local text stays row-local');

  const unsafe = fixture();
  unsafe.pages[1].root.children.push({
    id: 'bad', type: 'button', on: { click: [{ type: 'set-text', target: 'home/rows/item/rowText', text: 'x' }] },
  });
  assert.throws(() => applyNativeStatePass(unsafe), error => error.code === 'E_EXPORT_CROSS_PAGE_TEXT' && error.nodeId === 'home/rows/item/rowText');
});

test('action traversal and scoped lookup cover cases/then/else and nested panel/template scopes', () => {
  const spec = { pages: [{
    id: 'p', root: { id: 'root', type: 'box', children: [
      { id: 'panel', type: 'dynamic-panel', states: [{ id: 's1', root: { id: 'panelState', type: 'box', children: [{ id: 'txt', type: 'label', text: 'x' }] } }] },
    ] },
  }] };
  const index = indexRp1Widgets(spec);
  assert(index.nodes.has('p/panel/s1/txt'));
  assert.equal(resolveScopedTarget(index, 'txt', { scope: 'p/panel/s1' }), 'p/panel/s1/txt');
  const leaves = [];
  mapActionTree({ cases: [{ when: '=true', then: { actions: [{ type: 'a' }] }, else: [{ type: 'b' }] }] }, action => {
    if (action.type) leaves.push(action.type);
    return action;
  });
  assert.deepEqual(leaves, ['a', 'b']);
});
