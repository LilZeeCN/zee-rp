export const SCENARIO_STEP_SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: {
    action: { type: 'string', enum: ['navigate', 'input', 'click', 'drag', 'swipe', 'advanceTime', 'dataset', 'expect', 'assert'] },
    target: { type: 'string' }, id: { type: 'string' }, page: { type: 'string' },
    goto: { type: 'string' }, fill: { type: 'string' }, click: { type: 'string' },
    value: {}, text: { type: 'string' },
    dx: { type: 'number' }, dy: { type: 'number' },
    direction: { type: 'string', enum: ['left', 'right', 'up', 'down'] },
    ms: { type: 'number', minimum: 0 },
    dataset: {}, repeater: {}, op: {}, row: {}, patch: {}, rowId: {}, clearOthers: {},
    field: {}, query: {}, operator: {}, order: {}, requireNonEmpty: {}, onEmptyShow: {}, onEmptySelectionShow: {},
    expect: { type: 'object', minProperties: 1, additionalProperties: false, properties: {
      page: {}, visible: {}, text: {}, variables: {}, panelState: {},
      checked: {}, selected: {}, position: {}, datasetCount: {}, datasetFirstRow: {},
    } },
  },
};

export const BROWSER_SCENARIO_STEP_SCHEMA = {
  ...SCENARIO_STEP_SCHEMA,
  properties: Object.fromEntries(['action', 'target', 'id', 'fill', 'click', 'value', 'text', 'expect'].map(key => [key,
    key === 'action' ? { type: 'string', enum: ['click', 'input', 'expect', 'assert'] } :
    key === 'expect' ? SCENARIO_STEP_SCHEMA.properties.expect : SCENARIO_STEP_SCHEMA.properties[key]])),
};
