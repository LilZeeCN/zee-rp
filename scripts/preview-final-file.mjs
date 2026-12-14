import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertNotProtected } from './engine.mjs';

const manifestName = 'zee-final-file.json';
export const finalFileHash = path => {
  assertNotProtected(path);
  return createHash('sha256').update(readFileSync(path)).digest('hex');
};
const error = (code, message) => Object.assign(new Error(message), { code });

function digestTree(dir) {
  const hash = createHash('sha256');
  function read(relative) {
    for (const entry of readdirSync(join(dir, relative), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
      const path = join(relative, entry.name);
      if (path === manifestName) continue;
      if (entry.isDirectory()) read(path);
      else if (entry.isFile()) hash.update(JSON.stringify([path, finalFileHash(join(dir, path))]));
      else throw error('E_HTML_FINAL_TREE', '官方预览目录包含非普通文件。');
    }
  }
  read('');
  return hash.digest('hex');
}

export function checkRpHash(source, sha) {
  if (!/^[a-f0-9]{64}$/.test(sha) || finalFileHash(source) !== sha) {
    throw error('E_HTML_FINAL_RP', '当前 RP 字节与保存重开时记录的 SHA-256 不一致。');
  }
}

export function bindFinalExport(source, html, sha) {
  checkRpHash(source, sha);
  const manifest = { version: 1, rpSha256: sha, htmlSha256: digestTree(html) };
  writeFileSync(join(html, manifestName), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
  return manifest;
}

export function checkFinalExport(source, html, sha) {
  if (!source || !html) throw error('E_HTML_FINAL_INPUT', '最终回放同时需要 RP 文件与对应的官方 HTML 目录。');
  checkRpHash(source, sha);
  let manifest;
  try { manifest = JSON.parse(readFileSync(join(html, manifestName), 'utf8')); }
  catch { throw error('E_HTML_FINAL_MANIFEST', '官方 HTML 缺少最终 RP 文件的导出记录。'); }
  if (manifest?.version !== 1 || manifest.rpSha256 !== sha || manifest.htmlSha256 !== digestTree(html)) {
    throw error('E_HTML_FINAL_MISMATCH', '官方 HTML 文件内容发生变化，或对应另一份 RP。');
  }
  return manifest;
}
