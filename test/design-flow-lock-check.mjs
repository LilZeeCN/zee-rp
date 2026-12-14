// 默认新设计流程锁定为「先自由 HTML，再冻结，再映射原生」。
// 任何把旧 brief / 任务决策流程重新放回模型可见入口的改动，都会在这里失败。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mcpInstructions } from '../scripts/authoring-workflow.mjs';
import { listMcpTools, jobTools, MCP_PROFILES } from '../scripts/mcp-tools.mjs';
import {
  DESIGN_FLOW_INSTRUCTIONS,
  GENERATE_PROTOTYPE_DESCRIPTION,
  RETIRED_DEFAULT_FLOW_PATTERNS,
  isDefaultFlowTextClean,
} from '../scripts/design-flow-contract.mjs';

const generate = () => listMcpTools({ profile: 'full' }).find(tool => tool.name === 'generate_prototype');
const modelVisibleTexts = () => [
  ['mcpInstructions', mcpInstructions],
  ...listMcpTools({ profile: 'full' }).map(tool => [`tool:${tool.name}`, `${tool.description ?? ''}\n${JSON.stringify(tool.inputSchema ?? {})}`]),
  ...jobTools.map(tool => [`job:${tool.name}`, `${tool.description ?? ''}\n${JSON.stringify(tool.inputSchema ?? {})}`]),
];

test('MCP instructions are exactly the canonical HTML-first flow', () => {
  assert.equal(mcpInstructions, DESIGN_FLOW_INSTRUCTIONS.join(' '));
  assert.match(mcpInstructions, /first freely design ordinary HTML\/CSS\/SVG/);
  assert.match(mcpInstructions, /freeze original bytes and measured geometry/);
  assert.match(mcpInstructions, /studio_describe\(html-design,draft,name\)/);
  assert.equal(isDefaultFlowTextClean(mcpInstructions), true);
});

test('generate_prototype advertises the freeze-first design input and no competing default', () => {
  const tool = generate();
  assert.equal(tool.description, GENERATE_PROTOTYPE_DESCRIPTION);
  assert.equal(tool.inputSchema.required?.length, 1);
  assert.deepEqual(tool.inputSchema.required, ['output']);
  assert.equal(tool.inputSchema.additionalProperties, false);
  assert.ok(Object.hasOwn(tool.inputSchema.properties, 'design'));
  for (const retired of ['brief', 'legacyBrief', 'director']) {
    assert.equal(Object.hasOwn(tool.inputSchema.properties, retired), false, `${retired} must not be advertised`);
  }
  assert.equal(JSON.stringify(tool.inputSchema).includes('anyOf:[{"required":["brief"]}'), false);
  const visible = `${tool.description}\n${JSON.stringify(tool.inputSchema.properties)}`;
  for (const pattern of RETIRED_DEFAULT_FLOW_PATTERNS) assert.doesNotMatch(visible, pattern);
});

test('no model-visible tool description or schema mentions the retired brief-by-default flow', () => {
  for (const [where, text] of modelVisibleTexts()) {
    for (const pattern of RETIRED_DEFAULT_FLOW_PATTERNS) {
      assert.doesNotMatch(text, pattern, `${where} exposes retired default flow ${pattern}`);
    }
  }
});

test('every MCP profile exposes the same HTML-first generate_prototype contract', () => {
  for (const profile of Object.keys(MCP_PROFILES)) {
    const tool = listMcpTools({ profile }).find(item => item.name === 'generate_prototype');
    if (!tool) continue;
    assert.equal(tool.description, GENERATE_PROTOTYPE_DESCRIPTION, `${profile}`);
    assert.equal(Object.hasOwn(tool.inputSchema.properties, 'brief'), false, `${profile}`);
  }
});
