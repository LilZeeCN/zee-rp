export const type = (name, value) => ({ type: name, value });
export const click = (target, rowIndex) => ({ action: 'click', target, ...(rowIndex === undefined ? {} : { rowIndex }) });
export const key = key => ({action:'press',key});
export const fill = (target, value) => ({ action: 'fill', target, value });
export const expect = (target, assertions, rowIndex) => ({ action: 'expect', target, expect: assertions, ...(rowIndex === undefined ? {} : { rowIndex }) });
export const pageIs = page => ({ action: 'expect', expect: { page } });
export const text = (target, value, rowIndex) => expect(target, { text: value }, rowIndex);
export const act = (type, target, fields = {}) => ({ type, target, ...fields });
export const set = (variable, value) => ({ type: 'set-variable', variable, value });
export const show = target => act('show', target);
export const hide = target => act('hide', target);
export const updateText = (target, text) => act('set-text', target, { text });
export const check = (target, checked) => act('set-check', target, { checked });
export const option = (target, value) => act('set-option', target, { value });
export const link = page => ({ type: 'link', page });
export const when = (condition, actions) => ({ when: condition, actions });
export const fallback = (...actions) => ({ else: true, actions });
export const event = actions => actions?.some(a => a.when || a.else) ? { cases: actions } : actions;
export const geo = (x, y, w, h) => ({ x, y, w, h });
export const label = (id, text, x, y, w, h, props = {}) => ({
  type: 'label', id, text, ...geo(x, y, w, h), fontFamily: 'PingFang SC', fontSize: 14, color: '#172433', ...props,
});
export const rect = (id, x, y, w, h, fill, props = {}) => ({
  type: 'box', id, layout: 'stack', ...geo(x, y, w, h), fill, children: [], ...props,
});
export const btn = (id, text, x, y, w, h, actions, props = {}) => ({
  ...label(id, text, x, y, w, h), type: 'button', fill: '#24574D', stroke: '#24574D', color: '#FFFFFF',
  fontWeight: 600, radius: 8, ...(actions ? { on: { click: event(actions) } } : {}), ...props,
});
export const input = (id, placeholder, x, y, w, h, props = {}) => ({
  type: 'input', id, placeholder, ...geo(x, y, w, h), fill: '#FFFFFF', stroke: '#C9D4D7',
  radius: 8, fontSize: 14, fontFamily: 'PingFang SC', color: '#172433', textPaddingX: 12, ...props,
});
export const select = (id, options, x, y, w, h, props = {}) => ({
  ...geo(x, y, w, h), ...props, id, type: 'combobox', options, selectedIndex: 0,
});
export const root = (w, h, fill, children) => rect('root', 0, 0, w, h, fill, { children });
export const page = (id, name, w, h, children, fill = '#F7F8F4', on) => ({
  id, name, canvas: { w, h }, root: root(w, h, fill, children), ...(on ? { on } : {}),
});
export const doc = (name, pages, props = {}) => ({
  language: 'rp/1', target: 9, name, theme: 'enterprise-light', domain: 'web', pages, ...props,
});
