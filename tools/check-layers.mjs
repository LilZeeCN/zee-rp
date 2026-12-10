#!/usr/bin/env node
// 分层门禁(figcraft "cargo xtask layers" 的等价物):
//   A. studio/** 静态 import 图及浏览器字面量动态 import 必须无环；服务端延迟动态环仅允许已审白名单
//   B. web/ 前端(浏览器侧)不得 import Node 内建模块;相对/URL 绝对引用仅指向同构模块
//   C. 核心层(core)不得反向依赖命令层/服务层/特性层(figcraft L0-L6 方向约束的 JS 落地)
//   D. scripts/mcp-tools.mjs 对 studio 的引用面冻结在 mcp-contract（发现）、mcp-adapter（执行）与 schema-validation（校验）
//   E. web/src/** 必须保持外部 CDP/截图全局契约 window.__STUDIO_*
//   F. scripts/proto_engine/*.py 与 scripts/rplang/*.py 内部相对依赖必须为严格无环 DAG
// 违例即非零退出;新增分层约束先改本文件并说明理由,再进 CI。
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { join, dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const STUDIO = join(ROOT, 'studio');
const WEB = join(STUDIO, 'web');
const WEB_SHARED = new Set(['clipboard.mjs', 'visual-style.mjs', 'vector-paths.mjs'].map(file => join(STUDIO, file)));
const NODE_BUILTINS = new Set(builtinModules);
const isWeb = file => file.startsWith(WEB + sep);
const violations = [];

// ---- 收集 studio 下全部 .mjs ----
function listMjs(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (name === 'node_modules') continue;
    let isDir = false;
    try { isDir = statSync(p).isDirectory(); } catch { continue; }
    if (isDir) out.push(...listMjs(p));
    else if (name.endsWith('.mjs')) out.push(p);
  }
  return out;
}
const studioFiles = listMjs(STUDIO);
// 诊断里的路径统一用 '/'（Windows 的 '\' 会让按路径匹配的断言与文档链接失真）。
const rel = p => p.slice(ROOT.length + 1).split(sep).join('/');

// ---- 收集静态声明、无绑定导入和字面量动态 import ----
function importsOf(file) {
  const text = readFileSync(file, 'utf8');
  const entries = [
    ...Array.from(text.matchAll(/\b(?:from\s+|import\s*)['"]([^'"\r\n]+)['"]/g), match => ({ spec: match[1], dynamic: false })),
    ...Array.from(text.matchAll(/\bimport\s*\(\s*['"]([^'"\r\n]+)['"]\s*\)/g), match => ({ spec: match[1], dynamic: true })),
  ];
  return entries.map(entry => {
    const { spec } = entry;
    if (spec.startsWith('node:') || NODE_BUILTINS.has(spec)) return { ...entry, node: true };
    let candidates = [];
    if (spec.startsWith('.')) {
      const abs = resolve(dirname(file), spec);
      candidates = [abs, `${abs}.mjs`, join(abs, 'index.mjs')];
    } else if (spec.startsWith('/')) {
      candidates = [join(WEB, spec), join(STUDIO, spec)];
    }
    const target = candidates.find(path => path.endsWith('.mjs') && existsSync(path));
    return { ...entry, target };
  });
}
const moduleImports = new Map(studioFiles.map(file => [file, importsOf(file)]));

// ---- A. 全部静态引用和浏览器字面量动态 import 环检测 ----
// 前端由 main.mjs 装配，禁止通过延迟加载引入环；服务端延迟环仅允许下方的已审白名单。
const graph = new Map(); // file -> Set(static targets)
for (const f of studioFiles) {
  const browserModule = isWeb(f) || WEB_SHARED.has(f);
  const targets = moduleImports.get(f).filter(imp => imp.target && (!imp.dynamic || browserModule)).map(imp => imp.target);
  graph.set(f, new Set(targets));
}
const color = new Map(); // 0 未访问 1 在栈 2 完成
function dfs(u, stack) {
  color.set(u, 1);
  for (const v of graph.get(u) || []) {
    if ((color.get(v) ?? 0) === 1) violations.push(`A 循环依赖: ${rel(u)} -> ${rel(v)}(栈:${[...stack, rel(u)].join(' -> ')})`);
    else if ((color.get(v) ?? 0) === 0) dfs(v, [...stack, rel(u)]);
  }
  color.set(u, 2);
}
for (const f of studioFiles) if ((color.get(f) ?? 0) === 0) dfs(f, []);

// ---- A2. 服务端延迟动态 import 环白名单 ----
const ALLOWED_LAZY_CYCLES = new Set([
  'studio/candidate-explorations.mjs -> studio/server.mjs -> studio/candidate-explorations.mjs',
  'studio/candidate-explorations.mjs -> studio/server.mjs -> studio/operations.mjs -> studio/candidate-explorations.mjs',
  'studio/mcp-adapter.mjs -> studio/mcp-contract.mjs -> studio/mcp-adapter.mjs',
  'studio/operations.mjs -> studio/server.mjs -> studio/operations.mjs',
  'studio/scenarios.mjs -> studio/server.mjs -> studio/scenarios.mjs',
]);
const fullEdges = new Map();
for (const f of studioFiles) {
  const list = [];
  for (const imp of moduleImports.get(f)) {
    if (imp.target) list.push({ to: rel(imp.target), dynamic: imp.dynamic });
  }
  fullEdges.set(rel(f), list);
}
const dynamicCycles = new Set();
for (const start of [...fullEdges.keys()].sort()) {
  const stack = [start];
  const onStack = new Set([start]);
  const usedDyn = [];
  function walkDynamic(u) {
    for (const edge of fullEdges.get(u) || []) {
      if (edge.to === start) {
        if (edge.dynamic || usedDyn.some(Boolean)) {
          let minIdx = 0;
          for (let i = 1; i < stack.length; i++) if (stack[i] < stack[minIdx]) minIdx = i;
          const rotated = [...stack.slice(minIdx), ...stack.slice(0, minIdx)];
          dynamicCycles.add(`${rotated.join(' -> ')} -> ${rotated[0]}`);
        }
      } else if (!onStack.has(edge.to) && stack.length < 8) {
        onStack.add(edge.to);
        stack.push(edge.to);
        usedDyn.push(edge.dynamic);
        walkDynamic(edge.to);
        usedDyn.pop();
        stack.pop();
        onStack.delete(edge.to);
      }
    }
  }
  walkDynamic(start);
}
for (const cycle of [...dynamicCycles].sort()) {
  if (!ALLOWED_LAZY_CYCLES.has(cycle)) {
    violations.push(`A2 未登记的服务端延迟循环依赖: ${cycle}`);
  }
}

// ---- B. web/ 浏览器侧约束 ----
for (const f of studioFiles.filter(file => isWeb(file) || WEB_SHARED.has(file))) {
  for (const imp of moduleImports.get(f)) {
    if (imp.node) violations.push(`B 浏览器模块引用 Node 内建: ${rel(f)} -> ${imp.spec}`);
    else if (imp.target && !isWeb(imp.target) && !WEB_SHARED.has(imp.target)) {
      violations.push(`B 浏览器模块引用非同构模块: ${rel(f)} -> ${imp.spec}`);
    }
  }
}

// ---- C. 核心层方向约束 ----
const CORE = new Set([
  // L0 叶子
  'bounded-cache', 'schema-validation', 'node-properties', 'repeater-view', 'png-decode', 'cdp',
  'interactions', 'vector-paths', 'visual-style', 'clipboard',
  // L1 文档核心
  'document', 'component-contracts', 'text-shaping', 'typography', 'pixel-truth', 'design-metrics',
  'document-diff', 'command-contracts', 'node-capabilities', 'interaction-lint',
  // L2 几何/语义
  'scene-resolver', 'authoring-query', 'relation-edit', 'design-decisions', 'design-craft',
  'design-guidance', 'reference-packs', 'media', 'runtime', 'scenario-executors', 'selection',
  'impact-diff', 'css-raster',
]);
const UPPER = new Set([
  'commands', 'server', 'server-capture', 'mcp-adapter', 'cli', 'operation-worker',
  'persistence', 'versions', 'operations', 'document-merge', 'sync-native',
  'export-rp', 'export-code', 'project-bundle', 'scenarios', 'candidate-explorations',
  'design-review', 'design-context', 'phase-context', 'content-plan', 'fix-plan', 'anchors',
  'diagnostics', 'explorations', 'rp1-authoring', 'authoring-help',
]);
function upperTargets(spec) {
  const base = spec.split('/').pop().replace(/\.mjs$/, '');
  if (UPPER.has(base)) return base;
  if (spec.startsWith('./commands/') || spec.startsWith('../commands/') || spec.includes('/commands/')) return 'commands';
  return null;
}
for (const f of studioFiles) {
  const base = rel(f).replace(/^studio\//, '').replace(/\.mjs$/, '');
  const coreName = base.split('/').pop();
  if (!CORE.has(coreName) || base.includes('web/')) continue;
  for (const imp of moduleImports.get(f)) {
    if (!imp.target) continue;
    // 仅按原始 spec 判定:解析后的绝对路径会误中 '/commands/' 目录规则(命令包内部文件)。
    const up = upperTargets(imp.spec);
    if (up) violations.push(`C 核心层反向依赖: ${rel(f)} -> ${up}`);
    if (isWeb(imp.target)) violations.push(`C 核心层引用浏览器前端: ${rel(f)}`);
  }
}

// ---- D. scripts/mcp-tools.mjs 的 studio 引用面冻结 ----
const mcpToolsPath = join(ROOT, 'scripts', 'mcp-tools.mjs');
if (existsSync(mcpToolsPath)) {
  for (const imp of importsOf(mcpToolsPath)) {
    if (imp.target && rel(imp.target).startsWith('studio/')) {
      const allowed = ['studio/mcp-contract.mjs', 'studio/mcp-adapter.mjs', 'studio/schema-validation.mjs'];
      if (!allowed.includes(rel(imp.target))) violations.push(`D scripts 越界引用 studio: ${rel(imp.target)}(冻结面:${allowed.join(', ')})`);
    }
  }
}

// ---- E. web/src window.__STUDIO_* 截图与 CDP 全局契约 ----
const webSrcDir = join(WEB, 'src');
if (existsSync(webSrcDir)) {
  const expectedGlobals = [
    ['window.__STUDIO_APP__', 'studio/web/src/main.mjs'],
    ['window.__STUDIO_RENDERED_REVISION__', 'studio/web/src/state.mjs'],
    ['window.__STUDIO_RENDERED_HASH__', 'studio/web/src/state.mjs'],
    ['window.__STUDIO_STATE__', 'studio/web/src/state.mjs'],
    ['window.__STUDIO_LAST_TOAST__', 'studio/web/src/state.mjs'],
    ['window.__STUDIO_LAST_PATCH_MODE__', 'studio/web/src/sync.mjs'],
  ];
  for (const [symbol, fileRel] of expectedGlobals) {
    const abs = join(ROOT, fileRel);
    if (!existsSync(abs) || !readFileSync(abs, 'utf8').includes(symbol)) {
      violations.push(`E 缺失截图契约全局符号 ${symbol} (${fileRel})`);
    }
  }
}

// ---- F. Python 编译链包内相对导入严格无环 DAG (proto_engine & rplang) ----
let pyModuleCount = 0;
for (const pkgRel of ['scripts/proto_engine', 'scripts/rplang']) {
  const pkgDir = join(ROOT, pkgRel);
  if (!existsSync(pkgDir)) continue;
  const pyFiles = readdirSync(pkgDir).filter(f => f.endsWith('.py') && f !== '__init__.py').sort();
  const modSet = new Set(pyFiles.map(f => f.slice(0, -3)));
  pyModuleCount += modSet.size;
  const pyGraph = new Map();
  for (const f of pyFiles) {
    const mod = f.slice(0, -3);
    const src = readFileSync(join(pkgDir, f), 'utf8');
    const deps = new Set();
    for (const m of src.matchAll(/^\s*from\s+\.([A-Za-z_][A-Za-z0-9_]*)\s+import\b/gm)) {
      if (modSet.has(m[1])) deps.add(m[1]);
    }
    for (const m of src.matchAll(/^\s*from\s+\.\s+import\s+([^\n#]+)/gm)) {
      for (const part of m[1].split(',')) {
        const name = part.trim().split(/\s+as\s+/)[0].trim();
        if (modSet.has(name)) deps.add(name);
      }
    }
    pyGraph.set(mod, deps);
  }
  const pyColor = new Map();
  function pyDfs(u, stack) {
    pyColor.set(u, 1);
    for (const v of pyGraph.get(u) || []) {
      if ((pyColor.get(v) ?? 0) === 1) {
        violations.push(`F Python 包内循环依赖 (${pkgRel}): ${u} -> ${v} (栈: ${[...stack, u].join(' -> ')})`);
      } else if ((pyColor.get(v) ?? 0) === 0) {
        pyDfs(v, [...stack, u]);
      }
    }
    pyColor.set(u, 2);
  }
  for (const mod of modSet) if ((pyColor.get(mod) ?? 0) === 0) pyDfs(mod, []);
}

if (violations.length) {
  console.error(`check-layers: ${violations.length} 处违例`);
  for (const v of violations) console.error('  ' + v);
  process.exit(1);
}
console.log(`check-layers: OK(${studioFiles.length} 个 studio 模块,静态图无环,延迟环在白名单内,web 无 Node 依赖,核心层方向正确,scripts 引用面冻结,截图契约完整,${pyModuleCount} 个 Python 编译链模块无环)`);
