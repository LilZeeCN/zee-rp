import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertNotProtected, assertWritable } from './engine.mjs';
import { spawnPythonSync } from './python.mjs';

const renderScript = fileURLToPath(new URL('./flagship-render.py', import.meta.url));
const cropScript = fileURLToPath(new URL('./flagship-crop.py', import.meta.url));
const sha = data => createHash('sha256').update(data).digest('hex');

function reject(pointer, message, code) {
  throw Object.assign(new Error(message), { code, pointer, diagnostics: [{ code, pointer, message }] });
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

export function prepareDesignAssets(slots, { base, stage, cacheDir, noCache = false, directory, pointer, allowRepeatedSources = false }) {
  const assets = join(stage, directory);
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
    acquired.push({ ...slot, ...row, allowRepeatedSources, sourceSha256: sha(readFileSync(row.file)), output: join(assets, slot.shot + '.png') });
  }
  const result = spawnPythonSync([cropScript], { cwd: base, input: JSON.stringify(acquired), encoding: 'utf8',
    timeout: 120_000, maxBuffer: 4_000_000 });
  let outcomes;
  try { outcomes = JSON.parse(result.stdout); }
  catch { reject(pointer, result.error?.message || result.stderr || '素材裁切未完成。', 'E_DIRECTOR_ASSET'); }
  if (outcomes.error) reject(outcomes.pointer, outcomes.error, outcomes.code);
  if (result.status !== 0) reject(pointer, result.stderr || '素材裁切未完成。', 'E_DIRECTOR_ASSET');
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
  const manifest = join(stage, directory + '.json');
  writeFileSync(manifest, JSON.stringify(outcomes.assets.map((item, i) => ({
    ...item, slot: slots[i].at, ...(directory === "director-assets" ? { chapterSlot: slots[i].at } : {}), source: slots[i].source, sourceSha256: acquired[i].sourceSha256, subject: slots[i].subject, ratio: slots[i].ratio, safeSide: slots[i].safeSide,
    provider: acquired[i].provider, cacheHit: acquired[i].cacheHit,
    ...(acquired[i].fallbackReason ? { fallbackReason: acquired[i].fallbackReason } : {}),
  })), null, 2) + '\n', { flag: 'wx' });
  return { manifest, slotCount: slots.length, cacheHits: acquired.filter(row => row.cacheHit).length };
}
