// These functions have no module dependencies. The code exporter embeds them
// in its standalone script so it also works when index.html is opened directly.
export function readComputedWidgetStyle(el, { shape = el, textNode = el, svg = null } = {}) {
  if (!el) return {};
  const win = el.ownerDocument.defaultView;
  const surface = win.getComputedStyle(shape);
  const ink = win.getComputedStyle(textNode);
  const background = surface.backgroundColor;
  const fill = (background === 'transparent' || background === 'rgba(0, 0, 0, 0)') && svg
    ? win.getComputedStyle(svg).fill : background;
  return {
    fill, color: ink.color, opacity: Number(win.getComputedStyle(el).opacity),
    fontFamily: ink.fontFamily, fontSize: parseFloat(ink.fontSize), fontWeight: Number(ink.fontWeight),
    radius: parseFloat(surface.borderTopLeftRadius),
  };
}

export function isDynamicValueExpr(raw) {
  if (raw !== null && typeof raw === 'object') return true;
  if (typeof raw !== 'string') return false;
  return raw.startsWith('\\=') || (raw.startsWith('=') && !raw.startsWith('==') && /^[A-Za-z0-9_$@!('"+-]/.test(raw.slice(1).trim()));
}

export function evaluatePrototypeExpression(expression, { variables, getWidgetText, getWidgetState, resolveDatasetPath, itemRow = null, callerRow = itemRow, getWidgetRect = null, strict = false }) {
  if (expression == null) return '';
  if (typeof expression === 'number' || typeof expression === 'boolean') return expression;
  const args = { variables, getWidgetText, getWidgetState, resolveDatasetPath, itemRow, callerRow, getWidgetRect, strict };
  if (typeof expression === 'object') {
    const literal = value => {
      if (typeof value === 'string') return '"' + value.replace(/["\\]/g, ch => '\\' + ch) + '"';
      return JSON.stringify(value ?? '');
    };
    const encode = value => {
      if (typeof value !== 'object' || value === null) {
        return typeof value === 'string' && value.startsWith('=') ? '(' + value.slice(1) + ')' : literal(value);
      }
      if (Object.hasOwn(value, 'literal')) return literal(value.literal);
      if (typeof (value.variable ?? value.var) === 'string') return literal(variables?.[value.variable ?? value.var]);
      if (typeof value.expr === 'string') return '(' + value.expr.replace(/^=/, '') + ')';
      if (Object.hasOwn(value, 'item')) {
        if (strict && !Object.hasOwn(itemRow ?? {}, value.item)) throw new Error('Missing item row field: '+value.item);
        return literal(itemRow?.[value.item]);
      }
      if (Object.hasOwn(value, 'caller')) {
        if (strict && !Object.hasOwn(callerRow ?? {}, value.caller)) throw new Error('Missing caller row field: '+value.caller);
        return literal(callerRow?.[value.caller]);
      }
      if (value.op && value.left !== undefined && value.right !== undefined) {
        const op = value.op === '==' ? '===' : value.op === '!=' ? '!==' : value.op;
        return '(' + encode(value.left) + ' ' + op + ' ' + encode(value.right) + ')';
      }
      if (value.fn && Array.isArray(value.args)) return value.fn + '(' + value.args.map(encode).join(',') + ')';
      if (value.widget) {
        const reference = value.widget?.ref ?? value.widget;
        const accessor = value.prop || value.accessor;
        if (typeof reference !== 'string') return '""';
        if (['checked', 'selected', 'disabled', 'state'].includes(accessor)) return literal(getWidgetState?.(reference, accessor));
        if (['x', 'y', 'left', 'right', 'top', 'bottom', 'width', 'height'].includes(accessor)) return literal(getWidgetRect?.(reference)?.[accessor]);
        return literal(getWidgetText?.(reference));
      }
      return '""';
    };
    return evaluatePrototypeExpression('=' + encode(expression), args);
  }
  const rawStr = String(expression);
  if (rawStr.startsWith('\\=')) return '=' + rawStr.slice(2);
  const source = rawStr.trim();
  const isInlineFormula = source.startsWith('=') && !source.startsWith('==')
    && /^[A-Za-z0-9_$@!('"+-]/.test(source.slice(1).trim());
  if (!isInlineFormula) {
    let out = itemRow ? source.replace(/\$\{\s*item\.([a-zA-Z0-9_]+)\s*\}|\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g,
      (_, itemField, templateField) => String(itemRow[itemField || templateField] ?? '')) : source;
    if (out.includes('${')) {
      out = out.replace(/\$\{([^}]+)\}/g, (_, inner) => String(evaluatePrototypeExpression('=' + inner, {
        variables, getWidgetText, getWidgetState, resolveDatasetPath, itemRow, callerRow, getWidgetRect, strict,
      }) ?? ''));
    }
    return out;
  }

  const body = source.slice(1).trim();
  const vars = variables || {};
  const textVariable = ([, add, name]) => add === undefined
    ? String(vars[name] ?? '')
    : String(Number(add) + Number(vars[name] || 0));
  const explicitTextVariable = body.match(/^text\(\s*(?:(\d+)\s*\+\s*)?(?:var\.|\$)([a-zA-Z0-9_]+)\s*\)$/);
  if (explicitTextVariable) return textVariable(explicitTextVariable);

  const nowClockMs = () => (typeof window !== 'undefined' && window.__zeeClock?.timestamp ? window.__zeeClock.timestamp : Date.now());
  const AXURE_WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const AXURE_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const functions = {
    text: value => String(value ?? ''),
    number: value => Number(value),
    fixed: (value, digits = 0) => (Number(value) || 0).toFixed(Math.max(0, Math.min(12, Math.trunc(Number(digits) || 0)))),
    nowMs: () => nowClockMs(),
    concat: (...values) => values.map(value => String(value ?? '')).join(''),
    contains: (value, part) => String(value ?? '').includes(String(part ?? '')),
    indexOf: (value, sub, start = 0) => String(value ?? '').indexOf(String(sub ?? ''), Math.max(0, Math.trunc(Number(start) || 0))),
    lastIndexOf: (value, sub, start) => start === undefined ? String(value ?? '').lastIndexOf(String(sub ?? '')) : String(value ?? '').lastIndexOf(String(sub ?? ''), Number(start) || 0),
    charAt: (value, idx = 0) => String(value ?? '').charAt(Math.trunc(Number(idx) || 0)),
    charCodeAt: (value, idx = 0) => { const c = String(value ?? '').charCodeAt(Math.trunc(Number(idx) || 0)); return Number.isNaN(c) ? 0 : c; },
    startsWith: (value, pre) => String(value ?? '').startsWith(String(pre ?? '')),
    endsWith: (value, suf) => String(value ?? '').endsWith(String(suf ?? '')),
    length: value => String(value ?? '').length,
    lower: value => String(value ?? '').toLowerCase(),
    upper: value => String(value ?? '').toUpperCase(),
    trim: value => String(value ?? '').trim(),
    not: value => !value,
    remove: (value, part) => String(value ?? '').replace(String(part ?? ''), ''),
    replace: (value, from, to) => String(value ?? '').split(String(from ?? '')).join(String(to ?? '')),
    slice: (value, start, end) => end === undefined ? String(value ?? '').slice(Number(start) || 0) : String(value ?? '').slice(Number(start) || 0, Number(end) || 0),
    substr: (value, start, len) => len === undefined ? String(value ?? '').substr(Number(start) || 0) : String(value ?? '').substr(Number(start) || 0, Number(len) || 0),
    left: (value, count) => String(value ?? '').slice(0, Math.max(0, Math.trunc(Number(count) || 0))),
    right: (value, count) => { const n = Math.trunc(Number(count) || 0); return n <= 0 ? '' : String(value ?? '').slice(-n); },
    min: (...values) => Math.min(...values.map(v => Number(v) || 0)),
    max: (...values) => Math.max(...values.map(v => Number(v) || 0)),
    abs: value => Math.abs(Number(value) || 0),
    round: value => Math.round(Number(value) || 0),
    floor: value => Math.floor(Number(value) || 0),
    ceil: value => Math.ceil(Number(value) || 0),
    random: () => Math.random(),
    pow: (a, b) => Math.pow(Number(a) || 0, Number(b) || 0),
    sqrt: a => Math.sqrt(Number(a) || 0),
    log: a => Math.log(Number(a) || 0),
    exp: a => Math.exp(Number(a) || 0),
    sin: a => Math.sin(Number(a) || 0),
    cos: a => Math.cos(Number(a) || 0),
    tan: a => Math.tan(Number(a) || 0),
    asin: a => Math.asin(Number(a) || 0),
    acos: a => Math.acos(Number(a) || 0),
    atan: a => Math.atan(Number(a) || 0),
    atan2: (y, x) => Math.atan2(Number(y) || 0, Number(x) || 0),
    dateParse: s => Date.parse(String(s ?? '')) || 0,
    dateUTC: (...parts) => Date.UTC(...parts.map(v => Math.trunc(Number(v) || 0))),
    nowYear: () => new Date(nowClockMs()).getFullYear(),
    nowMonth: () => new Date(nowClockMs()).getMonth() + 1,
    nowDay: () => new Date(nowClockMs()).getDate(),
    nowWeekday: () => new Date(nowClockMs()).getDay(),
    nowDayOfWeek: () => AXURE_WEEKDAYS[new Date(nowClockMs()).getDay()],
    nowMonthName: () => AXURE_MONTHS[new Date(nowClockMs()).getMonth()],
    nowHours: () => new Date(nowClockMs()).getHours(),
    nowMinutes: () => new Date(nowClockMs()).getMinutes(),
    nowSeconds: () => new Date(nowClockMs()).getSeconds(),
    nowMilliseconds: () => new Date(nowClockMs()).getMilliseconds(),
    nowTimezoneOffset: () => new Date(nowClockMs()).getTimezoneOffset(),
    nowISOString: () => new Date(nowClockMs()).toISOString(),
    nowLocaleDate: () => new Date(nowClockMs()).toLocaleDateString(),
    nowLocaleTime: () => new Date(nowClockMs()).toLocaleTimeString(),
    nowAddYears: n => { const d = new Date(nowClockMs()); d.setFullYear(d.getFullYear() + Number(n || 0)); return d.getTime(); },
    nowAddMonths: n => { const d = new Date(nowClockMs()); d.setMonth(d.getMonth() + Number(n || 0)); return d.getTime(); },
    nowAddDays: n => { const d = new Date(nowClockMs()); d.setDate(d.getDate() + Number(n || 0)); return d.getTime(); },
    nowAddHours: n => { const d = new Date(nowClockMs()); d.setHours(d.getHours() + Number(n || 0)); return d.getTime(); },
    nowAddMinutes: n => { const d = new Date(nowClockMs()); d.setMinutes(d.getMinutes() + Number(n || 0)); return d.getTime(); },
    nowAddSeconds: n => { const d = new Date(nowClockMs()); d.setSeconds(d.getSeconds() + Number(n || 0)); return d.getTime(); },
    nowAddMs: n => { const d = new Date(nowClockMs()); d.setMilliseconds(d.getMilliseconds() + Number(n || 0)); return d.getTime(); },
    isOver: (a, b) => {
      const ra = typeof a === 'string' && getWidgetRect ? getWidgetRect(a) : a;
      const rb = typeof b === 'string' && getWidgetRect ? getWidgetRect(b) : b;
      return Boolean(ra && rb && ra.right > rb.left && ra.left < rb.right && ra.bottom > rb.top && ra.top < rb.bottom);
    },
    isNotOver: (a, b) => !functions.isOver(a, b),
  };

  function matchVarName(rest) {
    const m = rest.match(/^([a-zA-Z0-9_]+(?:-[a-zA-Z0-9_]+)*)/);
    if (!m) return null;
    const raw = m[1];
    if (!raw.includes('-')) return raw;
    const parts = raw.split('-');
    for (let k = parts.length; k >= 2; k--) {
      const candidate = parts.slice(0, k).join('-');
      if (Object.hasOwn(vars, candidate)) return candidate;
    }
    return parts[0];
  }

  function tokenize(input) {
    const list = [];
    let i = 0;
    let parenDepth = 0;
    const spatialParenDepths = [];
    const readWidgetProp = (target, wProp) => {
      if (wProp === 'checked' || wProp === 'selected' || wProp === 'disabled' || wProp === 'state') {
        return getWidgetState ? getWidgetState(target, wProp) : (wProp === 'state' ? '' : false);
      }
      if (['x', 'y', 'left', 'right', 'top', 'bottom', 'width', 'height'].includes(wProp)) {
        return getWidgetRect ? (getWidgetRect(target)?.[wProp] ?? 0) : 0;
      }
      return getWidgetText ? getWidgetText(target) : '';
    };
    while (i < input.length) {
      const ch = input[i];
      if (/\s/.test(ch)) {
        i++;
        continue;
      }
      if (ch === '"' || ch === "'") {
        const quote = ch;
        let j = i + 1;
        let out = '';
        while (j < input.length && input[j] !== quote) {
          if (input[j] === '\\' && j + 1 < input.length) {
            const esc = input[j + 1];
            if (esc === 'n') out += '\n';
            else if (esc === 'r') out += '\r';
            else if (esc === 't') out += '\t';
            else out += esc;
            j += 2;
          } else {
            out += input[j++];
          }
        }
        if (j >= input.length) throw new Error('Unterminated string');
        list.push({ type: 'val', value: out });
        i = j + 1;
        continue;
      }
      const rest = input.slice(i);
      const numMatch = rest.match(/^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/);
      if (numMatch && !/^[a-zA-Z_]/.test(rest.slice(numMatch[0].length))) {
        list.push({ type: 'val', value: Number(numMatch[0]) });
        i += numMatch[0].length;
        continue;
      }
      const dsMatch = rest.match(/^dataset\.([a-zA-Z0-9_-]+)\.([a-zA-Z0-9_.]+)/);
      if (dsMatch) {
        list.push({ type: 'val', value: resolveDatasetPath ? resolveDatasetPath(dsMatch[1], dsMatch[2]) : '' });
        i += dsMatch[0].length;
        continue;
      }
      const wMatch = rest.match(/^widget\.([a-zA-Z0-9_/-]+)\.(text|checked|selected|value|disabled|state|x|y|left|right|top|bottom|width|height)(?![a-zA-Z0-9_])/);
      if (wMatch) {
        list.push({ type: 'val', value: readWidgetProp(wMatch[1], wMatch[2]) });
        i += wMatch[0].length;
        continue;
      }
      const itemMatch = rest.match(/^(item|row|caller)\.([a-zA-Z0-9_]+)(?![a-zA-Z0-9_])/);
      if (itemMatch) {
        const item = itemMatch[1] === 'caller' ? callerRow : itemRow;
        if (strict && !Object.hasOwn(item ?? {}, itemMatch[2])) throw new Error('Missing '+itemMatch[1]+' row field: '+itemMatch[2]);
        list.push({ type: 'val', value: item?.[itemMatch[2]] ?? '' });
        i += itemMatch[0].length;
        continue;
      }
      if (rest.startsWith('var.')) {
        const vName = matchVarName(rest.slice(4));
        if (vName) {
          list.push({ type: 'val', value: vars[vName] ?? '' });
          i += 4 + vName.length;
          continue;
        }
      }
      if (ch === '$') {
        const vName = matchVarName(rest.slice(1));
        if (vName) {
          list.push({ type: 'val', value: vars[vName] ?? '' });
          i += 1 + vName.length;
          continue;
        }
      }
      if (ch === '@') {
        const atPropMatch = rest.match(/^@([a-zA-Z0-9_/-]+)\.(text|checked|selected|value|disabled|state|x|y|left|right|top|bottom|width|height)(?![a-zA-Z0-9_])/);
        if (atPropMatch) {
          list.push({ type: 'val', value: readWidgetProp(atPropMatch[1], atPropMatch[2]) });
          i += atPropMatch[0].length;
          continue;
        }
        const atMatch = rest.match(/^@([a-zA-Z0-9_/-]+)/);
        if (atMatch) {
          const val = spatialParenDepths.length > 0 && getWidgetRect
            ? getWidgetRect(atMatch[1])
            : (getWidgetText ? getWidgetText(atMatch[1]) : '');
          list.push({ type: 'val', value: val });
          i += atMatch[0].length;
          continue;
        }
      }
      const opMatch = rest.match(/^(?:===|!==|==|!=|<=|>=|&&|\|\||\?\?|[+\-*/%<>!?:(),.])/);
      if (opMatch) {
        const opVal = opMatch[0];
        if (opVal === '(') {
          parenDepth++;
          const prev = list.at(-1);
          if (prev?.type === 'id' && (prev.value === 'isOver' || prev.value === 'isNotOver')) {
            spatialParenDepths.push(parenDepth);
          }
        } else if (opVal === ')') {
          if (spatialParenDepths.at(-1) === parenDepth) spatialParenDepths.pop();
          parenDepth = Math.max(0, parenDepth - 1);
        }
        list.push({ type: 'op', value: opVal });
        i += opVal.length;
        continue;
      }
      const idName = matchVarName(rest);
      if (idName && /^[a-zA-Z_]/.test(idName)) {
        list.push({ type: 'id', value: idName });
        i += idName.length;
        continue;
      }
      throw new Error('Unexpected character: ' + ch);
    }
    return list;
  }

  try {
    const toks = tokenize(body);
    if (!toks.length) return '';
    let pos = 0;
    const peek = () => toks[pos] || null;
    const consume = expectedOp => {
      const t = toks[pos];
      if (!t || t.type !== 'op' || t.value !== expectedOp) {
        throw new Error('Expected ' + expectedOp);
      }
      pos++;
      return t;
    };

    function parseExpr() {
      return parseTernary();
    }

    function parseTernary() {
      const cond = parseNullish();
      if (peek()?.type === 'op' && peek().value === '?') {
        pos++;
        const truthy = parseTernary();
        consume(':');
        const falsy = parseTernary();
        return cond ? truthy : falsy;
      }
      return cond;
    }

    function parseNullish() {
      let left = parseOr();
      while (peek()?.type === 'op' && peek().value === '??') {
        pos++;
        const right = parseOr();
        left = left ?? right;
      }
      return left;
    }

    function parseOr() {
      let left = parseAnd();
      while (peek()?.type === 'op' && peek().value === '||') {
        pos++;
        const right = parseAnd();
        left = left || right;
      }
      return left;
    }

    function parseAnd() {
      let left = parseEquality();
      while (peek()?.type === 'op' && peek().value === '&&') {
        pos++;
        const right = parseEquality();
        left = left && right;
      }
      return left;
    }

    function parseEquality() {
      let left = parseRelational();
      while (peek()?.type === 'op' && ['===', '!==', '==', '!='].includes(peek().value)) {
        const op = toks[pos++].value;
        const right = parseRelational();
        if (op === '===') left = left === right;
        else if (op === '!==') left = left !== right;
        // eslint-disable-next-line eqeqeq
        else if (op === '==') left = left == right;
        // eslint-disable-next-line eqeqeq
        else left = left != right;
      }
      return left;
    }

    function parseRelational() {
      let left = parseAdditive();
      while (peek()?.type === 'op' && ['<', '<=', '>', '>='].includes(peek().value)) {
        const op = toks[pos++].value;
        const right = parseAdditive();
        if (op === '<') left = left < right;
        else if (op === '<=') left = left <= right;
        else if (op === '>') left = left > right;
        else left = left >= right;
      }
      return left;
    }

    function parseAdditive() {
      let left = parseMultiplicative();
      while (peek()?.type === 'op' && (peek().value === '+' || peek().value === '-')) {
        const op = toks[pos++].value;
        const right = parseMultiplicative();
        left = op === '+' ? left + right : left - right;
      }
      return left;
    }

    function parseMultiplicative() {
      let left = parseUnary();
      while (peek()?.type === 'op' && (peek().value === '*' || peek().value === '/' || peek().value === '%')) {
        const op = toks[pos++].value;
        const right = parseUnary();
        if (op === '*') left = left * right;
        else if (op === '/') left = left / right;
        else left = left % right;
      }
      return left;
    }

    function parseUnary() {
      const t = peek();
      if (t?.type === 'op' && (t.value === '!' || t.value === '-' || t.value === '+')) {
        pos++;
        const arg = parseUnary();
        if (t.value === '!') return !arg;
        if (t.value === '-') return -arg;
        return +arg;
      }
      return parsePostfix();
    }

    const resolveNamespace = (ns, prop, isCall, callArgs) => {
      if (ns === 'Math' && isCall) {
        if (!Object.hasOwn(functions, prop)) throw new Error('Unsupported Math.' + prop);
        return functions[prop](...callArgs);
      }
      if (ns === 'Date' && isCall) {
        if (prop === 'now') return functions.nowMs();
        if (prop === 'parse') return functions.dateParse(...callArgs);
        if (prop === 'UTC') return functions.dateUTC(...callArgs);
        throw new Error('Unsupported Date.' + prop);
      }
      if (ns === 'Now' && isCall) {
        const nowMap = {
          getTime: 'nowMs', valueOf: 'nowMs', getFullYear: 'nowYear', getMonth: 'nowMonth',
          getDate: 'nowDay', getDay: 'nowWeekday', getDayOfWeek: 'nowDayOfWeek', getMonthName: 'nowMonthName',
          getHours: 'nowHours', getMinutes: 'nowMinutes', getSeconds: 'nowSeconds', getMilliseconds: 'nowMilliseconds',
          getTimezoneOffset: 'nowTimezoneOffset', toISOString: 'nowISOString',
          toLocaleDateString: 'nowLocaleDate', toLocaleTimeString: 'nowLocaleTime',
          addYears: 'nowAddYears', addMonths: 'nowAddMonths', addDays: 'nowAddDays',
          addHours: 'nowAddHours', addMinutes: 'nowAddMinutes', addSeconds: 'nowAddSeconds', addMilliseconds: 'nowAddMs',
        };
        if (!Object.hasOwn(nowMap, prop)) throw new Error('Unsupported Now.' + prop);
        return functions[nowMap[prop]](...callArgs);
      }
      if (ns === 'Window' && !isCall) {
        if (prop === 'width') return typeof window !== 'undefined' ? (window.innerWidth || 390) : 390;
        if (prop === 'height') return typeof window !== 'undefined' ? (window.innerHeight || 844) : 844;
        return 0;
      }
      if ((ns === 'Cursor' || ns === 'This') && !isCall) return 0;
      throw new Error(`Unsupported ${ns}.${prop}`);
    };

    const applyMethodCall = (recv, mName, mArgs) => {
      switch (mName) {
        case 'toFixed': return functions.fixed(recv, ...mArgs);
        case 'toString': return functions.text(recv);
        case 'toLowerCase': return functions.lower(recv);
        case 'toUpperCase': return functions.upper(recv);
        case 'trim': return functions.trim(recv);
        case 'concat': return functions.concat(recv, ...mArgs);
        case 'replace': return mArgs[1] === '' ? functions.remove(recv, mArgs[0]) : functions.replace(recv, mArgs[0], mArgs[1]);
        case 'replaceAll': return functions.replace(recv, mArgs[0], mArgs[1]);
        case 'slice': case 'substring': return functions.slice(recv, ...mArgs);
        case 'substr': return functions.substr(recv, ...mArgs);
        case 'includes': return functions.contains(recv, mArgs[0]);
        case 'indexOf': return functions.indexOf(recv, ...mArgs);
        case 'lastIndexOf': return functions.lastIndexOf(recv, ...mArgs);
        case 'charAt': return functions.charAt(recv, mArgs[0]);
        case 'charCodeAt': return functions.charCodeAt(recv, mArgs[0]);
        case 'startsWith': return functions.startsWith(recv, mArgs[0]);
        case 'endsWith': return functions.endsWith(recv, mArgs[0]);
        default: throw new Error('Unsupported method .' + mName);
      }
    };

    function parsePostfix() {
      const NAMESPACES = new Set(['Math', 'Date', 'Now', 'Window', 'Cursor', 'This']);
      if (peek()?.type === 'id' && NAMESPACES.has(peek().value) && toks[pos + 1]?.type === 'op' && toks[pos + 1].value === '.') {
        const ns = toks[pos++].value;
        pos++;
        const memberTok = toks[pos++];
        if (!memberTok || memberTok.type !== 'id') throw new Error('Expected member after ' + ns + '.');
        let node;
        if (peek()?.type === 'op' && peek().value === '(') {
          pos++;
          const mArgs = [];
          if (!(peek()?.type === 'op' && peek().value === ')')) {
            mArgs.push(parseExpr());
            while (peek()?.type === 'op' && peek().value === ',') { pos++; mArgs.push(parseExpr()); }
          }
          consume(')');
          node = resolveNamespace(ns, memberTok.value, true, mArgs);
        } else {
          node = resolveNamespace(ns, memberTok.value, false, []);
        }
        while (peek()?.type === 'op' && peek().value === '.') {
          pos++;
          const mTok = toks[pos++];
          if (!mTok || mTok.type !== 'id') throw new Error('Expected member after dot');
          if (peek()?.type === 'op' && peek().value === '(') {
            pos++;
            const cArgs = [];
            if (!(peek()?.type === 'op' && peek().value === ')')) {
              cArgs.push(parseExpr());
              while (peek()?.type === 'op' && peek().value === ',') { pos++; cArgs.push(parseExpr()); }
            }
            consume(')');
            node = applyMethodCall(node, mTok.value, cArgs);
          } else if (mTok.value === 'length') {
            node = functions.length(node);
          } else throw new Error('Unsupported property .' + mTok.value);
        }
        return node;
      }
      let node = parsePrimary();
      while (peek()?.type === 'op' && peek().value === '.') {
        pos++;
        const mTok = toks[pos++];
        if (!mTok || mTok.type !== 'id') throw new Error('Expected member after dot');
        if (peek()?.type === 'op' && peek().value === '(') {
          pos++;
          const cArgs = [];
          if (!(peek()?.type === 'op' && peek().value === ')')) {
            cArgs.push(parseExpr());
            while (peek()?.type === 'op' && peek().value === ',') { pos++; cArgs.push(parseExpr()); }
          }
          consume(')');
          node = applyMethodCall(node, mTok.value, cArgs);
        } else if (mTok.value === 'length') {
          node = functions.length(node);
        } else {
          throw new Error('Unsupported property .' + mTok.value);
        }
      }
      return node;
    }

    function parsePrimary() {
      const t = peek();
      if (!t) throw new Error('Unexpected end of expression');
      if (t.type === 'val') {
        pos++;
        return t.value;
      }
      if (t.type === 'op' && t.value === '(') {
        pos++;
        const inner = parseExpr();
        consume(')');
        return inner;
      }
      if (t.type === 'id') {
        pos++;
        const name = t.value;
        if (peek()?.type === 'op' && peek().value === '(') {
          pos++;
          const args = [];
          if (!(peek()?.type === 'op' && peek().value === ')')) {
            args.push(parseExpr());
            while (peek()?.type === 'op' && peek().value === ',') {
              pos++;
              args.push(parseExpr());
            }
          }
          consume(')');
          if (!Object.hasOwn(functions, name)) throw new Error('Unknown function: ' + name);
          return functions[name](...args);
        }
        if (name === 'true') return true;
        if (name === 'false') return false;
        if (name === 'null') return null;
        if (name === 'undefined') return undefined;
        if (Object.hasOwn(vars, name)) return vars[name];
        const lowerName = name.toLowerCase();
        const ciVarKey = Object.keys(vars).find(k => k.toLowerCase() === lowerName);
        if (ciVarKey !== undefined) return vars[ciVarKey];
        const globalMap = {
          Year: 'nowYear', Month: 'nowMonth', MonthName: 'nowMonthName',
          Day: 'nowDay', DayOfWeek: 'nowDayOfWeek', Hours: 'nowHours',
          Minutes: 'nowMinutes', Seconds: 'nowSeconds', Time: 'nowLocaleTime',
        };
        if (Object.hasOwn(globalMap, name)) return functions[globalMap[name]]();
        if (name === 'PageName') return runtimePageNameFallback();
        if (['DragX', 'DragY', 'TotalDragX', 'TotalDragY', 'DragTime'].includes(name)) return 0;
        throw new Error('Unknown identifier: ' + name);
      }
      throw new Error('Unexpected token: ' + t.value);
    }
    const runtimePageNameFallback = () => '';

    const result = parseExpr();
    if (pos < toks.length) throw new Error('Trailing tokens');
    return result;
  } catch (error) {
    if (strict) throw Object.assign(new Error('Cannot evaluate repeater expression: '+error.message), {code:'E_REPEATER_EXPRESSION'});
    const bareTextVariable = body.match(/^text\(\s*(?:(\d+)\s*\+\s*)?([a-zA-Z0-9_]+)\s*\)$/);
    return bareTextVariable ? textVariable(bareTextVariable) : source;
  }
}


// Recalculate declarations in both Studio runtime implementations.
export function refreshRp1Bindings(runtime, document) {
  const computed = document.computed || {};
  for (const [name, config] of Object.entries(computed)) {
    const definition = config?.compute ?? config;
    if (!['count', 'sum'].includes(definition?.op)) {
      runtime.variables[name] = runtime.evaluateExpression(definition);
      continue;
    }
    const explicit = definition.repeater ?? (definition.target && !Object.hasOwn(runtime.datasets,definition.target)
      ? definition.target : null);
    const declaredDataset = definition.dataset ?? (explicit ? null : definition.target);
    const owner = runtime.findAggregateRepeater?.(explicit,declaredDataset);
    const node = owner ?? (explicit ? runtime.findNodeInPage(runtime.currentPageId,explicit) : null);
    // The Repeater's effective dataset can be a private native instance.
    // Selecting "visible" must read that specific owner's sort/filter/page.
    const dataset = (typeof node?.dataset==='string' ? node.dataset : node?.source) ?? declaredDataset ?? node?.id;
    const rows = definition.scope === 'dataset' ? runtime.datasets[dataset] || []
      : owner && runtime.getRepeaterRows ? runtime.getRepeaterRows(owner,dataset) : runtime.getPagedDatasetRows(dataset);
    const field = definition.field ?? definition.expr;
    const value = typeof field === 'string' && !field.startsWith('=') ? { item: field } : field;
    runtime.variables[name] = rows.reduce((sum, row) => {
      if (definition.where != null && !runtime.evaluateExpression(definition.where, row)) return sum;
      return sum + (definition.op === 'count' ? 1 : Number(runtime.evaluateExpression(value, row)));
    }, 0);
  }

  const pageId = runtime.currentPageId;
  const current = document.pages?.find(page => page.id === pageId);
  const bindings = [...Object.values(document.views || {}), ...Object.values(current?.views || {}), ...(current?.bindings || [])];
  for (const view of bindings) {
    if (view.page && view.page !== pageId) continue;
    const dataset = view.source || view.dataset;
    const selector = (view.selector || view.variable || ('selected_' + dataset)).replace(/^\$/, '');
    const chosen = (runtime.datasets[dataset] || []).find(row => row[view.key || 'id'] === runtime.variables[selector]);
    if (!chosen) continue;
    for (const [target, field] of Object.entries(view.fields || view.targets || {})) {
      if (runtime.findNodeInPage(pageId, target)) {
        runtime.textOverrides[runtime.targetKey(target)] = String(chosen[field] ?? '');
      }
    }
  }
}

export function executeRp1DataAction(runtime, action, executed, rowContext) {
  const repeater = runtime.findNodeInPage(runtime.currentPageId, action.target);
  const dataset = typeof repeater?.dataset === 'string' ? repeater.dataset : repeater?.source || repeater?.id;
  if (repeater?.type !== 'repeater' || !Object.hasOwn(runtime.datasets, dataset)) {
    throw Object.assign(new Error('未找到中继器数据源: ' + action.target), { code: 'E_RUNTIME_NODE_NOT_FOUND', target: action.target });
  }
  const rows = runtime.datasets[dataset];
  // The candidate item changes as we traverse a dataset. The caller is the
  // visible row that dispatched the event and must stay fixed for the action.
  const expressionContext = {callerRow:rowContext ? {...rowContext} : null,
    scopePrefix:runtime.interactionScope,strict:true};
  const matches = row => {
    const result=runtime.evaluateExpression(action.where,row,expressionContext);
    if(typeof result!=='boolean') throw Object.assign(new Error('Repeater predicate must return a boolean'),{code:'E_REPEATER_EXPRESSION'});
    return result;
  };
  const viewOnly = ['data-filter','data-clear-filter','data-sort','data-clear-sort','data-page'].includes(action.type);
  const viewHandled = viewOnly && runtime.applyRepeaterView?.(repeater,dataset,action,expressionContext) === true;
  if (!viewHandled) switch (action.type) {
    case 'data-add':
      for (const record of action.rows) {
        const row = Object.fromEntries(Object.entries(record).map(([key, value]) => [key, runtime.evaluateExpression(value, rowContext, expressionContext)]));
        rows.push({ ...row, _rowId: row[repeater.key || 'id'] ?? ('row_' + (rows.length + 1)) });
      }
      break;
    case 'data-update': {
      const updates=rows.filter(matches).map(row=>{
        const updated={...row};
        for(const [key,value] of Object.entries(action.set)) updated[key]=runtime.evaluateExpression(value,updated,expressionContext);
        return [row,updated];
      });
      for(const [row,updated] of updates) Object.assign(row,updated);
      break;
    }
    case 'data-delete': {
      const removed=new Set(rows.filter(matches));
      const remaining=rows.filter(row=>!removed.has(row));
      for (const row of removed) {
        runtime.selectedRows[dataset]?.delete(row._rowId);
        runtime.selectedRows[dataset]?.delete(row.id);
      }
      runtime.datasets[dataset] = remaining;
      break;
    }
    case 'data-filter':
      runtime.datasetFilters[dataset] = { where: action.where, name: action.name, expressionContext };
      runtime.datasetPages[dataset] = 1;
      break;
    case 'data-clear-filter':
      if (!action.name || runtime.datasetFilters[dataset]?.name === action.name) {
        runtime.datasetFilters[dataset] = null;
        runtime.datasetPages[dataset] = 1;
      }
      break;
    case 'data-sort':
      runtime.datasetSorts[dataset] = { field: action.column, order: action.direction === 'descending' ? 'desc' : 'asc' };
      break;
    case 'data-clear-sort':
      runtime.datasetSorts[dataset] = null;
      break;
    case 'data-page':
      runtime._executeDatasetAction({ op: 'page', dataset, page: action.page }, [], rowContext);
      break;
  }
  runtime.invalidateRepeaterRows?.(dataset, action, repeater);
  runtime._refreshDatasetBoundText();
  executed.push({ action: action.type, target: action.target, dataset });
}

// A native form event fires for a changed row value regardless of whether
// the source was the pointer, ItemLoaded, or another authored action.
export function dispatchRowFormChange(runtime, scopedId, before, after, run) {
  const equal=Array.isArray(before)&&Array.isArray(after)
    ? before.length===after.length&&before.every((value,i)=>value===after[i])
    : Object.is(before,after);
  if(equal||!run)return;
  const active=runtime._activeRowFormEvents??=new Set();
  if(active.has(scopedId))throw Object.assign(new Error('Cyclic repeater form change: '+scopedId),{code:'E_REPEATER_FORM_CYCLE'});
  active.add(scopedId);
  try{run();}finally{active.delete(scopedId);}
}

export function executePrototypeInteraction(runtime, spec, executed, { declaredVariables, rowContext } = {}) {
  const evaluate = expr => runtime.evaluateExpression(expr, rowContext);
  const navigate = page => {
    runtime.navigate(page);
    executed.push({ action: 'link', to: page });
  };
  const setVariable = (name, expr) => {
    const value = evaluate(expr);
    if (typeof value === 'number' && !Number.isFinite(value)) {
      throw Object.assign(new Error('变量 ' + name + ' 不能赋值为 NaN 或 Infinity'), {
        code: 'E_TYPE', field: name, expected: 'finite number', actual: String(value),
      });
    }
    const declared = declaredVariables?.[name];
    const initial = declared && typeof declared === 'object' && 'value' in declared ? declared.value : declared;
    if (declared !== undefined && initial !== null && initial !== undefined && typeof value !== typeof initial) {
      throw Object.assign(new Error('变量 ' + name + ' 需要 ' + typeof initial + '，表达式返回 ' + typeof value), {
        code: 'E_TYPE', field: name, expected: typeof initial, actual: typeof value,
      });
    }
    runtime.variables[name] = value;
    runtime._refreshRp1Bindings?.();
    executed.push({ action: 'set-var', name, value });
  };
  const setVisibility = (kind, targetId) => {
    const target = runtime.targetKey(targetId);
    let visible = kind === 'show';
    if (kind === 'toggle') {
      const node = runtime.findNodeInPage(runtime.currentPageId, target);
      const ownVisible = node?.ownVisible ?? (node?.visible !== false && node?.hidden !== true);
      visible = !(runtime.visibility[target] ?? ownVisible);
    }
    runtime.visibility[target] = visible;
    executed.push({ action: kind, target });
  };
  const setText = (targetId, expr) => {
    const target = runtime.targetKey(targetId);
    if (typeof expr === 'string' && expr.includes('dataset.')) {
      runtime.textFormulas[target] = { pageId: runtime.currentPageId, scopePrefix: runtime.interactionScope, expr };
    }
    const text = String(evaluate(expr));
    const node=runtime.findNodeInPage(runtime.currentPageId,target);
    const before=node?.type==='input'?runtime.getWidgetText(target):null;
    if (node?.type === 'input') {
      runtime.inputs[target]=Number.isInteger(node.maxLength)&&node.maxLength>=0?text.slice(0,node.maxLength):text;
    }
    runtime.textOverrides[target] = text;
    executed.push({ action: 'set-text', target, text });
    if(node?.type==='input')runtime.notifyRowFormChange?.(target,before,runtime.inputs[target],executed);
  };

  function applyAction(action) {
    if (!action || typeof action !== 'object') return;
    if (Array.isArray(action)) {
      for (const item of action) visit(item);
      return;
    }
    if (action.setVar && typeof action.setVar === 'object') {
      for (const [name, expr] of Object.entries(action.setVar)) setVariable(name, expr);
    }
    const type = action.type;
    if (['set-var', 'set-variable'].includes(type) || ['set-var', 'set-variable'].includes(action.action)) {
      setVariable(action.name || action.variable, action.value ?? action.expr);
    }
    for (const kind of ['show', 'hide']) {
      const value = action[kind];
      if (!value) continue;
      for (const target of Array.isArray(value) ? value : [value]) setVisibility(kind, target);
    }
    if (['show', 'hide', 'toggle'].includes(type)) setVisibility(type, action.target);
    if(type==='enable'||type==='disable'||type==='focus'){
      const target=runtime.targetKey(action.target), node=runtime.findNodeInPage(runtime.currentPageId,target);
      if(type==='focus'){
        if(node && !node.disabled && !['disabled','loading'].includes(node.state))runtime.focusRequest=target;
      } else {
        runtime.disabledOverrides[target]=type==='disable';
        if(type==='disable'&&runtime.focusRequest===target)runtime.focusRequest=null;
      }
      executed.push({action:type,target});
    }
    if (action.setText && typeof action.setText === 'object') {
      for (const [target, expr] of Object.entries(action.setText)) setText(target, expr);
    }
    if (type === 'set-text') setText(action.target, action.text ?? action.value);
    if (type === 'set-check' && typeof runtime.setChecked === 'function') {
      const rawChk = action.checked !== undefined ? action.checked : action.value;
      const val = rawChk === 'toggle' ? 'toggle' : Boolean(evaluate(rawChk));
      runtime.setChecked(action.target, val, executed);
    }
    if (type === 'set-selected' && typeof runtime.setSelected === 'function') {
      const rawSel = action.selected !== undefined ? action.selected : action.value;
      const val = rawSel === 'toggle' ? 'toggle' : Boolean(evaluate(rawSel));
      runtime.setSelected(action.target, val, executed);
    }
    if (type === 'set-option' && typeof runtime.setOption === 'function') {
      const val = evaluate(action.value ?? action.option ?? action.selected);
      runtime.setOption(action.target, val, executed, {replace:true});
    }

    const panels = action.setPanelState || (type === 'set-panel-state' ? action : null);
    if (panels) for (const item of Array.isArray(panels) ? panels : [panels]) {
      const panel = runtime.targetKey(item.target || item.panel);
      const node = runtime.findNodeInPage(runtime.currentPageId, panel);
      const states = node?.states || [];
      const current = runtime.panelStates[panel] || node?.activeState || node?.activeStateId || states[0]?.id;
      const rawState = item.state ?? item.mode;
      const repeatInterval = Number(item.repeatInterval);
      const hasRepeat = (item.repeat ?? (repeatInterval > 0)) && repeatInterval > 0 && rawState !== 'current';
      const skipFirst = hasRepeat && (item.repeatSkipFirst ?? true);
      let state = current;
      if (rawState === 'current') {
        state = current;
        if (runtime.panelTimers) delete runtime.panelTimers[panel];
      } else if (!skipFirst) {
        if (states.length && ['next', 'toggle', 'flip', 'prev', 'previous'].includes(rawState)) {
          const index = states.findIndex(candidate => candidate.id === current);
          const delta = (rawState === 'prev' || rawState === 'previous') ? -1 : 1;
          const nextIdx = item.loop === false
            ? Math.max(0, Math.min(states.length - 1, index + delta))
            : (index + delta + states.length) % states.length;
          state = states[nextIdx].id;
        } else {
          state = rawState;
        }
      }
      runtime.panelStates[panel] = state;
      if (hasRepeat && runtime.panelTimers) {
        runtime.panelTimers[panel] = {
          panelId: panel,
          intervalMs: repeatInterval,
          direction: (rawState === 'prev' || rawState === 'previous') ? 'previous' : 'next',
          loop: Boolean(item.loop ?? true),
          skipFirst,
          elapsedMs: 0,
          active: true,
        };
      } else if (item.repeat === false && runtime.panelTimers) {
        delete runtime.panelTimers[panel];
      }
      executed.push({ action: 'set-panel-state', panel, state });
      const stateChangeSpec = node?.on?.panelStateChange || node?.on?.stateChange || node?.interactions?.panelStateChange;
      if (stateChangeSpec && state !== current && !runtime._inPanelStateChange) {
        runtime._inPanelStateChange = true;
        try {
          executePrototypeInteraction(runtime, stateChangeSpec, executed, { declaredVariables, rowContext });
        } finally {
          runtime._inPanelStateChange = false;
        }
      }
    }

    if (type === 'move' && typeof runtime.moveWidget === 'function') {
      runtime.moveWidget(action.target, action, executed, { evaluate, rowContext });
    }
    if (['rotate', 'set-opacity', 'bring-to-front', 'send-to-back', 'set-image', 'close-current'].includes(type)) {
      executed.push({ action: type, ...(action.target ? { target: runtime.targetKey(action.target) } : {}) });
    }
    if (type?.startsWith('data-')) executeRp1DataAction(runtime, action, executed, rowContext);
    if (action.datasetAction || type?.startsWith('dataset-') || type?.startsWith('repeater-')) {
      runtime._executeDatasetAction(action.datasetAction || action, executed, rowContext);
    }
    const page = action.link || (type === 'link' || type === 'navigate' ? action.page || action.to || action.target : null);
    if (page) navigate(page);
    if (Array.isArray(action.actions)) for (const item of action.actions) visit(item);
  }

  function visit(current) {
    if (!current) return;
    if (Array.isArray(current)) {
      for (const item of current) visit(item);
    } else if (typeof current === 'string') {
      navigate(current);
    } else if (typeof current === 'object') {
      if (Array.isArray(current.cases)) {
        for (const [caseIndex, branch] of current.cases.entries()) {
          const expression = branch.when ?? branch.if ?? branch.condition;
          const value = expression === undefined || expression === 'else' ? true : evaluate(expression);
          const matched = Boolean(value);
          executed.push({ action: 'condition', caseIndex, expression: expression ?? 'else', value, matched });
          if (matched) {
            applyAction(branch);
            if (branch.break !== false) break;
          }
        }
      } else if (current.when !== undefined || current.if !== undefined) {
        const expression = current.when ?? current.if;
        const value = evaluate(expression);
        const matched = Boolean(value);
        executed.push({ action: 'condition', expression, value, matched });
        if (matched) applyAction(current.then || current);
        else if (current.else) visit(current.else);
      } else {
        applyAction(current);
      }
    }
  }

  visit(spec);
}
