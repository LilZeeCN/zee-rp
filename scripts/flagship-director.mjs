import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertNotProtected, assertWritable } from './engine.mjs';
import { spawnPythonSync } from './python.mjs';

// Native frames in rplang/flagship.py use a 1000px rail for director pages.
const frames = { hero: [560, 520], bento: [[576, 484], [352, 234], [352, 234]],
  detail: [472, 502], configurator: [642, 428] };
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

  const shot = ([w, h], safeSide) => ({
    shot: '<unique shot id>', subject: '<product, angle and composition>',
    safeSide, focus: { x: 0.5, y: 0.5 }, ratio: [w, h],
    source: { kind: 'image', path: '<local image>' },
  });
  return { status: 'needs-storyboard', route, brief,
    nextAction: '按原始需求写完整导演剧本（保留用户原文和事实）；逐项替换示意文字和镜头。可先用 generate_prototype({director}) 校验，再用 {director, output} 自动供图和编译。',
    storyboard: { version: 1, brand: '<brand>', title: '<product title>', displayFont: 'Arial',
      navigation: [{ label: 'Explore', target: 'features' }, { label: 'Finishes', target: 'finishes' }],
      chapters: [
        { id: 'intro', role: 'hero', tone: 'dark', title: '<hero title>', body: '<hero copy>',
          visualIntent: '<first visual beat>', asset: shot(frames.hero, 'left'),
          cta: { label: 'Explore', target: 'features' } },
        { id: 'features', role: 'bento', tone: 'light', title: '<feature story>', visualIntent: '<three different details>',
          reveal: 'fade', tiles: frames.bento.map((frame, i) => ({ id: 'feature' + (i + 1),
            title: '<feature title>', asset: shot(frame, 'bottom') })) },
        { id: 'material', role: 'detail', tone: 'dark', title: '<material story>', visualIntent: '<material in use>',
          reveal: 'rise', asset: shot(frames.detail, 'left') },
        { id: 'finishes', role: 'configurator', tone: 'light', title: '<finish story>', visualIntent: '<same camera, two finish renders>', titleLines: 2,
          options: ['first', 'second'].map(id => ({ id, label: '<finish name>', asset: shot(frames.configurator, 'left') })) },
      ] },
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

function validateDirector(plan) {
  keys(plan, ['version', 'brand', 'title', 'displayFont', 'navigation', 'chapters'], '/director');
  if (plan.version !== 1) reject('/director/version', '导演剧本需要 version: 1。');
  for (const field of ['brand', 'title', 'displayFont']) copy(plan[field], '/director/' + field);
  list(plan.chapters, 4, 6, '/director/chapters');
  const ids = new Set(['masthead']), shots = new Set(), sources = new Set(), slots = [];

  function slot(asset, frame, safeSide, at, contain = false) {
    keys(asset, ['shot', 'subject', 'safeSide', 'focus', 'ratio', 'bounds', 'source'], at);
    id(asset.shot, at + '/shot');
    if (shots.has(asset.shot)) reject(at + '/shot', '同页镜头必须独立：' + asset.shot, 'E_DIRECTOR_ASSET_DUPLICATE');
    shots.add(asset.shot);
    copy(asset.subject, at + '/subject');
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
    if (!['image', 'blender'].includes(source.kind)) reject(at + '/source/kind', '选 image 或 blender。');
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

  for (const [index, chapter] of plan.chapters.entries()) {
    const at = '/director/chapters/' + index;
    const extra = { hero: ['asset', 'cta'], bento: ['tiles'], detail: ['asset'], configurator: ['options', 'titleLines'] };
    if (!Object.hasOwn(extra, chapter?.role ?? '')) reject(at + '/role', '只接受 hero、bento、detail、configurator。');
    const role = chapter.role;
    keys(chapter, ['id', 'role', 'tone', 'title', 'body', 'eyebrow', 'reveal', 'visualIntent', ...extra[role]], at);
    id(chapter.id, at + '/id');
    if (ids.has(chapter.id)) reject(at + '/id', '章节 ID 重复。');
    ids.add(chapter.id);
    if ((role === 'hero') !== (index === 0)) reject(at + '/role', '首节必须为唯一 Hero。');
    if (!['dark', 'light'].includes(chapter.tone) || (index === 0 && chapter.tone !== 'dark'))
      reject(at + '/tone', '由深色首屏开场，每节指定 dark 或 light。');
    for (const key of ['title', 'visualIntent']) copy(chapter[key], at + '/' + key);
    for (const key of ['body', 'eyebrow']) if (chapter[key] !== undefined && typeof chapter[key] !== 'string') reject(at + '/' + key, '需要文本。');
    if (role === 'configurator' && (!Number.isInteger(chapter.titleLines) ||
        chapter.titleLines < chapter.title.split('\n').length || chapter.titleLines > 3))
      reject(at + '/titleLines', '填写配色标题预计占用的 1–3 行。');
    if (chapter.reveal !== undefined && (role === 'hero' || !['fade', 'rise'].includes(chapter.reveal)))
      reject(at + '/reveal', '滚动入场用 fade 或 rise，首节直接可见。');
    if (role === 'hero' || role === 'detail') slot(chapter.asset, frames[role], 'left', at + '/asset', role === 'hero');
    else {
      const tile = role === 'bento';
      const field = tile ? 'tiles' : 'options';
      list(chapter[field], tile ? 3 : 2, tile ? 3 : 4, at + '/' + field);
      const itemIds = new Set();
      for (const [i, item] of chapter[field].entries()) {
        const ip = at + '/' + field + '/' + i;
        keys(item, tile ? ['id', 'title', 'body', 'asset', 'icon'] : ['id', 'label', 'asset'], ip);
        id(item.id, ip + '/id');
        if (itemIds.has(item.id)) reject(ip + '/id', '同章 ID 重复。');
        itemIds.add(item.id);
        copy(item[tile ? 'title' : 'label'], ip);
        for (const key of ['body', 'icon']) if (item[key] !== undefined) copy(item[key], ip + '/' + key);
        slot(item.asset, tile ? frames.bento[i] : frames.configurator, tile ? 'bottom' : 'left', ip + '/asset');
      }
    }
  }
  const roles = new Set(plan.chapters.map(chapter => chapter.role));
  const cuts = plan.chapters.filter((chapter, i) => i > 0 && chapter.tone !== plan.chapters[i - 1].tone).length;
  if (roles.size !== 4 || cuts < 2 || !plan.chapters.some(chapter => chapter.reveal)) {
    reject('/director/chapters', '四种章节角色须齐备，至少有两次明暗切换和一次滚动入场。');
  }
  route(plan.chapters[0].cta, '/director/chapters/0/cta');
  if (plan.chapters[0].cta.target === plan.chapters[0].id) reject('/director/chapters/0/cta', '首屏按钮指向后续章节。');
  list(plan.navigation, 1, 4, '/director/navigation');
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
  const removePlanning = ({ asset, ...item }) => ({ ...item, image: imagery(asset) });
  const blocks = plan.chapters.map(({ asset, visualIntent, ...chapter }) => {
    if (asset) return { ...chapter, image: imagery(asset), ...(chapter.role === 'hero' ? { imagePlacement: 'product' } : {}) };
    if (chapter.role === 'bento') return { ...chapter, tiles: chapter.tiles.map(removePlanning) };
    return { ...chapter, options: chapter.options.map(removePlanning) };
  });
  const manifest = join(stage, 'director-assets.json');
  writeFileSync(manifest, JSON.stringify(outcomes.assets.map((item, i) => ({
    ...item, chapterSlot: slots[i].at, subject: slots[i].subject, ratio: slots[i].ratio, safeSide: slots[i].safeSide,
    provider: acquired[i].provider, cacheHit: acquired[i].cacheHit,
    ...(acquired[i].fallbackReason ? { fallbackReason: acquired[i].fallbackReason } : {}),
  })), null, 2) + '\n', { flag: 'wx' });
  const spec = { language: 'rp/1', domain: 'web', name: plan.title, pages: [
    { id: 'launch', name: plan.title, canvas: { w: 1440, h: 800 }, composition: {
      layout: 'flagship', brand: plan.brand, title: plan.title, displayFont: plan.displayFont,
      navigation: plan.navigation, blocks,
    } },
  ] };
  return { spec, report: { manifest, slotCount: slots.length, cacheHits: acquired.filter(row => row.cacheHit).length } };
}
