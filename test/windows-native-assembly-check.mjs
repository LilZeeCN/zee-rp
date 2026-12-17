// Cross-platform contract checks for the unified C# 5 native-assembly worker and Windows RP9 profile.
// Real Windows accepted/rejected/export/daemon proof against Axure RP9 9.0.0.3665 requires Windows + Axure
// and is not fabricated here; on Windows CI/hosts without Axure, csc.exe compiles and executes Worker.cs against stubs.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { locateInstallation, nativeHostReadiness } from '../tools/native-assembly/bridge.mjs';
import { releaseCandidate } from '../scripts/pack-release.mjs';
import { appPathCandidates } from '../scripts/version.mjs';

const WINFORMS_STUB_SOURCE = `
namespace System.Windows.Forms { public static class Application { public static void EnableVisualStyles() {} } }
`;

const WIN_STUBS_SOURCE = `
using System;
using System.Collections.Generic;
using System.Reflection;
[assembly: AssemblyVersion("9.0.0.3665")]
namespace Axure.Constants { public enum IxEventType { OnClick = 0 } }
namespace Axure.IO { public enum AccessMode { Read } }
namespace Axure.Platform {
  public enum Browser { Default }
  public sealed class FakeApplicationFiles {
    public string StartupPath { get; internal set; }
    public void Initialize() {}
  }
  public static class AxPlatform {
    private static readonly FakeApplicationFiles Files = new FakeApplicationFiles();
    public static object ApplicationFiles { get { return Files; } }
    public static void RegisterPlatformInformation(object info) {}
    public static void RegisterPlatformServiceProvider(object provider) {}
  }
  namespace Win32 {
    public class W32PlatformInformation {}
    public class WxPlatformServices { public virtual void OpenPrototype(string url, Axure.Platform.Browser browser) {} }
    namespace Direct2d { public static class Dx { public static void Init() {} } }
  }
}
namespace Axure.Document {
  public enum RPTreeMapNodeType { PackageHandle }
  public class RPTreeMapNode {
    public RPTreeMapNodeType NodeType { get; set; }
    public object NodeValue { get; set; }
    public IEnumerable<RPTreeMapNode> ChildNodes { get; set; }
  }
  public class RPPackageHandle { public Guid Value { get; set; } }
  public class RPRectangle {
    public double X { get; set; } public double Y { get; set; }
    public double Width { get; set; } public double Height { get; set; }
  }
}
namespace Axure.DocumentModel.Objects {
  public class DummyWidget {}
}
namespace Axure.DocumentAPI {
  public class RPPackage : IDisposable { public void Dispose() {} }
  public class RPSitemap { public IEnumerable<Axure.Document.RPTreeMapNode> RootNodes { get; set; } }
  public class RPDocument : IDisposable {
    public static RPDocument Load(ach file) { return null; }
    public RPSitemap Sitemap { get; set; }
    public RPPackage LoadPackage(Axure.Document.RPPackageHandle handle) { return null; }
    public void Dispose() {}
  }
  public class RPDiagram { public IEnumerable<RPWidget> Widgets { get; set; } }
  public class RPWidget { public string Name { get; set; } public Axure.Document.RPRectangle Rectangle { get; set; } }
  public class RPPage : RPPackage {
    public Axure.Document.RPPackageHandle PackageHandle { get; set; }
    public string PackageName { get; set; }
    public RPDiagram Diagram { get; set; }
  }
  namespace Widgets { public class RPTextbox : RPWidget { public int MaxLength { get; set; } } }
}
namespace Axure.Generators.Generators {
  public class HtmlPrototypeGenerator {
    public HtmlPrototypeGenerator(on config) {}
    public bool Generate(ach file, object a, object b) { return true; }
  }
}
public class ach : IDisposable {
  public void b(bool v) {}
  public bool a(string path, out string error, bool x, Axure.IO.AccessMode mode) { error = null; return true; }
  public oj a() { return null; }
  public void Dispose() {}
}
public class oj {}
public class on : IDisposable {
  public on(oj root) {}
  public void e(string destination) {}
  public void Dispose() {}
}
public class abf {}
public static class lk { public static void a(abf x) {} }
`;

function findDotnet() {
  return process.env.ZEE_DOTNET || [
    ...(process.env.PATH ?? '').split(delimiter).filter(Boolean).map(dir => join(dir, 'dotnet')),
    '/opt/homebrew/bin/dotnet',
    '/usr/local/share/dotnet/dotnet',
    join(homedir(), '.dotnet/dotnet'),
  ].find(existsSync) || null;
}

function parseAssemblyRows(stdout) {
  return stdout.split(/\r?\n/).filter(line => line.startsWith('zee-assembly:')).map(line => {
    const [kind, ...values] = line.slice('zee-assembly:'.length).split('\t');
    return { kind, values: values.map(value => Buffer.from(value, 'base64').toString('utf8')) };
  });
}

test('Single unified C# 5 Worker.cs and text-shaping.cs are shipped and Worker.Win.cs is removed', () => {
  const unifiedPath = 'tools/native-assembly/Worker.cs';
  const shaperPath = 'studio/text-shaping.cs';
  const removedPath = 'tools/native-assembly/Worker.Win.cs';
  assert.equal(releaseCandidate(unifiedPath), true);
  assert.equal(releaseCandidate(shaperPath), true);
  assert.equal(releaseCandidate(removedPath), false);
  assert.equal(releaseCandidate('tools/native-assembly/Other.cs'), false);
  assert.equal(existsSync(new URL('../tools/native-assembly/Worker.Win.cs', import.meta.url)), false);

  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.ok(pkg.files.includes(unifiedPath));
  assert.ok(pkg.files.includes(shaperPath));
  assert.equal(pkg.files.includes(removedPath), false);

  const source = readFileSync(new URL('../tools/native-assembly/Worker.cs', import.meta.url), 'utf8');
  assert.match(source, /#if WIN32/);
  assert.match(source, /#else/);
  assert.match(source, /class HeadlessPlatformServices/);
  assert.match(source, /override void OpenPrototype/);
  assert.match(source, /RunDaemon\(\)/);
  assert.match(source, /Members\(args\[5\]\)/);
  assert.match(source, /Catalog\(\)/);
  assert.match(source, /C# 5 syntax/);
});

test('Worker.cs #if WIN32 compiles cleanly under Roslyn -langversion:5', t => {
  const dotnet = findDotnet();
  if (!dotnet) return t.skip('Requires local .NET SDK to run Roslyn C# 5 compile gate');
  const sdk = spawnSync(dotnet, ['--list-sdks'], { encoding: 'utf8' }).stdout?.trim().split(/\r?\n/)
    .map(line => /^(\d+(?:\.\d+){2}[^ ]*) \[(.+)\]$/.exec(line)).filter(Boolean).at(-1);
  const runtime = spawnSync(dotnet, ['--list-runtimes'], { encoding: 'utf8' }).stdout?.trim().split(/\r?\n/)
    .map(line => /^Microsoft\.NETCore\.App (\d+\.\d+\.\d+) \[(.+)\]$/.exec(line)).filter(Boolean).at(-1);
  if (!sdk || !runtime) return t.skip('Requires .NET SDK and Microsoft.NETCore.App runtime');

  const csc = join(sdk[2], sdk[1], 'Roslyn', 'bincore', 'csc.dll');
  const runtimeDir = join(runtime[2], runtime[1]);
  const refs = [
    'System.Private.CoreLib.dll', 'System.Runtime.dll', 'System.Console.dll', 'System.Linq.dll',
    'System.Collections.dll', 'System.IO.FileSystem.dll', 'System.Runtime.Extensions.dll',
    'System.Private.Uri.dll', 'netstandard.dll',
  ].map(name => join(runtimeDir, name)).filter(existsSync);

  const stage = mkdtempSync(join(tmpdir(), 'zee-win-cs5-gate-'));
  try {
    const stubs = join(stage, 'WinStubs.cs');
    writeFileSync(stubs, WIN_STUBS_SOURCE + WINFORMS_STUB_SOURCE, 'utf8');
    const outExe = join(stage, 'WorkerWinGate.dll');
    const workerPath = fileURLToPath(new URL('../tools/native-assembly/Worker.cs', import.meta.url));
    const result = spawnSync(dotnet, [
      csc, '-nologo', '-noconfig', '-nostdlib', '-langversion:5', '-define:WIN32',
      '-target:exe', ...refs.map(ref => `-r:${ref}`), `-out:${outExe}`, workerPath, stubs,
    ], { encoding: 'utf8' });
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);

    const shaperStubs = join(stage, 'ShaperStubs.cs');
    writeFileSync(shaperStubs, `
using System;
using System.Collections.Generic;
using System.Globalization;
namespace System.Web.Script.Serialization {
  public class JavaScriptSerializer {
    public T Deserialize<T>(string s) { return default(T); }
    public string Serialize(object o) { return "{}"; }
  }
}
namespace System.Windows {
  public enum FlowDirection { LeftToRight }
  public struct FontWeight { public static FontWeight FromOpenTypeWeight(int w) { return default(FontWeight); } }
  public struct FontStyle {}
  public static class FontStyles { public static FontStyle Normal { get { return default(FontStyle); } } public static FontStyle Italic { get { return default(FontStyle); } } }
  public struct FontStretch {}
  public static class FontStretches { public static FontStretch Normal { get { return default(FontStretch); } } }
  namespace Markup { public class XmlLanguage { public static XmlLanguage GetLanguage(string tag) { return new XmlLanguage(); } } }
  namespace Media {
    public static class Brushes { public static object Black { get { return null; } } }
    public enum TextFormattingMode { Ideal }
    public class FontFamily { public FontFamily(string s) {} public FontFamily(Uri u, string s) {} }
    public class GlyphTypeface {
      public GlyphTypeface(Uri u) {}
      public IDictionary<System.Windows.Markup.XmlLanguage, string> FamilyNames { get { return null; } }
      public double Baseline { get { return 0.8; } }
      public double Height { get { return 1.0; } }
    }
    public class Typeface {
      public Typeface(FontFamily f, System.Windows.FontStyle s, System.Windows.FontWeight w, System.Windows.FontStretch st) {}
      public bool TryGetGlyphTypeface(out GlyphTypeface gt) { gt = null; return false; }
    }
    public class FormattedText {
      public FormattedText(string t, CultureInfo c, System.Windows.FlowDirection f, Typeface tf, double em, object b, object ns, TextFormattingMode m) {}
      public double WidthIncludingTrailingWhitespace { get { return 0; } }
      public double Baseline { get { return 0; } }
      public double Height { get { return 0; } }
    }
  }
}
`, 'utf8');
    const shaperOut = join(stage, 'TextShaperGate.exe');
    const shaperPath = fileURLToPath(new URL('../studio/text-shaping.cs', import.meta.url));
    const shaperRes = spawnSync(dotnet, [
      csc, '-nologo', '-noconfig', '-nostdlib', '-langversion:5',
      '-target:exe', ...refs.map(ref => `-r:${ref}`), `-out:${shaperOut}`, shaperPath, shaperStubs,
    ], { encoding: 'utf8' });
    assert.equal(shaperRes.status, 0, `${shaperRes.stdout}\n${shaperRes.stderr}`);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
});

test('Worker.cs compiles with Windows .NET Framework csc.exe and runs probe/members/catalog/daemon', {
  skip: process.platform !== 'win32',
}, () => {
  const windowsDirectory = process.env.windir || process.env.SystemRoot || 'C:\\Windows';
  const csc = join(windowsDirectory, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe');
  assert.ok(existsSync(csc), `Missing .NET Framework x86 compiler: ${csc}`);

  const stage = mkdtempSync(join(tmpdir(), 'zee-win-csc-exec-'));
  try {
    const stubsPath = join(stage, 'WinStubs.cs');
    const clientDll = join(stage, 'Client.dll');
    const workerExe = join(stage, 'Worker.exe');
    const scratch = join(stage, 'scratch');
    writeFileSync(stubsPath, WIN_STUBS_SOURCE, 'utf8');

    const compileStubs = spawnSync(csc, [
      '/nologo', '/codepage:65001', '/target:library', '/platform:anycpu',
      `/out:${clientDll}`, '/r:System.dll', '/r:System.Core.dll', stubsPath,
    ], { encoding: 'utf8', windowsHide: true });
    assert.equal(compileStubs.status, 0, `${compileStubs.stdout}\n${compileStubs.stderr}`);

    const workerPath = fileURLToPath(new URL('../tools/native-assembly/Worker.cs', import.meta.url));
    const compileWorker = spawnSync(csc, [
      '/nologo', '/codepage:65001', '/define:WIN32', '/platform:x86',
      `/out:${workerExe}`, '/r:System.dll', '/r:System.Core.dll', '/r:System.Windows.Forms.dll',
      `/r:${clientDll}`, workerPath,
    ], { encoding: 'utf8', windowsHide: true });
    assert.equal(compileWorker.status, 0, `${compileWorker.stdout}\n${compileWorker.stderr}`);

    const mvidRes = spawnSync('powershell.exe', [
      '-NoProfile', '-Command',
      `[System.Reflection.Assembly]::ReflectionOnlyLoadFrom('${clientDll.replace(/'/g, "''")}').ManifestModule.ModuleVersionId.ToString()`,
    ], { encoding: 'utf8', windowsHide: true });
    assert.equal(mvidRes.status, 0, mvidRes.stderr);
    const mvid = mvidRes.stdout.trim();
    assert.match(mvid, /^[0-9a-f-]{36}$/i);

    const runWorker = (command, extraArgs = [], input = undefined) => {
      const res = spawnSync(workerExe, [clientDll, mvid, command, stage, scratch, ...extraArgs], {
        encoding: 'utf8', input, windowsHide: true,
      });
      assert.equal(res.status, 0, `${command} failed:\n${res.stdout}\n${res.stderr}`);
      return parseAssemblyRows(res.stdout);
    };

    const probeRows = runWorker('probe');
    assert.equal(probeRows[0]?.kind, 'identity');
    assert.equal(probeRows[0]?.values[2], 'X86');

    const memberRows = runWorker('members', ['Axure.DocumentAPI.RPDocument']);
    assert.ok(memberRows.some(r => r.kind === 'type' && r.values[0] === 'Axure.DocumentAPI.RPDocument'));
    assert.ok(memberRows.some(r => r.kind === 'member' && r.values[1] === 'Load'));

    const catalogRows = runWorker('catalog');
    assert.ok(catalogRows.some(r => r.kind === 'type' && r.values[0] === 'Axure.DocumentModel.Objects.DummyWidget'));
    assert.ok(catalogRows.some(r => r.kind === 'enum' && r.values[0] === 'OnClick'));

    const daemonRows = runWorker('daemon', [], 'quit\n');
    assert.equal(daemonRows[0]?.kind, 'identity');
    assert.ok(daemonRows.some(r => r.kind === 'ready'));
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
});

test('text-shaping.cs compiles with Windows csc.exe and shapes project TTF accurately', {
  skip: process.platform !== 'win32',
}, () => {
  const windowsDirectory = process.env.windir || process.env.SystemRoot || 'C:\\Windows';
  const fxDir = join(windowsDirectory, 'Microsoft.NET', 'Framework', 'v4.0.30319');
  const csc = join(fxDir, 'csc.exe');
  const wpfDir = join(fxDir, 'WPF');
  const shaperSource = fileURLToPath(new URL('../studio/text-shaping.cs', import.meta.url));
  const fontFile = fileURLToPath(new URL('./fixtures/fonts/studio-test-sans.ttf', import.meta.url));

  const stage = mkdtempSync(join(tmpdir(), 'zee-win-shaper-exec-'));
  try {
    const exe = join(stage, 'shaper.exe');
    const compile = spawnSync(csc, [
      '/nologo', '/codepage:65001', '/optimize+', `/out:${exe}`,
      '/r:System.dll', '/r:System.Core.dll', '/r:System.Web.Extensions.dll', '/r:System.Xaml.dll',
      `/r:${join(wpfDir, 'WindowsBase.dll')}`, `/r:${join(wpfDir, 'PresentationCore.dll')}`,
      shaperSource,
    ], { encoding: 'utf8', windowsHide: true });
    assert.equal(compile.status, 0, `${compile.stdout}\n${compile.stderr}`);

    const req = JSON.stringify({
      text: 'WWW iii MMMMM 0123',
      family: 'Zee Studio Test Sans',
      size: 20,
      weight: 400,
      italic: false,
      file: fontFile,
    });
    const run = spawnSync(exe, ['--stdin'], { input: req, encoding: 'utf8', windowsHide: true });
    assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
    const parsed = JSON.parse(run.stdout);
    assert.equal(parsed.fileValid, true);
    assert.equal(parsed.resolvedFamily, 'Zee Studio Test Sans');
    assert.ok(Math.abs(parsed.width - 198.8) < 0.2, JSON.stringify(parsed));
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
});

test('Shared appPathCandidates and locateInstallation preserve macOS and Windows contracts', () => {
  const winCandidates = appPathCandidates(9, 'win32');
  assert.ok(winCandidates.some(p => p.endsWith('AxureRP9.exe')));
  assert.ok(winCandidates.includes('C:\\AxureRP9.exe'));
  assert.ok(winCandidates.includes('E:\\AxureRP9.exe'));

  const macCandidates = appPathCandidates(9, 'darwin');
  assert.ok(macCandidates.includes('/Applications/Axure RP 9.app'));

  const winInstall = locateInstallation(9, 'C:\\Axure\\AxureRP9.exe', 'win32');
  assert.equal(winInstall.platform, 'win32');
  assert.equal(winInstall.managedEntry, join(winInstall.root, 'Client.dll'));
  assert.equal(winInstall.fonts, join(winInstall.root, 'Fonts'));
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
