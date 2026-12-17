// Cross-platform contract checks for the build-qualified Windows RP9 native-assembly backend.
// Real accepted/rejected/export proof requires Windows + Axure RP9 9.0.0.3665 and is not fabricated here.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { nativeHostReadiness } from '../tools/native-assembly/bridge.mjs';
import { releaseCandidate } from '../scripts/pack-release.mjs';

test('Windows worker source is shipped and stays independent from the macOS bootstrap', () => {
  const path = 'tools/native-assembly/Worker.Win.cs';
  assert.equal(releaseCandidate(path), true);
  assert.equal(releaseCandidate('tools/native-assembly/Worker.cs'), true);
  assert.equal(releaseCandidate('tools/native-assembly/Other.cs'), false);
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.ok(pkg.files.includes(path));
  assert.ok(pkg.files.includes('tools/native-assembly/Worker.cs'));
  const source = readFileSync(new URL('../tools/native-assembly/Worker.Win.cs', import.meta.url), 'utf8');
  assert.match(source, /class HeadlessPlatformServices/);
  assert.match(source, /override void OpenPrototype/);
  assert.doesNotMatch(source, /MObjc|MCocoa|CoreFoundation|CoreText|InitializeMac/);
  assert.match(source, /\/\/ The source deliberately uses C# 5 syntax/);
});

test('nativeHostReadiness reports a verified build only for a supported host, never throws', () => {
  const status = nativeHostReadiness(9);
  assert.equal(typeof status.ready, 'boolean');
  assert.equal(typeof status.installed, 'boolean');
  if (status.ready) {
    assert.equal(status.platform, process.platform);
    assert.match(status.build, /^9\.0\.0\.\d+$/);
    if (process.platform === 'win32') {
      assert.equal(status.build, '9.0.0.3665');
      assert.equal(status.workerArch, 'X86');
      assert.equal(status.reason, null);
    }
  } else if (status.installed) {
    assert.equal(typeof status.reason, 'string');
    assert.ok(status.reason.length > 0);
  }
});
