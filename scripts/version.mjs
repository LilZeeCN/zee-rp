// Axure 版本边界：文件头识别 + 目标版本解析 + 宿主/模板/安装根按版本绑定。
//
// 文件头结构：magic 0xAC 0xEF + u16 LE 版本号。
//   Axure RP 9  -> ac ef 09 00
//   Axure RP 11 -> ac ef 0b 00
// 版本号是「文件自己的属性」。写侧的字段编码必须跟它走，不能按「本机此刻开着哪个 Axure」猜，
// 也不能只改文件头当降级器——两版的字段类型与值语义都不同（见 version-fields.mjs）。
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

export const DEFAULT_VERSION = 11;
export const MAGIC0 = 0xac;
export const MAGIC1 = 0xef;

// Windows 用 %APPDATA%，其余平台沿用原模板位置。
const TEMPLATE_DIR = (() => {
  if (process.platform === 'win32') {
    return join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'zee-axure', 'templates');
  }
  return join(homedir(), 'Library', 'Application Support', 'zee-axure', 'templates');
})();

const firstExisting = paths => paths.find(p => p && existsSync(p)) || paths.find(Boolean) || '';

// Axure 可执行文件：显式环境变量 > 各平台常见安装位置。
// Windows 额外检查盘符根目录下的便携版（AxureRP9.exe 与 DefaultSettings 同级）。
export function appPathCandidates(version, platform = process.platform) {
  const v = Number(version);
  const env = process.env[`AXURE_APP_RP${v}`];
  const candidates = [];
  if (env) candidates.push(env);
  if (platform === 'win32') {
    const exe = `AxureRP${v}.exe`;
    const bases = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], 'C:\\Program Files', 'C:\\Program Files (x86)'].filter(Boolean);
    for (const base of bases) candidates.push(join(base, 'Axure', `Axure RP ${v}`, exe));
    for (const drive of ['C:', 'D:', 'E:']) candidates.push(`${drive}\\${exe}`);
  } else if (platform === 'darwin') {
    candidates.push(`/Applications/Axure RP ${v}.app`);
    if (process.env.HOME) candidates.push(join(process.env.HOME, 'Applications', `Axure RP ${v}.app`));
  }
  return [...new Set(candidates)];
}

function appPathFor(version) {
  const env = process.env[`AXURE_APP_RP${version}`];
  if (env) return env;
  return firstExisting(appPathCandidates(version));
}

function spec(version) {
  const v = Number(version);
  const table = {
    9: {
      version: 9,
      label: 'Axure RP 9',
      appPath: appPathFor(9),
      bundleId: process.env.AXURE_BUNDLE_RP9 || 'com.axure.AxureRP9',
      processName: 'Axure RP 9',
      templateEnv: 'AXURE_BLANK_TEMPLATE_RP9',
      defaultTemplate: join(TEMPLATE_DIR, 'axure-rp9-blank.rp'),
    },
    11: {
      version: 11,
      label: 'Axure RP 11',
      appPath: appPathFor(11),
      bundleId: process.env.AXURE_BUNDLE_RP11 || 'com.axure.AxureRP11',
      processName: 'Axure RP 11',
      templateEnv: 'AXURE_BLANK_TEMPLATE_RP11',
      defaultTemplate: join(TEMPLATE_DIR, 'axure-rp11-blank.rp'),
    },
  };
  const found = table[v];
  if (!found) {
    throw new Error(`Unsupported Axure version ${JSON.stringify(version)}. Supported: ${Object.keys(table).join(', ')}`);
  }
  return found;
}

export function supportedVersions() { return [9, 11]; }
export function versionSpec(version) { return spec(version); }
export function versionLabel(version) { return spec(version).label; }
export function bundleId(version) { return spec(version).bundleId; }
export function installRoot(version) {
  const v = spec(version);
  if (process.platform === 'win32') {
    // 显式环境变量优先：直接给 DefaultSettings，或给安装根目录。
    const direct = process.env[`AXURE_DEFAULT_SETTINGS_RP${v.version}`];
    if (direct) return direct;
    const root = process.env[`AXURE_INSTALL_ROOT_RP${v.version}`];
    if (root) return existsSync(join(root, 'DefaultSettings')) ? join(root, 'DefaultSettings') : root;
    // 便携版：DefaultSettings 与 exe 同级；标准安装：安装目录下。
    if (v.appPath) {
      const beside = join(dirname(v.appPath), 'DefaultSettings');
      if (existsSync(beside)) return beside;
    }
    const bases = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], 'C:\\Program Files', 'C:\\Program Files (x86)'].filter(Boolean);
    for (const base of bases) {
      const p = join(base, 'Axure', `Axure RP ${v.version}`, 'DefaultSettings');
      if (existsSync(p)) return p;
    }
    return join(dirname(v.appPath || 'C:\\'), 'DefaultSettings');
  }
  return join(v.appPath, 'Contents/Resources/DefaultSettings');
}

// 从 .rp 字节流读版本；不是 Axure 容器或版本未知时抛错（不猜）。
export function detectFileVersion(file) {
  if (!file || file.length < 8) throw new Error('Not an Axure .rp container: too short');
  if (file[0] !== MAGIC0 || file[1] !== MAGIC1) {
    throw new Error(`Not an Axure .rp container: magic ${file[0]?.toString(16)} ${file[1]?.toString(16)} != ac ef`);
  }
  const version = file.readUInt16LE(2);
  spec(version);                       // 未支持的版本在这里抛错
  return version;
}

export function tryDetectFileVersion(file) {
  try { return detectFileVersion(file); } catch { return null; }
}

// 目标版本：显式参数 > AXURE_TARGET_VERSION > 默认 11（保持 RP 11 默认行为不变）。
export function resolveTargetVersion(explicit) {
  if (explicit !== undefined && explicit !== null && explicit !== '') return spec(explicit).version;
  const env = process.env.AXURE_TARGET_VERSION;
  if (env) return spec(env).version;
  return DEFAULT_VERSION;
}

export function templateCandidates(version) {
  const s = spec(version);
  const out = [];
  if (process.env[s.templateEnv]) out.push({ path: process.env[s.templateEnv], from: s.templateEnv });
  out.push({ path: s.defaultTemplate, from: 'default' });
  out.push({ path: join(tmpdir(), `axure-rp${s.version}-blank.rp`), from: 'tmp-fallback' });
  if (tmpdir() !== '/tmp') out.push({ path: `/tmp/axure-rp${s.version}-blank.rp`, from: 'tmp-fallback' });
  return out;
}

export function appExists(version) {
  return existsSync(spec(version).appPath);
}

// 本机正在运行的 Axure 版本（可能同时开着 9 和 11）。
export function runningVersions() {
  if (process.platform !== 'darwin') return [];
  let out = '';
  try {
    out = spawnSync('pgrep', ['-fl', 'Axure RP'], { encoding: 'utf8' }).stdout ?? '';
  } catch { return []; }
  return supportedVersions().filter(v => out.includes(spec(v).appPath));
}

// 宿主绑定：显式指定 > AXURE_TARGET_VERSION > 唯一在跑的 Axure > 报错。
// 双版本并行时「第一个名字含 Axure 的进程」会选错程序，所以这里不猜。
export function resolvePasteTarget({ version, bundleId } = {}) {
  if (process.platform !== 'darwin') {
    throw new Error('宿主绑定与菜单自动化仅支持 macOS；Windows 请使用原生 backend，或在 Axure 中手动执行 Ctrl+V。');
  }
  if (bundleId) {
    const hit = supportedVersions().find(v => spec(v).bundleId === bundleId);
    if (!hit) throw new Error(`Unknown Axure bundle id "${bundleId}". Known: ${supportedVersions().map(v => spec(v).bundleId).join(', ')}`);
    return spec(hit);
  }
  if (version !== undefined && version !== null && version !== '') return spec(version);
  if (process.env.AXURE_TARGET_VERSION) return spec(process.env.AXURE_TARGET_VERSION);
  const running = runningVersions();
  if (running.length === 1) return spec(running[0]);
  if (running.length === 0) {
    throw new Error('No running Axure detected. Start Axure RP 9 or 11, or pass an explicit target version / bundle id.');
  }
  throw new Error(`Multiple Axure versions are running (${running.join(', ')}); refusing to guess. Pass --version 9|11 or set AXURE_TARGET_VERSION.`);
}
