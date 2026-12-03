// Turn ordinary typed predicates into the tree Axure's Condition Builder edits.
// Never approximate an unsupported expression: leave it on the existing formula path.
const TEXT_INPUTS = new Set(['Axure:DiagramObject:TextBox', 'Axure:DiagramObject:TextArea']);
const CHOICES = new Set(['Axure:DiagramObject:ComboBox', 'Axure:DiagramObject:ListBox']);
const CHECKS = new Set(['Axure:DiagramObject:Checkbox', 'Axure:DiagramObject:RadioButton']);
const TEXT_SHAPES = new Set(['Axure:DiagramObject:VectorShape']);
const unsafeText = /\[\[|\]\]|[\r\n]/u;

export function editableCondition(when, widgetType) {
  const truth = when.right?.runtime;
  if (when.op !== '==' || truth?.kind !== 'literal' || truth.value !== true) return when;
  function textSide(node) {
    if (node?.kind === 'literal' && typeof node.value === 'string' && !unsafeText.test(node.value))
      return { value: node.value };
    if (node?.valueType !== 'text') return null;
    if (node.kind === 'variable') return { variable: node.name };
    if (node.kind !== 'widget') return null;
    const type = widgetType(node.name);
    if (node.accessor === 'state' && type === 'Axure:DiagramObject:DynamicPanel')
      return { widget: node.name, fn: 'GetPanelState' };
    if (!['value', 'text'].includes(node.accessor ?? 'value')) return null;
    if (CHOICES.has(type) && node.accessor === 'value') return { widget: node.name, fn: 'GetSelectedOption' };
    return TEXT_INPUTS.has(type) || TEXT_SHAPES.has(type) || CHOICES.has(type)
      ? { widget: node.name, fn: 'GetWidgetText' } : null;
  }
  function checkSide(node) {
    if (node?.kind === 'literal' && typeof node.value === 'boolean') return { value: node.value };
    if (node?.kind === 'widget' && node.valueType === 'boolean' &&
        node.accessor === 'checked' && CHECKS.has(widgetType(node.name))) {
      return { widget: node.name, fn: 'GetCheckState' };
    }
    return null;
  }
  function widgetLength(node) {
    if (node?.kind !== 'call' || node.fn !== 'length' || node.args?.length !== 1) return null;
    const w = node.args[0];
    return w?.kind === 'widget' && w.valueType === 'text' &&
      ['value', 'text'].includes(w.accessor ?? 'value') && TEXT_INPUTS.has(widgetType(w.name))
      ? { widget: w.name, fn: 'GetWidgetValueLength' } : null;
  }
  function numericLiteral(node) {
    return node?.kind === 'literal' && Number.isSafeInteger(node.value) && node.value >= 0
      ? { value: node.value } : null;
  }
  function predicate(ast) {
    if (!ast) return null;
    if (ast.kind === 'widget' || (ast.kind === 'call' && ast.fn === 'not' && ast.args?.length === 1)) {
      const left = checkSide(ast.kind === 'widget' ? ast : ast.args[0]);
      return left?.widget ? { left, op: '==', right: { value: ast.kind === 'widget' } } : null;
    }
    if (ast.kind !== 'binary') return null;
    const { op } = ast;
    if (['&&', '||'].includes(op)) {
      const left = predicate(ast.left), right = predicate(ast.right);
      return left && right ? { left, op, right } : null;
    }
    if (!['==', '!=', '<', '<=', '>', '>='].includes(op)) return null;
    if (['==', '!='].includes(op)) {
      for (const lower of [textSide, checkSide]) {
        const left = lower(ast.left), right = lower(ast.right);
        if (left && right) return { left, op, right };
      }
    }
    const left = widgetLength(ast.left), right = numericLiteral(ast.right);
    if (left && right) return { left, op, right };
    const lhs = numericLiteral(ast.left), rhs = widgetLength(ast.right);
    if (lhs && rhs) {
      // Axure's condition UI keeps the widget property on the left.
      const inverse = { '<': '>', '<=': '>=', '>': '<', '>=': '<=' };
      return { left: rhs, op: inverse[op] ?? op, right: lhs };
    }
    return null;
  }
  return predicate(when.left?.runtime) ?? when;
}
