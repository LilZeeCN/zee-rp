// 机械化强制执行 Axure RP9/RP11 二进制容器、记录顺序、版本边界、.rplib 与浏览器内核不变量
// （取代 docs/rp-format-spec.md 中的散文约束，进 CI 锁死）
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

import { synthesizeBlankProject } from '../scripts/blank-synthesizer.mjs';
import { buildLibrary } from '../scripts/build-library.mjs';
import { readRp } from '../scripts/rp-read.mjs';
import { encodeManifest, readManifest, readRecords } from '../scripts/rp-records.mjs';
import { parsePayload } from '../scripts/parse-payload.mjs';
import { runDoctor } from '../scripts/doctor.mjs';
import {
  RP11_ONLY_CLASSES,
  RP11_ONLY_EVENTS,
  RP11_ONLY_FCALLS,
  RP9_REQUIRED_KEYS,
} from '../scripts/version-fields.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('容器头、LZ4 manifest 压缩与版本边界（RP9 vs RP11）符合规范不变量', () => {
  for (const [version, versionPart, fileBuild, asmRev] of [
    [9, '9.0.0.3754.version', 1, 3754],
    [11, '11.0.0.4137.version', 0, 4137],
  ]) {
    const bytes = synthesizeBlankProject({ version });
    // §1 8 字节外层头: 0xAC 0xEF + u16 LE version + u32 LE manifestLength
    assert.equal(bytes[0], 0xac);
    assert.equal(bytes[1], 0xef);
    assert.equal(bytes.readUInt16LE(2), version);
    const manifestLength = bytes.readUInt32LE(4);
    const manifest = readManifest(bytes);
    assert.equal(manifest.dataStart, 8 + manifestLength);

    // §1.1 LZ4 manifest 必须有真实压缩（不能为纯字面量）
    const rawJsonLen = Buffer.byteLength(JSON.stringify(manifest.value), 'utf8');
    assert.ok(manifestLength < rawJsonLen, `RP${version} manifest 须真压缩 (${manifestLength} < ${rawJsonLen})`);

    // §5 版本部件与 DocumentSettings 历史
    const parts = manifest.value.root.parts || {};
    assert.ok(versionPart in parts, `RP${version} 缺少 ${versionPart}`);
    assert.ok('DesignDocument' in parts, `RP${version} 缺少 DesignDocument`);
    assert.ok('DocumentSettings' in parts, `RP${version} 缺少 DocumentSettings`);

    const records = readRecords(bytes);
    const settingsRec = records.find(r => r.className === 'Axure:DocumentSettings');
    assert.ok(settingsRec, `RP${version} 缺少 Axure:DocumentSettings 记录`);
    const parsedSettings = parsePayload(settingsRec);
    const settingsObj = parsedSettings.roots.find(n => n.tag === 9 && settingsRec.strings[n.classIndex - 1] === 'Axure:DocumentSettings');
    assert.ok(settingsObj);
    const fieldMap = new Map(settingsObj.body.entries.map(([k, v]) => [settingsRec.strings[k.value - 1], v]));
    const decodeVer = listNode => Object.fromEntries(
      listNode.items[0].entries.map(([k, v]) => [settingsRec.strings[k.value - 1], v.value]),
    );
    assert.deepEqual(decodeVer(fieldMap.get('FileVersionHistory')), { Major: version, Minor: 0, Build: fileBuild, Revision: 0 });
    assert.deepEqual(decodeVer(fieldMap.get('AssemblyVersionHistory')), { Major: version, Minor: 0, Build: 0, Revision: asmRev });

    const summary = readRp(bytes);
    assert.equal(summary.problems.length, 0, JSON.stringify(summary.problems));
    assert.equal(summary.counts.danglingRefs, 0);
    assert.equal(summary.counts.sentinelSlotsNonZero, 0);
  }
});

test('物理记录序不变量：PanelState 必须在所属 Page 之前，乱序时 readRp 立即报错', () => {
  const work = mkdtempSync(join(tmpdir(), 'zee-panel-order-'));
  try {
    const specPath = join(work, 'panel.rp1');
    const outRp = join(work, 'panel.rp');
    writeFileSync(specPath, [
      'rp/1 target=9 name="PanelOrder" domain=web',
      'page #home name="主页" canvas=[400,320]',
      '  column #root padding=12 gap=8',
      '    dynamic-panel #tabs [360x120]',
      '      state #s1 name="状态一"',
      '        label #t1 [200x28] "A"',
      '      state #s2 name="状态二"',
      '        label #t2 [200x28] "B"',
    ].join('\n'), 'utf8');
    execFileSync(process.execPath, [join(ROOT, 'scripts/proto.mjs'), 'generate', '--spec', specPath, '--out-dir', join(work, 'build'), '--out-rp', outRp], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    const bytes = readFileSync(outRp);
    const records = readRecords(bytes);
    const pageIdx = records.findIndex(r => r.className === 'Axure:Page');
    const psIndices = records.map((r, i) => (r.className === 'Axure:PanelState' ? i : -1)).filter(i => i >= 0);
    assert.ok(pageIdx >= 0 && psIndices.length >= 2, '应包含 Page 与至少 2 个 PanelState');
    for (const idx of psIndices) {
      assert.ok(idx < pageIdx, `PanelState #${idx} 必须位于 Page #${pageIdx} 之前`);
    }
    const clean = readRp(bytes);
    assert.equal(clean.problems.length, 0, JSON.stringify(clean.problems));

    // 反例：把第一个 PanelState 物理挪到 Page 之后，readRp 必须检出 panel-state-after-page
    const manifest = readManifest(bytes);
    const reordered = records.filter((_, i) => i !== psIndices[0]);
    reordered.push(records[psIndices[0]]);
    const oldOffsetToNew = new Map();
    const chunks = [];
    let relOffset = 0;
    for (const rec of reordered) {
      const oldRel = rec.offset - 8 - manifest.dataStart;
      oldOffsetToNew.set(oldRel, relOffset);
      const gz = gzipSync(rec.raw);
      const prefix = Buffer.alloc(8);
      prefix.writeUInt32LE(gz.length, 4);
      chunks.push(prefix, gz);
      relOffset += 8 + gz.length;
    }
    const clonedManifest = structuredClone(manifest.value);
    const remap = node => {
      for (const [k, v] of Object.entries(node.parts || {})) {
        if (oldOffsetToNew.has(v)) node.parts[k] = oldOffsetToNew.get(v);
      }
      for (const child of Object.values(node.children || {})) remap(child);
    };
    remap(clonedManifest.root);
    const badBytes = Buffer.concat([encodeManifest(bytes.subarray(0, 8), clonedManifest), ...chunks]);
    const badSummary = readRp(badBytes);
    assert.ok(
      badSummary.problems.some(p => p.kind === 'panel-state-after-page'),
      `乱序 PanelState 必须触发 panel-state-after-page，实际: ${JSON.stringify(badSummary.problems)}`,
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('.rplib 原生组件库格式：DesignDocument 固定 document-type=2 与 SavedEdition=2', () => {
  const blank9 = synthesizeBlankProject({ version: 9 });
  const res = buildLibrary(blank9, { version: 9 });
  const records = readRecords(res.file);
  const docRec = records.find(r => r.className === 'Axure:DesignDocument');
  assert.ok(docRec, '缺少 DesignDocument');
  const parsed = parsePayload(docRec);
  const docObj = parsed.roots.find(n => n.tag === 9 && docRec.strings[n.classIndex - 1] === 'Axure:DesignDocument');
  assert.ok(docObj);
  const entries = new Map(docObj.body.entries.map(([k, v]) => [docRec.strings[k.value - 1], v.value]));
  assert.equal(entries.get('document-type'), 2);
  assert.equal(entries.get('SavedEdition'), 2);
});

test('rp-browser-core.mjs 保持零 Node 内建与零 Buffer 静态约束', () => {
  const src = readFileSync(join(ROOT, 'scripts/rp-browser-core.mjs'), 'utf8');
  assert.ok(!/['"]node:[a-z0-9_-]+['"]/.test(src), 'rp-browser-core.mjs 不得引用 node:* 模块');
  assert.ok(!/\bBuffer\./.test(src), 'rp-browser-core.mjs 不得依赖 Node Buffer');
});

test('RP11 专属门禁常量、RP9 PackageInfo root-panel-infos 与 doctor 环境变量覆盖表保持可机检', () => {
  assert.ok(RP11_ONLY_CLASSES.includes('Axure:InteractionApplyStyle'));
  assert.ok('OnErrorSet' in RP11_ONLY_EVENTS);
  assert.ok(RP11_ONLY_FCALLS.has('GetErrorState'));
  assert.ok(RP9_REQUIRED_KEYS.FadeWidgetInfo?.includes('vertical'));
  assert.ok(RP9_REQUIRED_KEYS.SetPanelStateInfo?.includes('vertical'));

  // RP9 PackageInfo 必须带 root-panel-infos
  const blank9 = synthesizeBlankProject({ version: 9 });
  const docRec = readRecords(blank9).find(r => r.className === 'Axure:DesignDocument');
  assert.ok(docRec.strings.includes('root-panel-infos'), 'RP9 DesignDocument 必须声明 root-panel-infos');

  const doc = runDoctor();
  for (const key of [
    'ZEE_PYTHON',
    'CHROME_BIN',
    'AXURE_BLANK_TEMPLATE_RP9',
    'AXURE_BLANK_TEMPLATE_RP11',
    'AXURE_APP_RP9',
    'AXURE_APP_RP11',
    'AXURE_SETTINGS_ROOT',
    'AXURE_RUNTIME_SCRIPTS',
  ]) {
    assert.ok(key in doc.envOverrides, `doctor.envOverrides 缺少 ${key}`);
  }
});
