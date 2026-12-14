import { readFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { prepareDesignAssets } from './design-assets.mjs';

const taskFields = ['firstScreen', 'informationOrder', 'primaryAction', 'visualPurpose'];
const surfaces = ['showcase', 'desktop', 'mobile'];
const colors = ['background', 'surface', 'ink', 'muted', 'accent', 'onAccent'];
const assetSides = ['left', 'right', 'top', 'bottom', 'center', 'none'];
const actionStyles = {
  primary: {fill:'$ui.palette.accent',color:'$ui.palette.onAccent'},
  secondary: {fill:'$ui.palette.surface',stroke:'$ui.palette.line',color:'$ui.palette.ink'},
  subtle: {fill:'$ui.palette.tint',color:'$ui.palette.accent'},
  plain: {fill:'transparent',color:'$ui.palette.accent'},
  muted: {fill:'transparent',color:'$ui.palette.muted'},
  danger: {fill:'transparent',color:'$ui.palette.danger'},
  destructive: {fill:'$ui.palette.danger',color:'$ui.palette.onAccent'},
};
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string' && Boolean(value.trim()) && !/^<.*>$/.test(value.trim());
const id = value => text(value) && /^[a-z][a-z0-9_-]{0,47}$/i.test(value);
const unit = value => Number.isFinite(value) && value >= 0 && value <= 1;
const color = value => typeof value === 'string' && /^#[a-f0-9]{6}$/i.test(value);

export const craft = Object.freeze(JSON.parse(readFileSync(new URL('./design-craft.json', import.meta.url), 'utf8')));

export function planDesignBrief(brief) {
  if (!text(brief)) return { status: 'failed', stage: 'design', diagnostics: [
    { code: 'E_DESIGN_DECISION', pointer: '/brief', message: '请描述产品、受众和要完成的任务。' },
  ] };
  return {
    status: 'needs-design-decisions', brief, schemaVersion: 2,
    requiredPerKeyPage: taskFields,
    endStates: surfaces,
    workflow: [
      '给每个关键页面写两种结构，分别列出首屏主区、信息顺序、操作和导航落点。选择一套并说明取舍。',
      '在实用页的 spec.pages[].designRegions 定义内容区域，在每个方案用 regions 声明实际顺序与位置。元件视觉属性使用 $ui.palette、$ui.surface、$ui.density、$ui.typography 命名令牌。',
      '指定唯一的首屏主角，明确配图或图表的职能，然后按真实受众确定字阶、中性背景与单一强调色。',
      '活动封面、轮播和详情头图需要可读取的本地素材。短枚举筛选优先使用分段控件，长列表用原生选择框。',
    ],
    template: {
      version: 2,
      audience: '<audience>',
      direction: {
        rationale: '<reasoning>', font: '<font>',
        palette: Object.fromEntries(colors.map(key => [key, '<#RRGGBB>'])),
        surface: { control: 8, card: 12 },
        density: { control: 40, row: 60, gap: 12 },
        typography: { body: 14, caption: 11, title: 28 },
      },
      pages: {
        '<page id>': {
          surface: '<showcase | desktop | mobile>',
          firstScreen: '<task>', informationOrder: '<density and order>', primaryAction: '<action and navigation>',
          visualPurpose: '<job for imagery/chart or reason for neither>', medium: '<image | chart | interface>',
          alternatives: [{ id: 'a', lead: '<first region>', order: '<region order>', action: '<action placement>', regions: [] },
            { id: 'b', lead: '<different first region>', order: '<different order>', action: '<action placement>', regions: [] }],
          choice: 'a', rationale: '<tradeoff>', focal: '<native node or composition block id>',
          actionWeights: {},
          assets: [],
        },
      },
    },
    craft,
    nextAction: '用 generate_prototype({design}) 校验任务决策，再提交 {design, spec, output} 或 {design, director, output}。',
  };
}

export function designDiagnostics(design) {
  const issues = [];
  const require = (valid, pointer, message, code = 'E_DESIGN_DECISION') => {
    if (!valid) issues.push({ code, pointer, message });
    return valid;
  };
  if (!require(object(design), '/design', '提交页面任务决策。')) return issues;
  require(design.version === 1 || design.version === 2, '/design/version', '使用 version: 2。');
  if (design.version === 2) {
    for (const key of ['surface', 'density', 'typography']) {
      const values = design.direction?.[key];
      require(object(values) && Object.keys(values).length && Object.values(values).every(value =>
        typeof value === 'number' && Number.isFinite(value) && value >= 0), '/design/direction/' + key,
      '填写供原生组件消费的数值令牌。');
    }
  }
  require(text(design.audience), '/design/audience', '填写产品受众。');
  require(text(design.direction?.rationale), '/design/direction/rationale', '说明视觉气质如何服务受众。');
  require(text(design.direction?.font), '/design/direction/font', '指定原生可用字体。');
  for (const key of colors) require(color(design.direction?.palette?.[key]), '/design/direction/palette/' + key, '填写 #RRGGBB。');
  if (!require(object(design.pages) && Object.keys(design.pages).length, '/design/pages', '至少提交一个关键页。')) return issues;
  for (const [key, page] of Object.entries(design.pages)) {
    const at = '/design/pages/' + key;
    if (!require(id(key) && object(page), at, '关键页使用有效 RP/1 页面 ID。')) continue;
    require(surfaces.includes(page.surface), at + '/surface', '指定展示、桌面或移动端态。');
    for (const field of taskFields) require(text(page[field]), at + '/' + field, '填写本页任务决策。');
    require(id(page.focal), at + '/focal', '指定一个原生元件或构图块作为首屏主角。');
    require(text(page.rationale), at + '/rationale', '说明为何选择该结构。');
    require(['image', 'chart', 'interface'].includes(page.medium), at + '/medium', '明确首屏由图片、图表或原生界面承担。');
    if (design.version === 2 && page.actionWeights !== undefined) {
      require(object(page.actionWeights) && Object.entries(page.actionWeights).every(([key, value]) =>
        id(key) && Object.hasOwn(actionStyles, value)), at + '/actionWeights', '用按钮 ID 指定原生操作权重。');
    }
    const alternativeFields = ['lead', 'order', 'action'];
    const options = page.alternatives;
    if (require(Array.isArray(options) && options.length === 2 && options.every(option =>
      id(option?.id) && alternativeFields.every(field => text(option[field]))), at + '/alternatives', '比较两套结构，分别交代主区、顺序和操作。')) {
      const differs = alternativeFields.filter(field => options[0][field].trim().toLowerCase() !== options[1][field].trim().toLowerCase());
      require(differs.length >= 2 && options[0].id !== options[1].id, at + '/alternatives', '主区、信息顺序和操作位置至少有两项不同。');
      require(options.some(option => option.id === page.choice), at + '/choice', '选定上述一种结构。');
      if (design.version === 2 && page.surface !== 'showcase') {
        const valid = options.every(option => Array.isArray(option.regions) && option.regions.length > 0
          && new Set(option.regions.map(region => region?.id)).size === option.regions.length
          && option.regions.every(region => id(region?.id) && ['x','y','w','h'].every(k =>
            Number.isInteger(region[k]) && region[k] >= (k === 'w' || k === 'h' ? 1 : 0))));
        if (require(valid, at + '/alternatives', '每套方案必须声明实际区域 ID 与矩形。')) {
          const geometry = o => o.regions.map(({id,x,y,w,h}) => [id,x,y,w,h]);
          require(JSON.stringify(geometry(options[0])) !== JSON.stringify(geometry(options[1])),
            at + '/alternatives', '两套方案的区域顺序或位置必须实际变化。');
        }
      }
    }
    const assets = page.assets ?? [];
    if (!require(Array.isArray(assets), at + '/assets', '用数组声明必需素材槽。', 'E_DESIGN_ASSET')) continue;
    if (page.medium === 'image') require(assets.length > 0, at + '/assets', '图片承担首屏任务，必须声明素材槽。', 'E_DESIGN_ASSET');
    const nodes = new Set();
    for (const [i, asset] of assets.entries()) {
      const path = at + '/assets/' + i;
      if (!require(id(asset?.node) && !nodes.has(asset.node) && text(asset.subject), path, '填写唯一的图片元件 ID 及素材主题。', 'E_DESIGN_ASSET')) continue;
      nodes.add(asset.node);
      if (asset.directorShot !== undefined) {
        require(id(asset.directorShot), path + '/directorShot', '填写分镜里的镜头 ID。', 'E_DESIGN_ASSET');
        continue;
      }
      const source = asset.source;
      require(['image', 'blender'].includes(source?.kind) && text(source.path)
        && (source.kind !== 'blender' || (text(source.scene) && /\.blend$/i.test(source.path))),
      path + '/source', '填写本地照片文件，或指定 Blender 文件及其场景。', 'E_DESIGN_ASSET');
      require(unit(asset.focus?.x) && unit(asset.focus?.y), path + '/focus', '提供 0–1 范围内的图像焦点。', 'E_DESIGN_ASSET');
      require(asset.safeSide === undefined || assetSides.includes(asset.safeSide), path + '/safeSide', '指定图片文字安全侧。', 'E_DESIGN_ASSET');
    }
  }
  return issues;
}

function fail(pointer, message, code = 'E_DESIGN_DECISION') {
  throw Object.assign(new Error(message), { code, pointer, diagnostics: [{ code, pointer, message }] });
}

function nodesIn(page) {
  const nodes = [];
  const visit = node => {
    if (!object(node)) return;
    nodes.push(node);
    node.children?.forEach(visit);
    node.states?.forEach(state => visit(state.root));
    visit(node.template);
  };
  visit(page.root);
  page.children?.forEach(visit);
  return nodes;
}

function designDefaults(nodes, theme, surface) {
  for (const node of nodes) {
    if (['label', 'paragraph', 'button', 'badge'].includes(node.type)) {
      node.fontFamily ??= theme.font;
      node.fontSize ??= craft.type.body[0];
      node.color ??= theme.palette.ink;
      if (node.type === 'paragraph') {
        node.lineHeight ??= Math.ceil(node.fontSize * 1.45);
        node.h ??= 'hug';
      }
    }
    if (node.type === 'button') {
      node.fill ??= theme.palette.surface;
      node.radius ??= craft.space[1];
      if (node.h === undefined) node.h = craft.target[surface] ?? craft.target.desktop;
    }
  }
}

const visualFields = new Set([
  'fill', 'color', 'stroke', 'radius', 'fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'strokeWidth',
  'padding', 'gap', 'h', 'w', 'x', 'y', 'rowHeight', 'rowGap', 'afterGap', 'textPaddingX',
  'accent', 'track', 'ink', 'axisColor', 'shadow', 'opacity', 'borderTop', 'borderBottom', 'borderLeft', 'borderRight',
]);

function applyVisualTokens(value, direction, path, field = '') {
  if (typeof value === 'string' && visualFields.has(field) && value.startsWith('$ui.')) {
    const token = value.slice(4).split('.').reduce((scope, key) =>
      object(scope) && Object.hasOwn(scope, key) ? scope[key] : undefined, direction);
    if (!['string', 'number'].includes(typeof token)) fail(path, '缺少实际视觉令牌 ' + value);
    return token;
  }
  if (Array.isArray(value)) return value.map((entry, i) => applyVisualTokens(entry, direction, path + '/' + i, field));
  if (!object(value)) return value;
  if (['label', 'badge', 'button'].includes(value.type) && !value.wrap) {
    value = { verticalAlignment: 'middle', ...value };
  }
  if (['badge', 'button'].includes(value.type) && Object.hasOwn(value, 'icon')) {
    if (typeof value.icon !== 'string' || !/^[a-z][a-z0-9-]*$/i.test(value.icon.trim())) {
      fail(path + '/icon', '新版实用页图标必须使用内置矢量图标名。');
    }
  }
  return Object.fromEntries(Object.entries(value).map(([key, entry]) =>
    [key, applyVisualTokens(entry, direction, path + '/' + key, key)]));
}

function compileRegions(page, intent, direction, at) {
  if (!object(page.designRegions) || page.root || page.children || page.composition) {
    fail(at, '新版实用页须用 designRegions 声明模块内容，由选中的 regions 生成原生根布局。');
  }
  const definitions = Object.keys(page.designRegions);
  const selected = intent.alternatives.find(option => option.id === intent.choice);
  for (const alternative of intent.alternatives) {
    if (alternative.regions.length !== definitions.length ||
      alternative.regions.some(region => !Object.hasOwn(page.designRegions, region.id))) {
      fail(at + '/alternatives/' + alternative.id, '布局方案必须且仅能放置已声明的全部内容区域。');
    }
  }
  const canvas = page.canvas;
  if (!Number.isInteger(canvas?.w) || !Number.isInteger(canvas?.h)) fail(at, '明确 RP/1 页面画板宽高。');
  const regions = selected.regions.map(({id,x,y,w,h}) => {
    if (x + w > canvas.w || y + h > canvas.h) fail(at + '/alternatives/' + selected.id, '区域超出画板：' + id);
    const content = page.designRegions[id];
    if (!Array.isArray(content)) fail(at + '/regions/' + id, '内容区域必须是原生元件数组。');
    return {id:'region-' + id,type:'box',layout:'stack',x,y,w,h,
      children:applyVisualTokens(content, direction, at + '/regions/' + id)};
  });
  page.root = {id:'root',type:'box',layout:'stack',...canvas,fill:direction.palette.background,children:regions};
  delete page.designRegions;
  const nodes = nodesIn(page);
  for (const [id, weight] of Object.entries(intent.actionWeights ?? {})) {
    const buttons = nodes.filter(node => node.type === 'button' && node.id === id);
    if (buttons.length !== 1) fail(at + '/actionWeights/' + id, '操作权重需要引用唯一原生按钮。');
    Object.assign(buttons[0], applyVisualTokens({stroke:'transparent',...actionStyles[weight]}, direction,
      at + '/actionWeights/' + id));
  }
}

export function prepareDesignedSource(spec, design, options) {
  const authored = structuredClone(spec);
  const slots = [];
  const images = [];
  if (!Object.hasOwn(design.pages, authored.pages[0]?.id)) {
    fail('/design/pages', '首个 RP/1 页面必须声明任务决策。');
  }
  for (const [key, intent] of Object.entries(design.pages)) {
    const at = '/design/pages/' + key;
    const page = authored.pages.find(candidate => candidate.id === key);
    if (!page) fail(at, '决策页没有对应的 RP/1 页面。');
    if (design.version === 2 && intent.surface !== 'showcase') compileRegions(page, intent, design.direction, at);
    const nodes = nodesIn(page);
    const blocks = page.composition?.blocks ?? [];
    const matches = identity => [...nodes, ...blocks].filter(node => node.id === identity);
    const focal = matches(intent.focal);
    if (focal.length !== 1 || focal[0].hidden || ['button', 'checkbox', 'input', 'select'].includes(focal[0].type)) {
      fail(at + '/focal', '首屏主角需要是唯一可见的内容节点，如图像、标题、图表或任务区。');
    }
    if (intent.medium === 'image' && !(intent.assets ?? []).some(asset => asset.node === intent.focal)) {
      fail(at + '/assets', '使用图片作首屏主角时，主角需要对应必需素材槽。', 'E_DESIGN_ASSET');
    }
    const viewportHeight = Array.isArray(page.canvas) ? page.canvas[1] : page.canvas?.h;
    if (Number.isFinite(viewportHeight) && Number.isFinite(focal[0].y) && focal[0].y >= viewportHeight) {
      fail(at + '/focal', '声明的主角必须出现在首屏。');
    }
    if (intent.medium === 'chart' && focal[0].type !== 'bar-chart' && !page.composition?.visual) {
      fail(at + '/focal', '图表首屏主角需要数据驱动的原生图表。');
    }
    if (page.composition?.layout === 'flagship') {
      const theme = page.composition.theme ?? page.composition.artDirection;
      if (!text(typeof theme === 'string' ? theme : theme?.preset)) fail(at, '需要显式选择展示构图的主题起点。');
      page.composition.displayFont = design.direction.font;
      const tokens = { preset: typeof theme === 'string' ? theme : theme.preset, ...typeof theme === 'object' && theme,
        accent: design.direction.palette.accent };
      page.composition.designCraft = true;
      delete page.composition.artDirection;
      page.composition.theme = tokens;
    } else if (page.composition) {
      if (!page.composition.look || !page.composition.layout || page.composition.layout === 'default') {
        fail(at, '请按页面任务显式选择业务构图布局与视觉色板。');
      }
      page.composition.designCraft = design.direction;
    } else {
      const primary = nodes.filter(node => node.type === 'button' && !node.hidden && !node.when
        && (!viewportHeight || !(node.y >= viewportHeight))
        && node.fill?.toLowerCase() === design.direction.palette.accent.toLowerCase());
      if (primary.length > 5) fail(at, '首屏同色实心主操作过多。用次级或轻按钮承载辅助动作。', 'E_DESIGN_CRAFT');
      designDefaults(nodes, design.direction, intent.surface);
    }
    for (const asset of intent.assets ?? []) {
      const path = at + '/assets/' + asset.node;
      const candidates = matches(asset.node);
      if (candidates.length !== 1) fail(path, '素材槽需要唯一的原生图像或分镜章节。', 'E_DESIGN_ASSET');
      const node = candidates[0];
      if (asset.directorShot) {
        if (!node.image || node.image !== 'director-assets/' + asset.directorShot + '.png') {
          fail(path, '分镜章节缺少所声明的镜头。', 'E_DESIGN_ASSET');
        }
        continue;
      }
      if (node.type !== 'image' || ![node.w, node.h].every(n => Number.isInteger(n) && n > 0 && n <= 2048)) {
        fail(path, '素材槽须是声明了实际像素尺寸的原生 image 元件。', 'E_DESIGN_ASSET');
      }
      const shot = 'asset-' + slots.length;
      const frame = [node.w, node.h];
      slots.push({ ...asset, at: path, shot, frame, ratio: frame, safeSide: asset.safeSide ?? 'none', contain: false });
      images.push(node);
    }
  }
  if (design.version === 2) {
    const unplanned = authored.pages.find(page => page.designRegions || !Object.hasOwn(design.pages, page.id));
    if (unplanned) fail('/design/pages/' + unplanned.id, '新版页面缺少可执行布局决策。');
  }
  const missingSlot = authored.pages.flatMap(nodesIn).find(node => node.type === 'image' && node.src === 'asset-slot' && !images.includes(node));
  if (missingSlot) fail('/design/pages', '缺少图片元件 ' + missingSlot.id + ' 的素材槽。', 'E_DESIGN_ASSET');
  const assetReport = slots.length ? prepareDesignAssets(slots, { ...options, directory: 'design-assets', pointer: '/design/pages',
    allowRepeatedSources: true }) : null;
  images.forEach((node, i) => { node.src = 'design-assets/' + slots[i].shot + '.png'; });
  // Transformed source sits in the build directory. Keep authored relative
  // image references working, including those in non-key pages and panel states.
  if (options.sourceBase) {
    for (const page of authored.pages) {
      for (const node of nodesIn(page)) {
        if (node.type === 'image' && text(node.src) && !isAbsolute(node.src) && !node.src.startsWith('design-assets/')
           && !/^(?:https?:|data:)/i.test(node.src)) node.src = resolve(options.sourceBase, node.src);
      }
    }
  }
  return { authored, report: { decision: join(options.stage, 'design-decisions.json'), assets: assetReport } };
}
