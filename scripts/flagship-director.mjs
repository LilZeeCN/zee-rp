import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertNotProtected, assertWritable } from './engine.mjs';
import { spawnPythonSync } from './python.mjs';

const design = JSON.parse(readFileSync(new URL('./flagship-design.json', import.meta.url), 'utf8'));
const sides = ['left', 'right', 'top', 'bottom', 'center', 'none'];
const heroSlot = (variant, side) => {
  const slot = design.hero[variant];
  return { ...slot, safeSide: variant === 'editorial' ? (side ?? slot.safeSide) : slot.safeSide };
};
const tileSlot = (rect, treatment) => ({
  frame: [rect[2], rect[3] - (treatment === 'surface' ? design.tileCaption : 0)],
  safeSide: treatment === 'overlay' ? 'bottom' : 'none',
});
const detailSlot = (spacing, imageSide) => ({
  frame: design.detail[spacing], safeSide: imageSide === 'left' ? 'right' : 'left',
});
const renderScript = fileURLToPath(new URL('./flagship-render.py', import.meta.url));
const cropScript = fileURLToPath(new URL('./flagship-crop.py', import.meta.url));
const sha = data => createHash('sha256').update(data).digest('hex');

export function routeAuthoringBrief(brief) {
  const value = brief.normalize('NFKC').trim().toLowerCase();
  if (!value) reject('/brief', '请描述产品和读者要做的事。');
  const business = /后台|工作台|管理系统|仪表盘|数据看板|表单|审批|创建订单|订单列表|库存列表|登录|admin\b|dashboard\b|\b(approval flow|data entry|inventory table|checkout form|task queue)\b/i.test(value);
  const story = /品牌官网|产品官网|官方网站|品牌站|发布页|发布会|发布站|展示站|旗舰|产品故事|品牌故事|产品展示|专题叙事|\b(brand site|product launch|launch page|product showcase|marketing site|editorial site|storytelling)\b/.test(value);
  const product = /产品(页|介绍|落地页|详情)|宣传|官网|展示(页|一下)|落地页|\b(product page|landing page|home\s?page|website)\b/.test(value);
  const route = story || (product && !business) ? 'flagship-director' : 'business';
  if (route === 'business') {
    return { status: 'needs-business-source', route,
      nextAction: '按任务、真实字段和结果组织业务页；继续用 generate_prototype({spec, output})，常见流程可查 prototype_recipe。' };
  }

  const software = /saas|软件|工具|协作|应用|平台|工作流|\b(ai|software|workflow|app)\b/.test(value);
  const studio = /杂志|画廊|展览|建筑|空间|策展|创意|\b(editorial|gallery|architecture|studio)\b/.test(value);
  const hardware = /硬件|器材|设备|家电|合成器|耳机|咖啡机|\b(hardware|synthesizer|brewer|headphones)\b/.test(value);
  const preset = studio ? 'editorial' : software ? 'cold-white' : hardware ? 'warm-hardware' : 'deep-space';
  const shot = ({ frame, safeSide }) => ({
    shot: '<unique shot id>', subject: '<subject, angle and composition>',
    safeSide, focus: { x: 0.5, y: 0.5 }, ratio: frame, source: { kind: 'image', path: '<local image>' },
  });
  const chapter = (id, role, tone, extra = {}) => ({
    id, role, tone, title: '<chapter title>', visualIntent: '<why this beat and composition serve the brief>', ...extra,
  });
  const tone = ['cold-white', 'editorial'].includes(preset) ? 'light' : 'dark';
  const opening = studio ? 'editorial' : hardware && !software ? 'split-left' : 'centered';
  const first = chapter('intro', 'hero', studio ? 'dark' : tone, { variant: opening, asset: shot(heroSlot(opening)),
    cta: { label: '<action label>', target: 'story' } });
  const detail = (id, imageSide, spacing) => chapter(id, 'detail', 'light', {
    imageSide, spacing, asset: shot(detailSlot(spacing, imageSide)),
  });
  const bento = (variant, treatment) => chapter('story', 'bento', 'light', {
    variant, treatment, tiles: design.bento[variant].map((rect, i) => ({
      id: 'feature' + (i + 1), title: '<feature title>', asset: shot(tileSlot(rect, treatment)),
    })),
  });
  const stage = (role) => chapter('views', role, tone, {
    ...(role === 'configurator' ? { titleLines: 2 } : {}),
    options: ['first', 'second'].map(id => ({ id, label: '<state label>',
      asset: shot({ frame: design[role], safeSide: role === 'configurator' ? 'left' : 'none' }),
    })),
  });
  const beats = studio ? [
    chapter('story', 'statement', 'light'), detail('first_view', 'left', 'airy'), detail('second_view', 'right', 'compact'),
  ] : preset === 'warm-hardware' ? [
    bento('left-large', 'overlay'), detail('build', 'right', 'standard'), stage('configurator'),
  ] : [
    bento('three-across', 'surface'), stage('showcase'),
    chapter('proof', 'metrics', tone, { metrics: [{ value: '<value>', label: '<label>' }, { value: '<value>', label: '<label>' }] }),
  ];
  return { status: 'needs-storyboard', route, brief,
    nextAction: '先按品牌、读者和真实素材确定视觉基因，再选择 3–8 个叙事节点。下方只是一种起点；按内容更换角色、构图和色调，避免照抄。保留用户文案和事实。用 {director} 校验，再用 {director, output} 准备素材和编译。',
    storyboard: { version: 1, brand: '<brand>', title: '<page title>', displayFont: 'Arial', theme: preset,
      navigation: [{ label: '<chapter link>', target: 'story' }], chapters: [first, ...beats] },
    choices: {
      themes: Object.keys(design.themes), themeOverrides: Object.keys(design.themes['warm-hardware']),
      hero: design.hero, bento: Object.fromEntries(Object.entries(design.bento).map(([variant, rects]) =>
        [variant, Object.fromEntries(['overlay', 'surface'].map(t => [t, rects.map(rect => tileSlot(rect, t))]))])),
      detail: design.detail, roles: Object.keys(roleFields),
      nativeComposition: 'RP/1 composition.layout=flagship accepts the same chapter variants with local image paths. Raw RP/1 can also combine fixed/full-width panels, scroll actions and state changes directly.',
    },
    sourceKinds: {
      image: { kind: 'image', path: '<workspace PNG/JPEG/WebP>' },
      blender: { kind: 'blender', path: '<packed .blend>', scene: '<named scene>', fallback: '<optional local image>' },
    },
  };
}

function reject(pointer, message, code = 'E_DIRECTOR_STORYBOARD') {
  throw Object.assign(new Error(message), { code, diagnostics: [{ code, pointer, message }] });
}

function keys(value, allowed, at) {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) reject(at, '需要对象。');
  for (const key of Object.keys(value)) if (!allowed.includes(key)) reject(at, '不支持字段：' + key);
}

function copy(value, at) {
  if (typeof value !== 'string' || !value.trim() || /^<.*>$/.test(value.trim())) reject(at, '填写实际文案或素材信息。');
}

function id(value, at) {
  if (typeof value !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(value)) reject(at, '需要可用于原生元件的唯一 ID。');
}

function unit(value) {
  return typeof value === 'number' && value >= 0 && value <= 1;
}

function list(value, min, max, at) {
  if (!Array.isArray(value) || value.length < min || value.length > max) reject(at, `需要 ${min}–${max} 项。`);
}

export function loadDirector(input, workDir) {
  const path = typeof input === 'string' ? resolve(workDir, input) : null;
  if (path) assertNotProtected(path);
  const plan = path ? JSON.parse(readFileSync(path, 'utf8')) : input;
  const base = path ? dirname(path) : workDir;
  const slots = validateDirector(plan);
  return { plan, base, slots };
}

const roleFields = {
  hero: ['asset', 'cta', 'variant'], bento: ['tiles', 'variant', 'treatment'],
  detail: ['asset', 'imageSide', 'spacing'], configurator: ['options', 'titleLines'],
  statement: ['align'], metrics: ['metrics', 'align'], showcase: ['options'], tabs: ['options'],
  comparison: ['tiers'], tiers: ['tiers'],
};

function choose(value, choices, at) {
  if (!choices.includes(value)) reject(at, '可选值：' + choices.join('、') + '。');
}

function validateTheme(raw, at) {
  const names = Object.keys(design.themes);
  if (typeof raw === 'string') return choose(raw, names, at);
  const tokens = Object.keys(design.themes['warm-hardware']);
  keys(raw, ['preset', ...tokens], at);
  choose(Object.hasOwn(raw, 'preset') ? raw.preset : 'warm-hardware', names, at + '/preset');
  for (const [key, value] of Object.entries(raw)) {
    if (key === 'preset') continue;
    const pointer = at + '/' + key;
    const range = design.themeRanges[key];
    const allowed = design.themeChoices[key];
    if (range) {
      if (!Number.isFinite(value) || value < range[0] || value > range[1]) reject(pointer, '数值范围：' + range.join('–') + '。');
    } else if (allowed) choose(value, allowed, pointer);
    else {
      const pattern = key.startsWith('overlay') && ['overlayStart', 'overlayEnd'].includes(key)
        ? /^#[0-9a-f]{6}([0-9a-f]{2})?$/i : /^#[0-9a-f]{6}$/i;
      if (typeof value !== 'string' || !pattern.test(value)) reject(pointer, '需要十六进制颜色；固定顶栏和文字表面须完全不透明。');
    }
  }
}

function validateDirector(plan) {
  keys(plan, ['version', 'brand', 'title', 'displayFont', 'theme', 'artDirection', 'navigation', 'chapters'], '/director');
  if (plan.version !== 1) reject('/director/version', '导演剧本需要 version: 1。');
  for (const field of ['brand', 'title', 'displayFont']) copy(plan[field], '/director/' + field);
  const themeKey = Object.hasOwn(plan, 'theme') ? 'theme' : 'artDirection';
  if (Object.hasOwn(plan, 'theme') && Object.hasOwn(plan, 'artDirection')) reject('/director/artDirection', 'theme 与 artDirection 只能选一个。');
  if (Object.hasOwn(plan, themeKey)) validateTheme(plan[themeKey], '/director/' + themeKey);
  list(plan.chapters, 3, 8, '/director/chapters');
  const ids = new Set(['masthead']), shots = new Set(), sources = new Set(), slots = [];

  function slot(asset, { frame, safeSide, contain = false }, at) {
    keys(asset, ['shot', 'subject', 'safeSide', 'focus', 'ratio', 'bounds', 'source'], at);
    id(asset.shot, at + '/shot');
    if (shots.has(asset.shot)) reject(at + '/shot', '同页镜头必须独立：' + asset.shot, 'E_DIRECTOR_ASSET_DUPLICATE');
    shots.add(asset.shot);
    copy(asset.subject, at + '/subject');
    choose(asset.safeSide, sides, at + '/safeSide');
    if (asset.safeSide !== safeSide) reject(at + '/safeSide', '此槽位的排版安全侧为 ' + safeSide + '。');
    if (!Array.isArray(asset.ratio) || asset.ratio.length !== 2 ||
        !asset.ratio.every(n => Number.isInteger(n) && n > 0 && n <= 8192) ||
        asset.ratio[0] * frame[1] !== asset.ratio[1] * frame[0]) reject(at + '/ratio', '槽位比例须匹配 ' + frame.join(':') + '。');
    keys(asset.focus, ['x', 'y'], at + '/focus');
    if (!unit(asset.focus.x) || !unit(asset.focus.y)) reject(at + '/focus', '焦点 x、y 必须在 0–1 内。');
    if (asset.bounds !== undefined) {
      list(asset.bounds, 4, 4, at + '/bounds');
      const [left, top, right, bottom] = asset.bounds;
      if (!asset.bounds.every(unit) || left >= right || top >= bottom ||
          asset.focus.x < left || asset.focus.x > right || asset.focus.y < top || asset.focus.y > bottom)
        reject(at + '/bounds', '主体边界为包含焦点的 [left, top, right, bottom]，各值在 0–1 内。');
    }
    const source = asset.source;
    const blender = source?.kind === 'blender';
    keys(source, blender ? ['kind', 'path', 'scene', 'fallback'] : ['kind', 'path'], at + '/source');
    choose(source.kind, ['image', 'blender'], at + '/source/kind');
    copy(source.path, at + '/source/path');
    if (blender) {
      copy(source.scene, at + '/source/scene');
      if (extname(source.path).toLowerCase() !== '.blend') reject(at + '/source/path', 'Blender 渲染需要 .blend 工程。');
      if (source.fallback !== undefined) copy(source.fallback, at + '/source/fallback');
    }
    const key = JSON.stringify([source.path, source.scene]);
    if (sources.has(key)) reject(at + '/source', '不同槽位不能复用来源镜头。', 'E_DIRECTOR_ASSET_DUPLICATE');
    sources.add(key);
    slots.push({ ...asset, frame, at, contain });
  }

  function route(link, at) {
    keys(link, ['label', 'target'], at);
    copy(link.label, at + '/label');
    if (!ids.has(link.target) || link.target === 'masthead') reject(at + '/target', '交互必须指向已声明章节。');
  }

  function items(rows, min, max, at, visit) {
    list(rows, min, max, at);
    const seen = new Set();
    for (const [index, row] of rows.entries()) {
      const pointer = at + '/' + index;
      id(row?.id, pointer + '/id');
      if (seen.has(row.id)) reject(pointer + '/id', '同章 ID 重复。');
      seen.add(row.id);
      visit(row, pointer, index);
    }
  }

  for (const [index, chapter] of plan.chapters.entries()) {
    const at = '/director/chapters/' + index;
    const role = chapter?.role;
    if (!Object.hasOwn(roleFields, role ?? '')) reject(at + '/role', '不支持该章节角色。');
    keys(chapter, ['id', 'role', 'tone', 'title', 'body', 'eyebrow', 'reveal', 'visualIntent', ...roleFields[role]], at);
    id(chapter.id, at + '/id');
    if (ids.has(chapter.id)) reject(at + '/id', '章节 ID 重复。');
    ids.add(chapter.id);
    if (role === 'hero' && index !== 0) reject(at + '/role', 'Hero 如有使用，只能放在首章。');
    choose(chapter.tone, ['dark', 'light'], at + '/tone');
    for (const key of ['title', 'visualIntent']) copy(chapter[key], at + '/' + key);
    for (const key of ['body', 'eyebrow']) if (chapter[key] !== undefined && typeof chapter[key] !== 'string')
      reject(at + '/' + key, '需要文本。');
    if (chapter.reveal !== undefined) {
      if (index === 0) reject(at + '/reveal', '首章应直接可见。');
      choose(chapter.reveal, ['fade', 'rise'], at + '/reveal');
    }
    if (chapter.align !== undefined) choose(chapter.align, ['left', 'center', 'right'], at + '/align');

    if (role === 'hero') {
      const variant = chapter.variant ?? 'split-left';
      choose(variant, Object.keys(design.hero), at + '/variant');
      slot(chapter.asset, heroSlot(variant, chapter.asset?.safeSide), at + '/asset');
    } else if (role === 'detail') {
      const imageSide = chapter.imageSide ?? 'right', spacing = chapter.spacing ?? 'standard';
      choose(imageSide, ['left', 'right'], at + '/imageSide');
      choose(spacing, Object.keys(design.detail), at + '/spacing');
      slot(chapter.asset, detailSlot(spacing, imageSide), at + '/asset');
    } else if (role === 'bento') {
      const variant = chapter.variant ?? 'left-large', treatment = chapter.treatment ?? 'overlay';
      choose(variant, Object.keys(design.bento), at + '/variant');
      choose(treatment, ['overlay', 'surface'], at + '/treatment');
      const rects = design.bento[variant];
      items(chapter.tiles, rects.length, rects.length, at + '/tiles', (tile, pointer, i) => {
        keys(tile, ['id', 'title', 'body', 'asset', 'icon'], pointer);
        copy(tile.title, pointer + '/title');
        for (const field of ['body', 'icon']) if (tile[field] !== undefined) copy(tile[field], pointer + '/' + field);
        if (tile.asset !== undefined || treatment === 'overlay') slot(tile.asset, tileSlot(rects[i], treatment), pointer + '/asset');
      });
    } else if (['showcase', 'tabs', 'configurator'].includes(role)) {
      const hardware = role === 'configurator';
      if (hardware && chapter.titleLines !== undefined && (!Number.isInteger(chapter.titleLines) ||
          chapter.titleLines < chapter.title.split('\n').length || chapter.titleLines > 3))
        reject(at + '/titleLines', '填写配色标题预计占用的 1–3 行。');
      items(chapter.options, 2, hardware ? 4 : 6, at + '/options', (item, pointer) => {
        keys(item, hardware ? ['id', 'label', 'asset'] : ['id', 'label', 'body', 'asset'], pointer);
        copy(item.label, pointer + '/label');
        if (item.body !== undefined) copy(item.body, pointer + '/body');
        slot(item.asset, { frame: design[hardware ? 'configurator' : 'showcase'], safeSide: hardware ? 'left' : 'none' }, pointer + '/asset');
      });
    } else if (role === 'metrics') {
      list(chapter.metrics, 2, 4, at + '/metrics');
      for (const [i, metric] of chapter.metrics.entries()) {
        const pointer = at + '/metrics/' + i;
        keys(metric, ['value', 'label'], pointer);
        for (const field of ['value', 'label']) copy(metric[field], pointer + '/' + field);
      }
    } else if (role === 'comparison' || role === 'tiers') {
      items(chapter.tiers, 2, 4, at + '/tiers', (item, pointer) => {
        keys(item, ['id', 'title', 'body', 'items', 'price', 'featured'], pointer);
        for (const field of ['title', 'body', 'price']) if (field === 'title' || item[field] !== undefined) copy(item[field], pointer + '/' + field);
        list(item.items, 1, 5, pointer + '/items');
        item.items.forEach((value, i) => copy(value, pointer + '/items/' + i));
        if (item.featured !== undefined && typeof item.featured !== 'boolean') reject(pointer + '/featured', '需要布尔值。');
      });
    }
  }
  const opening = plan.chapters[0];
  if (opening.cta !== undefined) {
    route(opening.cta, '/director/chapters/0/cta');
    if (opening.cta.target === opening.id) reject('/director/chapters/0/cta/target', '首屏按钮指向后续章节。');
  }
  list(plan.navigation, 0, 4, '/director/navigation');
  plan.navigation.forEach((link, i) => route(link, '/director/navigation/' + i));
  return slots;
}

function inputFile(base, name) {
  const file = resolve(base, name);
  assertNotProtected(file);
  return file;
}

const providers = {
  image(slot, { base }) {
    return { file: inputFile(base, slot.source.path), provider: 'image', cacheHit: false };
  },
  blender(slot, { base, stage, cacheDir, noCache }) {
    const source = inputFile(base, slot.source.path);
    const fallback = error => {
      if (!slot.source.fallback) throw error;
      return { file: inputFile(base, slot.source.fallback), provider: 'image-fallback', cacheHit: false,
        fallbackReason: error.message };
    };
    if (!existsSync(source)) return fallback(new Error('未找到本地 Blender 工程。'));
    const key = sha(JSON.stringify([sha(readFileSync(renderScript)), sha(readFileSync(source)),
      slot.source.scene, slot.frame]));
    const cached = join(cacheDir, key + '.png');
    if (!noCache) {
      assertNotProtected(cached);
      if (existsSync(cached)) return { file: cached, provider: 'blender', cacheHit: true };
    }
    const file = join(stage, slot.shot + '.png');
    const executable = process.env.ZEE_BLENDER || 'blender';
    const child = spawnSync(executable, ['--background', '--factory-startup', '--disable-autoexec', source,
      '--threads', '8', '--python-exit-code', '1', '--python', renderScript, '--', slot.source.scene,
      ...slot.frame.map(n => String(n * 2)), file], { cwd: base, encoding: 'utf8', timeout: 180_000, maxBuffer: 2_000_000 });
    if (child.error || child.status !== 0 || !existsSync(file)) {
      return fallback(new Error(child.error?.code === 'ENOENT' ? '未安装 Blender（可设置 ZEE_BLENDER）。'
        : 'Blender 未完成场景 ' + slot.source.scene + '：' + (child.error?.message || (child.stderr || child.stdout || '').trim().slice(-650))));
    }
    return { file, provider: 'blender', cacheHit: false, owned: true, cacheTarget: noCache ? null : cached };
  },
};

export function prepareDirector({ plan, base, slots }, { stage, cacheDir, noCache = false }) {
  const assets = join(stage, 'director-assets');
  mkdirSync(assets);
  const acquired = [];
  for (const slot of slots) {
    let row;
    try {
      row = providers[slot.source.kind](slot, { base, stage, cacheDir, noCache });
      const stat = statSync(row.file);
      if (!stat.isFile() || stat.size > 80 * 1024 * 1024) throw new Error('素材需要有效本地文件，单文件最多 80 MB。');
    } catch (error) {
      reject(slot.at + '/source', error.message, 'E_DIRECTOR_ASSET');
    }
    acquired.push({ ...slot, ...row, output: join(assets, slot.shot + '.png') });
  }
  const result = spawnPythonSync([cropScript], { cwd: base, input: JSON.stringify(acquired), encoding: 'utf8',
    timeout: 120_000, maxBuffer: 4_000_000 });
  let outcomes;
  try { outcomes = JSON.parse(result.stdout); }
  catch { reject('/director', result.error?.message || result.stderr || '素材裁切未完成。', 'E_DIRECTOR_ASSET'); }
  if (outcomes.error) reject(outcomes.pointer, outcomes.error, outcomes.code);
  if (result.status !== 0) reject('/director', result.stderr || '素材裁切未完成。', 'E_DIRECTOR_ASSET');
  for (const row of acquired) {
    if (row.cacheTarget) {
      assertWritable(row.cacheTarget);
      mkdirSync(dirname(row.cacheTarget), { recursive: true });
      const temp = row.cacheTarget + '.' + process.pid + '.' + row.shot;
      assertWritable(temp);
      copyFileSync(row.file, temp);
      renameSync(temp, row.cacheTarget);
    }
    if (row.owned) unlinkSync(row.file);
  }
  const imagery = asset => 'director-assets/' + asset.shot + '.png';
  const removePlanning = ({ asset, ...item }) => ({ ...item, ...(asset ? { image: imagery(asset) } : {}) });
  const blocks = plan.chapters.map(({ asset, visualIntent, ...chapter }) => {
    if (asset) {
      const image = { ...chapter, image: imagery(asset) };
      if (chapter.role !== 'hero') return image;
      const variant = chapter.variant ?? 'split-left';
      if (variant === 'editorial') return { ...image, textSide: asset.safeSide };
      return variant.startsWith('split-') ? { ...image, imagePlacement: 'product' } : image;
    }
    if (chapter.role === 'bento') return { ...chapter, tiles: chapter.tiles.map(removePlanning) };
    if (chapter.options) return { ...chapter, options: chapter.options.map(removePlanning) };
    return chapter;
  });
  const manifest = join(stage, 'director-assets.json');
  writeFileSync(manifest, JSON.stringify(outcomes.assets.map((item, i) => ({
    ...item, chapterSlot: slots[i].at, subject: slots[i].subject, ratio: slots[i].ratio, safeSide: slots[i].safeSide,
    provider: acquired[i].provider, cacheHit: acquired[i].cacheHit,
    ...(acquired[i].fallbackReason ? { fallbackReason: acquired[i].fallbackReason } : {}),
  })), null, 2) + '\n', { flag: 'wx' });
  const spec = { language: 'rp/1', domain: 'web', name: plan.title, pages: [
    { id: 'launch', name: plan.title, canvas: { w: 1440, h: 800 }, composition: {
      layout: 'flagship', brand: plan.brand, title: plan.title, displayFont: plan.displayFont, ...(plan.theme === undefined ? {} : { theme: plan.theme }),
      ...(plan.artDirection === undefined ? {} : { artDirection: plan.artDirection }),
      navigation: plan.navigation, blocks,
    } },
  ] };
  return { spec, report: { manifest, slotCount: slots.length, cacheHits: acquired.filter(row => row.cacheHit).length } };
}
