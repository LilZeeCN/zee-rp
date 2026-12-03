// Turn ordinary typed predicates into the tree Axure's Condition Builder edits.
// Never approximate an unsupported expression: leave it on the existing formula path.
const TEXT_INPUTS = new Set(['Axure:DiagramObject:TextBox', 'Axure:DiagramObject:TextArea']);
const CHOICES = new Set(['Axure:DiagramObject:ComboBox', 'Axure:DiagramObject:ListBox']);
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
  function predicate(ast) {
    if (ast?.kind !== 'binary') return null;
    const equality = ['==', '!='].includes(ast.op);
    if (!equality && !['&&', '||'].includes(ast.op)) return null;
    const lower = equality ? textSide : predicate;
    const left = lower(ast.left), right = lower(ast.right);
    return left && right ? { left, op: ast.op, right } : null;
  }
  return predicate(when.left?.runtime) ?? when;
}
