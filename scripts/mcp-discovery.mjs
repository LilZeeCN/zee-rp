// Only the server's full public catalog supplies names, schemas and dispatch targets.
// Keywords and examples are presentation data. They never resolve a command to run.
export const discoveryTools = [
  {
    name: 'discover_tools',
    description: '无参列出全部能力。用 name 查参数和示例，或用 intent 中英文检索。同会话用 invoke_tool 调用。',
    inputSchema: { type: 'object', properties: {
      name: { type: 'string', minLength: 1, maxLength: 80 },
      intent: { type: 'string', minLength: 1, maxLength: 512 },
    }, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'invoke_tool',
    description: '按 discover_tools 返回的准确名称和参数执行。可能写文件或操作宿主。',
    inputSchema: { type: 'object', properties: {
      name: { type: 'string', minLength: 1, maxLength: 80 }, arguments: { type: 'object' },
    }, required: ['name', 'arguments'], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
  },
];

export const discoveryInstructions = 'Prefer listed tools. For any missing tool or nested inputs, use discover_tools({name}) for its schema and example, or discover_tools({intent}) to search. Call invoke_tool({name,arguments}) in this session. No profile change or restart is needed.';

const usage = {
  studio_scenario: '文字断言按节点 ID 组织，例如 expect.text = {status:"已发货"}。hitTest:true 才检查真实指针。',
  verify_prototype: '文字断言用 target 指定元件，expect.text 传预期文本。',
  studio_export: '异步代码导出使用操作目录，省略 outDir。需要自定义路径时使用同步导出。',
  studio_open_project: '需要 hostSession 嵌套参数时，查询 studio_describe({topic:"workflow"})。',
  rp_command: '先用 action:"describe" 与 command 查询具体命令参数。',
  preview_prototype: '使用自己的 Ego Lite 测试空间 ID 和可访问的预览页面，output 为新 JSON 报告。',
};

const examples = {
  export_prototype: ['官方导出 官方html export html', { rp: 'app.rp', output: 'html' }],
  verify_prototype: ['浏览器 官方验收 验证 chrome verify replay', { rp: 'app.rp', steps: [{ action: 'click', target: 'submit' }, { action: 'expect', target: 'status', expect: { text: '已发货' } }] }],
  preview_prototype: ['预览 ego lite preview', { source: 'app.rp1', output: 'preview.json', spaceId: 1, steps: [{ action: 'click', target: 'submit' }] }],
  prototype_recipe: ['配方 样稿 做法 recipe', {}],
  diagnose_prototype: ['诊断 编译错误 表达式 能力矩阵 体检 diagnose capabilities expressions', { mode: 'capabilities', topic: 'summary' }],
  runtime_info: ['版本 指纹 环境 宿主 version runtime', {}],
  revise_prototype: ['改稿 源码改稿 revise revision', { source: 'app.rp1', rp: 'app.rp', dryRun: true, operations: [{ op: 'replace', target: 'title', property: 'text', value: '订单' }] }],
  generate_prototype: ['新稿 生成原型 创建原型 html设计 generate create', { output: 'app.rp', design: { html: '<h1>订单</h1>', viewport: { width: 390, height: 844 } } }],
  sync_prototype: ['反编译 逆向 同步 漂移 decompile sync', { mode: 'decompile', rp: 'app.rp', outSource: 'lifted.rp1', output: 'lifted.rp' }],
  generate_from_image: ['截图还原 图片还原 截图转 图片转 看图 复刻 临摹 截图生成 还原截图 还原图片 screenshot image reconstruct', { image: 'screen.png', output: 'app.rp' }],
  axure_open: ['打开原生 打开rp 打开已有 打开现有 打开文件 工作副本 open', { path: 'app.rp' }],
  axure_save: ['另存 保存 保存副本 去命名 清理 save', { as: 'copy.rp' }],
  rp_inspect: ['读取 检查 检视 查看 结构 元件 定位 交互 inspect read locate interactions', { view: 'state' }],
  rp_patch: ['原生修改 修改 编辑 改字 改名 替换文字 补丁 样式 批量 patch edit modify rename', { source: 'app.rp', output: 'edited.rp', target: 'title', text: '订单' }],
  rp_command: ['底层命令 原生命令 添加交互 修改交互 增加交互 写入交互 command add-interaction', { action: 'describe', command: 'add-interaction' }],
  studio_open_project: ['打开工程 画布工程 project', { action: 'list' }],
  studio_describe: ['工作流 契约 用法 workflow help', { topic: 'workflow' }],
  studio_command: ['画布命令 修改画布 画布编辑 事务', { baseRevision: 0, idempotencyKey: 'title-1', pageId: 'home', commands: [{ type: 'setText', nodeId: 'title', text: '订单' }] }],
  studio_inspect: ['查询画布 查找节点 查画布 nodes', { view: 'nodes' }],
  studio_screenshot: ['画布截图 截取画板 截屏 screenshot', { pageId: 'home', includeImage: true }],
  studio_export: ['画布导出 工程包 导出代码 bundle', { format: 'code', outDir: 'web' }],
  studio_history: ['撤销 回退 恢复 历史 redo undo history', { action: 'list' }],
  studio_stage: ['阶段 规划 约束 参考包 planning stage', { stage: 'review', target: { pageId: 'home' } }],
  studio_design: ['审图 审查 视觉 构图 布局 探索 design review explore', { action: 'review', pageId: 'home' }],
  studio_scenario: ['点击 指针 交互验收 遮挡 命中 场景 hittest pointer scenario click', { hitTest: true, steps: [{ action: 'click', target: 'submit', expect: { text: { status: '已发货' } } }] }],
  studio_media: ['裁剪 裁切 素材 摄影 图片裁剪 crop media', { sourcePath: 'photo.jpg', crops: [{ w: 320, h: 180 }] }],
  studio_merge: ['分支 合并 回填 协作 merge sync_native', { kind: 'merge', mode: 'preview', baseRevision: 1, theirsCommands: [{ type: 'setText', nodeId: 'title', text: '订单' }] }],
  studio_operations: ['长任务 批注 评论 annotations operations', { action: 'list' }],
  gui_roundtrip: ['保存重开 重开 编辑器 往返 roundtrip reopen gui', { source: 'app.rp', output: 'reopened.rp' }],
  jobs: ['异步 任务 事件 取消 jobs events cancel', { action: 'list' }],
};

function score(tool, query) {
  const words = new Set(query.match(/[a-z0-9_-]+/g) ?? []);
  const compact = query.replace(/[\s.]+/g, '');
  if (words.has(tool.name)) return 1000;
  const aliases = examples[tool.name]?.[0] ?? '';
  let points = 0;
  for (const term of aliases.split(' ')) {
    if (words.has(term) || (/[\u4e00-\u9fff]/.test(term) && compact.includes(term))) points += term.length;
  }
  return points || (tool.description.toLowerCase().includes(query) || tool.name.includes(query) ? 1 : 0);
}

export function routeToolCall(directNames, name, args) {
  return directNames.has(name) ? { tool: name, arguments: args }
    : { tool: 'invoke_tool', arguments: { name, arguments: args } };
}

export function discoverTools(catalog, directNames, { name, intent }) {
  if ((name && intent) || name?.trim() === '' || intent?.trim() === '') {
    throw Object.assign(new Error('只传 name 或 intent，无参列出目录。'), { code: 'E_DISCOVERY_QUERY' });
  }
  const query = name ?? intent?.trim().toLowerCase();
  if (name && !catalog.has(name)) throw unknownTool(name);
  const detailed = Boolean(query);
  const matches = !detailed ? [...catalog.values()] : catalog.has(query) ? [catalog.get(query)]
    : [...catalog.values()].map(tool => ({ tool, score: score(tool, query) }))
      .filter(item => item.score > 0).sort((a, b) => b.score - a.score).slice(0, 3).map(item => item.tool);
  return {
    total: catalog.size,
    tools: matches.map(tool => {
      const direct = directNames.has(tool.name);
      const summary = { name: tool.name, description: tool.description, direct };
      if (!detailed) return summary;
      const args = examples[tool.name]?.[1];
      return {
        ...summary, inputSchema: tool.inputSchema, annotations: tool.annotations, usage: usage[tool.name],
        example: routeToolCall(directNames, tool.name, args),
      };
    }),
    nextAction: !matches.length ? '用 discover_tools({}) 浏览目录，再按 name 查询。'
      : !detailed ? '用 discover_tools({name}) 查询参数和示例。'
        : '替换示例中的文件路径、工程和目标。direct=false 时用 invoke_tool({name,arguments})。',
  };
}

export function unknownTool(name) {
  return Object.assign(new Error(`未知业务工具 "${name}"。用 discover_tools({}) 查询可用名称。`), { code: 'E_UNKNOWN_TOOL' });
}
