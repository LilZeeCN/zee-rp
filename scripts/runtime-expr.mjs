import { field } from './parse-payload.mjs';

// The frontend owns types and syntax; the backend owns native identities/scopes.
// No source expression string is accepted at this interface.
export function nativeRuntimeValue(ast, ctx, { targetRows = false } = {}) {
  const { obj, newGuid, str, list, ref, dict, bool, nullId, graph, findWidget, globalVariableInfo, pathTo } = ctx;
  if (ast.kind === 'viewport-width') {
    return obj(newGuid(), 'Axure:Expr:StringLiteral', {
      value: str('[[Window.width]]'), 'variable-identifiers': list([]), scope: dict([]),
      'repeater-scope': ref(nullId), TargetRepeaterScope: ref(nullId),
    });
  }
  if (ast.kind === 'aggregate-scan') {
    // A native rule visits every dataset row, including filtered/paginated rows.
    // Its local variables accumulate totals; the rule itself is ALWAYS false,
    // so the enclosing dataset action never deletes or changes a record.
    const locals = ast.aggregates.map((aggregate, index) => {
      const info = globalVariableInfo(aggregate.name);
      const variable = obj(newGuid(), 'Axure:Expr:GlobalVariableLiteral', {
        value: { tag: 17, value: info.pageGuidIndex }, 'is-dummy': bool(false), 'variable-name': str(aggregate.name),
      });
      const value = nativeRuntimeValue({ kind: 'binary', op: '+', valueType: 'number',
        left: { kind: 'variable', name: aggregate.name, valueType: 'number' }, right: aggregate.valAst }, ctx, { targetRows: true });
      const setter = obj(newGuid(), 'Axure:Expr:FCall', {
        'function-name': str('SetGlobalVariableValue'), args: list([ref(variable.id), ref(value.id)]),
      });
      // SetGlobalVariableValue returns undefined. Compare it first so Axure's
      // boolean short circuit never calls getBool(undefined).
      const falseResult = obj(newGuid(), 'Axure:Expr:BinaryExpr', {
        'left-expr': ref(setter.id),
        'right-expr': ref(nativeRuntimeValue({ kind: 'literal', value: true, valueType: 'boolean' }, ctx).id),
        operation: { tag: 5, value: 3 },
      });
      const conditional = aggregate.whereAst ? obj(newGuid(), 'Axure:Expr:BinaryExpr', {
        'left-expr': ref(nativeRuntimeValue(aggregate.whereAst, ctx, { targetRows: true }).id),
        'right-expr': ref(falseResult.id), operation: { tag: 5, value: 1 },
      }) : falseResult;
      return [str(`rp1_sum${index}`), ref(conditional.id)];
    });
    return obj(newGuid(), 'Axure:Expr:StringLiteral', {
      value: str('[[false]]'), 'variable-identifiers': list([]), scope: dict(locals),
      'repeater-scope': ref(nullId), TargetRepeaterScope: ref(nullId),
    });
  }
  if (ast.kind === 'selection-scan') {
    // Visits every repeater row at runtime; when whereAst matches the selected key,
    // writes the row's field values into global selection slots while returning false
    // so the host repeater action never mutates or deletes any row.
    const locals = (ast.assignments || []).map((assign, index) => {
      const info = globalVariableInfo(assign.variable);
      const variable = obj(newGuid(), 'Axure:Expr:GlobalVariableLiteral', {
        value: { tag: 17, value: info.pageGuidIndex }, 'is-dummy': bool(false), 'variable-name': str(assign.variable),
      });
      const value = nativeRuntimeValue(assign.valAst, ctx, { targetRows: true });
      const setter = obj(newGuid(), 'Axure:Expr:FCall', {
        'function-name': str('SetGlobalVariableValue'), args: list([ref(variable.id), ref(value.id)]),
      });
      const falseResult = obj(newGuid(), 'Axure:Expr:BinaryExpr', {
        'left-expr': ref(setter.id),
        'right-expr': ref(nativeRuntimeValue({ kind: 'literal', value: true, valueType: 'boolean' }, ctx).id),
        operation: { tag: 5, value: 3 },
      });
      const conditional = assign.whereAst ? obj(newGuid(), 'Axure:Expr:BinaryExpr', {
        'left-expr': ref(nativeRuntimeValue(assign.whereAst, ctx, { targetRows: true }).id),
        'right-expr': ref(falseResult.id), operation: { tag: 5, value: 1 },
      }) : falseResult;
      return [str(`rp1_sel${index}`), ref(conditional.id)];
    });
    return obj(newGuid(), 'Axure:Expr:StringLiteral', {
      value: str('[[false]]'), 'variable-identifiers': list([]), scope: dict(locals),
      'repeater-scope': ref(nullId), TargetRepeaterScope: ref(nullId),
    });
  }
  const scope = [], identifiers = [], reads = new Map();
  let dataId = null;
  let lvarIndex = 0;
  let litIndex = 0;
  const allocatedLocals = new Set();
  const nextLocalName = (preferred = null) => {
    if (preferred && /^[A-Za-z_][A-Za-z0-9_]*$/.test(preferred) && !allocatedLocals.has(preferred.toLowerCase())) {
      allocatedLocals.add(preferred.toLowerCase());
      return preferred;
    }
    do {
      lvarIndex += 1;
    } while (allocatedLocals.has(`lvar${lvarIndex}`));
    const name = `LVAR${lvarIndex}`;
    allocatedLocals.add(name.toLowerCase());
    return name;
  };
  // Only keywords/built-in objects that cannot be referenced directly as a
  // document global variable need LVAR aliasing; Axure variables.js resolves
  // declared globalVariables before fallback clock names (hours/minutes/day...).
  const AXURE_RESERVED_GLOBALS = new Set([
    'pagename', 'now', 'gendate', 'dragx', 'dragy', 'totaldragx', 'totaldragy', 'dragtime',
    'math', 'date', 'window', 'this', 'item', 'targetitem', 'repeater', 'target', 'cursor',
    'true', 'false', 'null', 'undefined', 'nan', 'infinity', 'string', 'number', 'boolean', 'array', 'object',
  ]);
  const quote = value => {
    if (typeof value === 'string' && /[\[\]]/.test(value) && !/(\[\[|\]\])/.test(value)) {
      const key = `str:${value}`;
      if (reads.has(key)) return reads.get(key);
      litIndex += 1;
      const alias = nextLocalName(`TXT${litIndex}`);
      const lit = obj(newGuid(), 'Axure:Expr:StringLiteral', {
        value: str(value), 'variable-identifiers': list([]), scope: dict([]),
        'repeater-scope': ref(nullId), TargetRepeaterScope: ref(nullId),
      });
      scope.push([str(alias), ref(lit.id)]);
      reads.set(key, alias);
      return alias;
    }
    return JSON.stringify(value).replace(/[\[\]\u2028\u2029]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4,'0')}`);
  };
  const widgetKey = locator => typeof locator === 'object' ? JSON.stringify(locator) : locator;
  // Axure sto.js / expr.js natively coerce operands for arithmetic (- * / % < <= > >=),
  // addition (+ tries Number first), booleans (_getBool), and SetRichText (ToString).
  // Avoid wrapping variables/numbers in mechanical ((x)*1) noise.
  const coerce = (expression, type, sourceKind = 'computed') => {
    if (type === 'boolean' && sourceKind === 'widget') {
      return `((${expression}).toString().toLowerCase()=='true')`;
    }
    return expression;
  };
  const needsNumberParen = node => node.kind === 'literal' || node.kind === 'binary' || node.kind === 'call';
  const wrapRecv = (node, rendered) => {
    if (node.kind === 'variable' || node.kind === 'widget' || node.kind === 'item') return rendered;
    return `(${rendered})`;
  };
  const render = node => {
    if (node.kind === 'literal') return quote(node.value);
    if (node.kind === 'global') return node.name;
    if (node.kind === 'binary') return `(${render(node.left)} ${node.op} ${render(node.right)})`;
    if (node.kind === 'call') {
      const args = node.args.map(arg => (node.fn === 'isOver' || node.fn === 'isNotOver') ? arg : render(arg)), a = args[0];
      const ra = node.args[0] ? wrapRecv(node.args[0], a) : a;
      switch (node.fn) {
        case 'text': {
          const arg0 = node.args[0];
          if (arg0 && (arg0.valueType === 'text' || arg0.kind === 'variable')) return a;
          return `${ra}.toString()`;
        }
        case 'number': {
          const arg0 = node.args[0];
          if (arg0?.kind === 'literal' && typeof arg0.value === 'number') return String(arg0.value);
          if (arg0?.kind === 'variable' && arg0.valueType === 'number') return a;
          return `((${a})*1||0)`;
        }
        case 'not': return `(!(${a}))`;
        case 'concat': {
          const arg0 = node.args[0];
          const first = ((arg0?.kind === 'literal' && typeof arg0.value === 'string') || arg0?.fn === 'text' || a.endsWith('.toString()')) ? a : `${ra}.toString()`;
          return `${first}.concat(${args.slice(1).join(',')})`;
        }
        case 'nowMs': return 'Now.getTime()';
        case 'dateParse': return `Date.parse(${a})`;
        case 'dateUTC': return `Date.UTC(${args.join(',')})`;
        case 'nowYear': return 'Now.getFullYear()';
        case 'nowMonth': return 'Now.getMonth()';
        case 'nowDay': return 'Now.getDate()';
        case 'nowWeekday': return 'Now.getDay()';
        case 'nowDayOfWeek': return 'Now.getDayOfWeek()';
        case 'nowMonthName': return 'Now.getMonthName()';
        case 'nowHours': return 'Now.getHours()';
        case 'nowMinutes': return 'Now.getMinutes()';
        case 'nowSeconds': return 'Now.getSeconds()';
        case 'nowMilliseconds': return 'Now.getMilliseconds()';
        case 'nowTimezoneOffset': return 'Now.getTimezoneOffset()';
        case 'nowISOString': return 'Now.toISOString()';
        case 'nowLocaleDate': return 'Now.toLocaleDateString()';
        case 'nowLocaleTime': return 'Now.toLocaleTimeString()';
        case 'nowAddYears': return `Now.addYears(${a}).getTime()`;
        case 'nowAddMonths': return `Now.addMonths(${a}).getTime()`;
        case 'nowAddDays': return `Now.addDays(${a}).getTime()`;
        case 'nowAddHours': return `Now.addHours(${a}).getTime()`;
        case 'nowAddMinutes': return `Now.addMinutes(${a}).getTime()`;
        case 'nowAddSeconds': return `Now.addSeconds(${a}).getTime()`;
        case 'nowAddMs': return `Now.addMilliseconds(${a}).getTime()`;
        case 'fixed': return `${ra}.toFixed(${args[1]})`;
        case 'lower': return `${ra}.toLowerCase()`;
        case 'upper': return `${ra}.toUpperCase()`;
        case 'trim': return `${ra}.trim()`;
        case 'length': return `${ra}.length`;
        case 'indexOf': return args.length > 2 ? `${ra}.indexOf(${args[1]},${args[2]})` : `${ra}.indexOf(${args[1]})`;
        case 'lastIndexOf': return args.length > 2 ? `${ra}.lastIndexOf(${args[1]},${args[2]})` : `${ra}.lastIndexOf(${args[1]})`;
        case 'charAt': return `${ra}.charAt(${args[1]})`;
        case 'charCodeAt': return `${ra}.charCodeAt(${args[1]})`;
        case 'contains': return `(${ra}.indexOf(${args[1]})>=0)`;
        case 'startsWith': return `(${ra}.indexOf(${args[1]})==0)`;
        case 'endsWith': return `(${ra}.length>=${wrapRecv(node.args[1], args[1])}.length&&${ra}.slice(${ra}.length-${wrapRecv(node.args[1], args[1])}.length)==${args[1]})`;
        case 'remove': return `${ra}.replace(${args[1]},"")`;
        case 'replace': return `${ra}.replace(${args[1]},${args[2]})`;
        case 'slice': return args.length > 2 ? `${ra}.slice(${args[1]},${args[2]})` : `${ra}.slice(${args[1]})`;
        case 'substr': return args.length > 2 ? `${ra}.substr(${args[1]},${args[2]})` : `${ra}.substr(${args[1]})`;
        case 'left': return `${ra}.slice(0,Math.max(0,${args[1]}))`;
        case 'right': return `${ra}.slice(Math.max(0,${ra}.length-Math.max(0,${args[1]})))`;
        case 'abs': return `Math.abs(${a})`;
        case 'round': {
          const numExpr = (node.args[0]?.kind === 'literal' && typeof node.args[0].value === 'number') ? a : `((${a})*1)`;
          return `Math.floor(${numExpr}+0.5)`;
        }
        case 'floor': return `Math.floor(${a})`;
        case 'ceil': return `Math.ceil(${a})`;
        case 'min': return `Math.min(${args.join(',')})`;
        case 'max': return `Math.max(${args.join(',')})`;
        case 'random': return 'Math.random()';
        case 'pow': return `Math.pow(${args[0]},${args[1]})`;
        case 'sqrt': return `Math.sqrt(${a})`;
        case 'log': return `Math.log(${a})`;
        case 'exp': return `Math.exp(${a})`;
        case 'sin': return `Math.sin(${a})`;
        case 'cos': return `Math.cos(${a})`;
        case 'tan': return `Math.tan(${a})`;
        case 'asin': return `Math.asin(${a})`;
        case 'acos': return `Math.acos(${a})`;
        case 'atan': return `Math.atan(${a})`;
        case 'atan2': return `Math.atan2(${args[0]},${args[1]})`;
        case 'isOver':
        case 'isNotOver': {
          const nameA = node.args[0]?.name;
          const nameB = node.args[1]?.name;
          const key = `spatial:${node.fn}:${widgetKey(nameA)}:${widgetKey(nameB)}`;
          if (reads.has(key)) return reads.get(key);
          const rectCall = wName => {
            const w = findWidget(wName);
            const path = pathTo(w.id);
            const lit = obj(newGuid(), 'Axure:Expr:DiagramObjectPathLiteral', { value: ref(path.id) });
            return obj(newGuid(), 'Axure:Expr:FCall', { 'function-name': str('GetWidgetRectangles'), args: list([ref(lit.id)]) });
          };
          const rectA = rectCall(nameA);
          const rectB = rectCall(nameB);
          const alias = nextLocalName();
          const spatialCall = obj(newGuid(), 'Axure:Expr:FCall', {
            'function-name': str(node.fn === 'isOver' ? 'IsOver' : 'IsNotOver'),
            args: list([ref(rectA.id), ref(rectB.id)]),
          });
          scope.push([str(alias), ref(spatialCall.id)]);
          reads.set(key, alias);
          return alias;
        }
        default: throw new Error(`Unknown runtime function ${node.fn}`);
      }
    }
    if (node.kind === 'item') {
      const rep = findWidget(node.repeater);
      const data = graph.objects.get(field(rep.body,'Data')?.value);
      if (rep.sourceGraph || !data) throw new Error('Repeater expressions require their owning native record');
      if (dataId !== null && dataId !== data.id) throw new Error('Cannot mix Repeater row scopes');
      dataId = data.id;
      const column = (field(data.body,'columns')?.items ?? []).map(r=>graph.objects.get(r.value)).find(c=>field(c.body,'name')?.text===node.field);
      if (!column) throw new Error(`Unknown native row field ${node.field}`);
      identifiers.push({ id:field(column.body,'variable-id').value, name:`${targetRows?'TargetTargetItem':'Item'}.${node.field}`, target:targetRows });
      return `${targetRows?'TargetItem':'Item'}.${node.field}`;
    }
    if (node.kind !== 'variable' && node.kind !== 'widget') throw new Error(`Unknown runtime value ${node.kind}`);
    const geomProps = ['x', 'y', 'left', 'right', 'top', 'bottom', 'width', 'height'];
    if (node.kind === 'variable') {
      const key = `variable:${node.name}`;
      if (reads.has(key)) return reads.get(key);
      const info = globalVariableInfo(node.name);
      const safeDirect = /^[A-Za-z_][A-Za-z0-9_]*$/.test(node.name) && !AXURE_RESERVED_GLOBALS.has(node.name.toLowerCase());
      if (safeDirect) {
        identifiers.push({ id: info.pageGuidIndex, name: node.name, target: false });
        reads.set(key, node.name);
        return node.name;
      }
      const alias = nextLocalName(node.localName);
      const variable = obj(newGuid(),'Axure:Expr:GlobalVariableLiteral', {
        value:{tag:17,value:info.pageGuidIndex}, 'is-dummy':bool(false), 'variable-name':str(node.name),
      });
      const read = obj(newGuid(),'Axure:Expr:FCall',{'function-name':str('GetGlobalVariableValue'),args:list([ref(variable.id)])});
      identifiers.push({id:info.pageGuidIndex,name:alias,target:false});
      scope.push([str(alias),ref(read.id)]); reads.set(key,alias);
      return alias;
    }
    const widget = findWidget(node.name);
    const isChoice = ['Axure:DiagramObject:ComboBox', 'Axure:DiagramObject:ListBox'].includes(widget.className);
    const isCheck = ['Axure:DiagramObject:Checkbox', 'Axure:DiagramObject:RadioButton'].includes(widget.className);
    const accessor = node.accessor ?? (isCheck ? 'checked' : 'value');
    if (!['checked', 'selected', 'value', 'text', 'state', ...geomProps].includes(accessor)) throw new Error(`Unknown widget accessor ${accessor}`);
    const getter = accessor === 'state' ? 'GetPanelState'
      : geomProps.includes(accessor) ? 'GetWidget'
      : accessor === 'checked' || accessor === 'selected' ? 'GetCheckState'
      : accessor === 'value' && isChoice ? 'GetSelectedOption' : 'GetWidgetText';
    const key = `widget:${widgetKey(node.name)}:${getter}:${node.localName || ''}`;
    const formatAlias = alias => getter === 'GetWidget' ? `${alias}.${accessor}` : alias;
    if (reads.has(key)) return coerce(formatAlias(reads.get(key)), node.valueType, getter === 'GetWidgetText' ? 'widget' : 'computed');
    const alias = nextLocalName(node.localName);
    const path = pathTo(widget.id);
    const literal = obj(newGuid(),'Axure:Expr:DiagramObjectPathLiteral',{value:ref(path.id)});
    const read = obj(newGuid(),'Axure:Expr:FCall',{'function-name':str(getter),args:list([ref(literal.id)])});
    scope.push([str(alias),ref(read.id)]); reads.set(key,alias);
    return coerce(formatAlias(alias), node.valueType, getter === 'GetWidgetText' ? 'widget' : 'computed');
  };
  const expression = render(ast);
  const value = obj(newGuid(),'Axure:Expr:StringLiteral',{
    value:str(`[[${expression}]]`), 'variable-identifiers':list([]), scope:dict(scope),
    'repeater-scope':ref(!targetRows && dataId!==null?dataId:nullId), TargetRepeaterScope:ref(targetRows && dataId!==null?dataId:nullId),
  });
  field(value.body,'variable-identifiers').items = identifiers.map(info=>ref(obj(newGuid(),'Axure:Expr:TextVariableIdentifier',{
    Id:{tag:17,value:info.id},Name:str(info.name),Expr:ref(value.id),TargetOverride:bool(info.target),
  }).id));
  return value;
}
