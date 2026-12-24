import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { findChromeExecutable } from '../studio/cdp.mjs';
import { readRp } from '../scripts/rp-read.mjs';
import { readRecords } from '../scripts/rp-records.mjs';
import { field, parsePayload } from '../scripts/parse-payload.mjs';
import { spawnPythonSync } from '../scripts/python.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const digestFile = path => hash(readFileSync(path));
const unwrap = raw => raw.structuredContent ?? JSON.parse(raw.content[0].text);
const device = {width: 500, height: 430, dpr: 1};
async function fixture(run) {
  const dir = mkdtempSync(join(tmpdir(), 'zee-delivery-integrity-'));
  const client = new Client({ name: 'delivery-integrity-check', version: '1.0.0' });
  try {
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: [join(root,'bin/mcp.mjs')], cwd: dir, stderr: 'pipe',
      env: { ...process.env, AXURE_WRITE_ROOT: dir, ZEE_DISABLE_RESIDENT_COMPILER: '0' },
    }));
    const raw = (name, arguments_) => client.callTool({ name, arguments: arguments_ }, { timeout: 90000 });
    const call = async (name, arguments_) => {
      const reply = await raw(name, arguments_);
      const value = unwrap(reply);
      assert.equal(Boolean(reply.isError),false,JSON.stringify(value).slice(0,1000));
      return value;
    };
    return await run({ dir, raw, call });
  } finally { await client.close(); rmSync(dir,{recursive:true,force:true}); }
}
// Intended same-length PNG rewrites let the test replace the bytes without a
// size or mtime change. The PNG itself is generated, not a repo fixture image.
function png(color) {
  const uint = n => { const b=Buffer.alloc(4);b.writeUInt32BE(n);return b; };
  const checksum = b => {
    let c=0xffffffff;
    for (const i of b) {c^=i;for(let j=0;j<8;j++) c=(c>>>1)^((c&1)?0xedb88320:0);}
    return (c^0xffffffff)>>>0;
  };
  const chunk=(type,data)=>{const part=Buffer.concat([Buffer.from(type),data]);return Buffer.concat([uint(data.length),part,uint(checksum(part))]);};
  const w=32,h=20, ihdr=Buffer.concat([uint(w),uint(h),Buffer.from([8,2,0,0,0])]);
  const rows=Buffer.alloc((1+w*3)*h);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++)rows.set(color,y*(1+w*3)+1+x*3);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',ihdr),
    chunk('IDAT',deflateSync(rows,{level:0})),chunk('IEND',Buffer.alloc(0))]);
}
function page(id, title, src) {
  return {id,name:title,root:{type:'box',id:id+'_root',layout:'stack',w:500,h:430,fill:'#f2efe8',children:[
    ...(src ? [{type:'image',id:id+'_image',src,x:30,y:32,w:220,h:132,radius:12,opacity:.8}] : []),
    {type:'label',id:id+'_title',text:title,x:30,y:197,w:400,h:56,fontSize:31},
    ...(id==='entry'?[{type:'button',id:'go',text:'Open details',x:30,y:290,w:180,h:54,on:{click:[{type:'link',page:'detail'}]}}]:[]),
  ]}};
}
function namedNativeText(path,title) {
  return readRp(readFileSync(path)).pages[0].widgets.find(w=>w.text===title);
}
function nativeImageFingerprints(path, name) {
  const records=readRecords(readFileSync(path));
  const rp=readRp(readFileSync(path));
  const pg=rp.pages.find(p=>p.name===name);
  const graph=parsePayload(records.find(r=>r.index===pg.record));
  return [...graph.objects.values()].flatMap(w=>{
    if(!w.className?.endsWith(':ImageBox'))return [];
    const style=graph.objects.get(field(w.body,'MyStyle')?.value);
    const prop=(field(style?.body??{},'PropList')?.items??[]).find(p=>(field(p,'DOAName')?.value & 0x0fffffff)===27);
    const bytes=field(field(prop??{},'Value')??{},'Stream')?.value;
    return typeof bytes==='string'?[hash(Buffer.from(bytes,'base64'))]:[];
  }).sort();
}

test('page cache rebases both Windows path separators and preserves the path boundary', ()=>{
  const result=spawnPythonSync(['-B','-c',`
import sys
from types import SimpleNamespace
from unittest.mock import patch
sys.path.insert(0, 'scripts')
from proto_engine import page_cache
backslash = chr(92)
for native, alt, before, after in [
    (backslash, '/', backslash.join(['C:', 'Temp', '.zee-build-prev']), backslash.join(['C:', 'Temp', '.zee-build-next'])),
    ('/', None, '/tmp/.zee-build-prev', '/tmp/.zee-build-next'),
]:
    with patch.object(page_cache, 'os', SimpleNamespace(sep=native, altsep=alt)):
        for sep in filter(None, (native, alt)):
            tail = sep + 'page_1@2x.png'
            nearby = before + '-sibling' + tail
            stored = page_cache.rebase({'previews':[before + tail], 'nearby':nearby}, before, '@output')
            assert stored['previews'] == ['@output' + tail], 'cache did not remove the previous stage prefix'
            assert page_cache.rebase(stored, '@output', after) == {'previews':[after + tail], 'nearby':nearby}
`],{cwd:root,encoding:'utf8'});
  assert.equal(result.status,0,String(result.error??result.stderr));
});

test('the default MCP generation cache keeps real photos, but invalidates only the dependent page on byte changes', {timeout:120000}, async()=>{
  await fixture(async ({dir,call,raw})=>{
    mkdirSync(join(dir,'assets'));
    const a=join(dir,'assets/front.png'), b=join(dir,'assets/back.png');
    const stamp=1700000001;
    const replace=(path, color)=>{writeFileSync(path,png(color));utimesSync(path,stamp,stamp);};
    replace(a,[226,110,63]);replace(b,[41,151,173]);
    const originalStat=statSync(a);
    const spec={language:'rp/1',target:9,domain:'web',theme:'enterprise-light',
      pages:[page('entry','Entry photo','assets/front.png'),page('detail','Detail photo','assets/back.png')]};
    const source=join(dir,'source.json');
    writeFileSync(source, JSON.stringify(spec));
    const build=async (output)=>call('generate_prototype',{source,output});
    const first=await build('one.rp');
    assert.equal(first.status,'completed');
    assert.equal(first.pages.length, 2);
    assert.deepEqual(first.cacheStats.reusedPages,[]);
    assert.equal(nativeImageFingerprints(first.output,'Entry photo').length,1);
    const second=await build('two.rp');
    assert.deepEqual(second.cacheStats.reusedPages,['entry','detail']);
    assert.deepEqual(second.cacheStats.reusedNativePages,['entry','detail']);
    for(const p of ['entry','detail'])assert.equal(digestFile(second.previews[p]),digestFile(first.previews[p]));
    assert.equal(digestFile(second.contactSheet),digestFile(first.contactSheet));
    assert.deepEqual(nativeImageFingerprints(second.output,'Entry photo'),nativeImageFingerprints(first.output,'Entry photo'));
    const outputBefore=digestFile(first.output);

    replace(a,[33,134,79]);
    const replacedStat=statSync(a);
    assert.equal(replacedStat.size,originalStat.size);
    assert.equal(replacedStat.mtimeMs,originalStat.mtimeMs);
    const third=await build('three.rp');
    assert.deepEqual(third.cacheStats.compiledPages,['entry']);
    assert.deepEqual(third.cacheStats.reusedPages,['detail']);
    assert.notEqual(digestFile(first.previews.entry),digestFile(third.previews.entry));
    assert.equal(digestFile(first.previews.detail),digestFile(third.previews.detail));
    assert.notDeepEqual(nativeImageFingerprints(first.output,'Entry photo'),nativeImageFingerprints(third.output,'Entry photo'));
    assert.deepEqual(nativeImageFingerprints(first.output,'Detail photo'),nativeImageFingerprints(third.output,'Detail photo'));
    assert.equal(digestFile(first.output),outputBefore);

    // The resident fast path must also refresh the snapshot when explicitly
    // asked not to use page caching. Asset identity is not process identity.
    const inline={...spec,pages:[page('detail','Resident photo',a)]};
    const resident1=await call('generate_prototype',{spec:inline,output:'resident-one.rp',verifyMode:'fast',noCache:true});
    replace(a,[138,50,211]);
    const resident2=await call('generate_prototype',{spec:inline,output:'resident-two.rp',verifyMode:'fast',noCache:true});
    assert.notDeepEqual(nativeImageFingerprints(resident1.output,'Resident photo'),nativeImageFingerprints(resident2.output,'Resident photo'));
    rmSync(a);
    const failed=await raw('generate_prototype',{source,output:'missing.rp'});
    assert.equal(failed.isError,true);
    assert.equal(existsSync(join(dir,'missing.rp')),false);
    assert.equal(digestFile(first.output),outputBefore);
  });
});

let browserReady=false;
try {browserReady=Boolean(findChromeExecutable());} catch {}
test('portable MCP preview chooses current binary over stale companion, but retains a matching source and an explicit source-only route', {
  timeout:120000, skip:!browserReady && 'Configure CHROME_BIN to exercise real browser preview.',
}, async()=>{
  await fixture(async ({dir,call,raw})=>{
    const orig='Original delivery', revised='Native edit survived';
    const spec={language:'rp/1',target:9,domain:'web',theme:'enterprise-light',
      pages:[page('entry',orig),page('detail','Detail page')]};
    const source=join(dir,'source.json');writeFileSync(source,JSON.stringify(spec));
    const build=await call('generate_prototype',{source,output:'before.rp'});
    const args=(text)=>({engine:'studio-html',viewport:device,stepDetail:'full',
      steps:[{action:'expect',target:'entry_title',expect:{text}}]});
    const origCheck=await call('verify_prototype',{rp:build.output,...args(orig)});
    assert.equal(origCheck.previewInput,'matching-companion');
    assert.equal(origCheck.verification.behaviorVerified,true);
    const patch=await call('rp_patch',{rp:build.output,output:'edited.rp',op:'text',target:{name:namedNativeText(build.output,orig).name},text:revised});
    assert(namedNativeText(patch.output,revised),'native binary independently contains the edited title');
    for(const sourceOverride of [undefined,source]) {
      const wrong=await raw('verify_prototype',{rp:patch.output,...(sourceOverride?{source}:{}),...args(orig)});
      const result=unwrap(wrong);
      assert.equal(wrong.isError,true);
      assert.equal(result.previewInput,'current-rp-import');
      assert.equal(result.verification.behaviorVerified,false);
      assert.equal(result.failedSteps[0].failures[0].actual,revised);
      assert(result.previewLimitations.length>0);
    }
    const correct=await call('verify_prototype',{rp:patch.output,...args(revised)});
    assert.equal(correct.verification.behaviorVerified,true);
    assert.equal(correct.verification.officialHtmlExported,false);
    assert.equal(correct.previewInput,'current-rp-import');
    assert.equal(correct.steps[0].observedWidget.text,revised);
    assert.equal((await call('verify_prototype',{source,...args(orig)})).previewInput,'explicit-source');
    assert.equal(namedNativeText(build.output,orig).text,orig,'patch did not write the previous file');
  });
});

test('Studio import and native export preserve distinct same-basename assets', {timeout:60000}, async()=>{
  await fixture(async ({dir,call})=>{
    const code=['a','b'].map((section,i)=>{
      mkdirSync(join(dir,section));
      const asset=join(dir,section,'plate.png');
      writeFileSync(asset,png(i ? [158,39,112] : [31,142,185]));
      return digestFile(asset);
    });
    const source=join(dir,'source.json'), studioDir=join(dir,'studio');
    const first=page('entry','Material board','a/plate.png');
    first.root.children[0].radius=0; first.root.children[0].opacity=1;
    first.root.children.push({type:'image',id:'detail_art',src:'b/plate.png',x:260,y:32,w:204,h:132});
    writeFileSync(source,JSON.stringify({language:'rp/1',target:9,domain:'web',theme:'enterprise-light',pages:[first,page('detail','Detail page')]}));
    assert.equal((await call('studio_open_project',{projectDir:studioDir,sourcePath:source,port:0})).appliedRevision,1);
    try {
      const saved=JSON.parse(readFileSync(join(studioDir,'document.json'),'utf8'));
      const media=saved.pages[0].root.children.filter(n=>n.type==='image');
      assert.equal(media.length,2);
      assert.notEqual(media[0].src,media[1].src);
      assert.deepEqual(media.map(n=>digestFile(join(studioDir,n.src))),code);
      assert.deepEqual(media.map(n=>saved.assetsManifest[n.src].sha256),code);
      const exported=await call('studio_export',{projectDir:studioDir,format:'rp',outRpPath:join(dir,'studio-result.rp')});
      assert.equal(exported.threeZerosPassed,true);
      assert.equal(exported.report.wholePageRasterized,false);
      assert.deepEqual(nativeImageFingerprints(exported.outRpPath,'Material board'),[...code].sort());
    } finally {
      await call('studio_open_project',{projectDir:studioDir,action:'close'});
    }
  });
});
