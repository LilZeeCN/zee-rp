// A design contract defines what must be true, not what the screen should look like.
const text = (value, name) => {
  if (typeof value !== 'string' || !value.trim()) throw new Error('Missing ' + name);
  if (value.startsWith('=')) throw new Error('Expression not allowed in literal design contract: ' + name);
  return value;
};
const scoped = /^[A-Za-z][\w-]*(?:\/[A-Za-z][\w-]*)+$/;
const fields = (input, path) => {
  if (typeof input !== 'string' || !scoped.test(input)) throw new Error('Invalid scoped native target: ' + path);
  return input;
};
const index = spec => {
  const nodes = new Map();
  const blocked = (node) => node.visible === false || node.hidden === true || node.when !== undefined;
  const visit = (node, path, hiddenParent) => {
    const target = fields(path + '/' + node.id, node.id);
    const hidden = hiddenParent || blocked(node);
    if (nodes.has(target)) throw new Error('Ambiguous design target: ' + target);
    nodes.set(target, {node, hidden});
    for (const child of node.children || []) visit(child, path, hidden);
  };
  const pages = new Set();
  for (const page of spec.pages || []) {
    if (pages.has(page.id)) throw new Error('Duplicate page: ' + page.id);
    pages.add(page.id);
    if (!page.root) throw new Error('Use a native RP/1 root: ' + page.id);
    visit(page.root, page.id, false);
  }
  return nodes;
};
const factValue = (raw, i) => text(typeof raw === 'string' ? raw : raw?.text, 'fact ' + i);

/**
 * Bind contract facts and state transitions to an independently designed canvas.
 * Every target is explicitly mapped. Treat unsupported declarations as errors,
 * not as permission to fall back to a screenshot or hidden helper.
 * v1 scope: one in-place state label changed by visible native buttons.
 */
export function bindDesignContract(contract, canvas, placements) {
  if (canvas?.language !== 'rp/1' || canvas?.target !== 9) throw new Error('Design canvas must be RP/1 targeting Axure 9');
  if (!Array.isArray(contract.facts) || !contract.facts.length) throw new Error('At least one fact required');
  if (!Array.isArray(contract.actions) || !contract.actions.length) throw new Error('At least one action required');
  if (placements?.facts?.length !== contract.facts.length) throw new Error('Bind all facts');
  const spec = structuredClone(canvas);
  const byId = index(spec);
  const seen = new Set();
  const take = (key, types) => {
    const id = fields(key, key), {node,hidden} = byId.get(id) ?? {};
    if (!node || !types.includes(node.type)) throw new Error('Wrong native target for ' + id);
    if (seen.has(id)) throw new Error('Duplicate contract target: ' + id);
    if (hidden) throw new Error('Contract target is not consistently visible: ' + id);
    seen.add(id);
    return node;
  };
  const mode = take(placements.status, ['label', 'paragraph']);
  mode.text = text(contract.initial, 'initial state');
  mode.name ??= 'Current mode';
  const steps = [{action:'expect',target:placements.status,expect:{text:mode.text,visible:true}}];
  for (const [i, fact] of contract.facts.entries()) {
    const target = placements.facts[i], node = take(target, ['label','paragraph']);
    node.text = factValue(fact, i);
    node.name ??= 'Design fact ' + (i + 1);
    steps.push({action:'expect',target,expect:{text:node.text,visible:true}});
  }
  // Authored hierarchy is not an aesthetic score. When the task requires
  // a typographic ordering between comparable facts, fail before compiling.
  const ranked = contract.typographicPriority ?? [];
  if (!Array.isArray(ranked)) throw new Error('typographicPriority must be an array');
  const sizes = new Map();
  for (const rule of ranked) {
    const { lead, over, ratio = 1.15 } = rule ?? {};
    const source = index => {
      if (!Number.isInteger(index) || index < 1 || index > contract.facts.length) {
        throw new Error('Use 1-based fact positions in typographic priority');
      }
      return placements.facts[index - 1];
    };
    if (lead === over || !Number.isFinite(ratio) || ratio <= 1) throw new Error('Invalid typographic priority');
    const a = source(lead), b = source(over);
    const aSize = byId.get(a).node.fontSize, bSize = byId.get(b).node.fontSize;
    if (!Number.isFinite(aSize) || !Number.isFinite(bSize) || bSize <= 0 || aSize < bSize * ratio) {
      throw new Error('Typographic priority inverted: ' + a + ' must lead ' + b);
    }
    sizes.set(a,aSize); sizes.set(b,bSize);
  }
  for (const step of steps) if (sizes.has(step.target)) step.expect.fontSize = sizes.get(step.target);
  const actions = new Set();
  for (const action of contract.actions) {
    if (!/^[A-Za-z][\w-]*$/.test(action.id || '') || actions.has(action.id)) throw new Error('Invalid or duplicate action id: ' + action.id);
    actions.add(action.id);
    const target = placements.actions?.[action.id];
    const node = take(target, ['button']);
    if (target.slice(0, target.indexOf('/')) !== placements.status.split('/')[0]) throw new Error('An in-place transition cannot target another page');
    if (['on', 'onClick', 'onTap', 'click', 'actions', 'goto', 'cases', 'events', 'interactions'].some(k => Object.hasOwn(node,k))) {
      throw new Error('Design must not replace a bound action: ' + target);
    }
    const label = text(action.label, 'action label'), next = text(action.result, 'action result');
    node.text = label;
    node.name ??= label;
    node.on = {click:{cases:[{label: text(action.caseLabel ?? ('Show ' + next), 'case name'), actions:[{type:'set-text',target:mode.id,text:next}]}]}};
    steps.push({action:'expect',target,expect:{text:label,visible:true}},{action:'click',target},
      {action:'expect',target:placements.status,expect:{text:next,visible:true}});
  }
  if (Object.keys(placements.actions || {}).some(key => !actions.has(key))) throw new Error('Unknown action mapping');
  return { spec, steps };
}
