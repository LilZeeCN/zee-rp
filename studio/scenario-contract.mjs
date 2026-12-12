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

export const RENDER_RELATION_SCHEMA = {
  type:'object', additionalProperties:false, required:['a','b','measure'],
  properties:{
    a:{type:'string',minLength:1,maxLength:200}, b:{type:'string',minLength:1,maxLength:200},
    measure:{enum:['overlap-x','overlap-y','gap-x','gap-y','start-delta-x','start-delta-y']},
    min:{type:'number'}, max:{type:'number'}, label:{type:'string',maxLength:240},
  },
  anyOf:[{required:['min']},{required:['max']}],
};
