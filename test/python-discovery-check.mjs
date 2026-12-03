import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
const url=new URL('../scripts/python.mjs',import.meta.url).href;
test('consistent virtualenv metadata avoids probing, while stale metadata uses the ordinary check',
  {skip:process.platform==='win32'},()=>{
    const root=mkdtempSync(join(tmpdir(),'zee-venv-discovery-'));
    try {
      const bin=join(root,'bin');mkdirSync(bin);
      const launcher=join(bin,'python'), executable=join(bin,'python3.13'), log=join(root,'probe');
      writeFileSync(executable,'#!/bin/sh\nprintf "%s\\n" "$1" > "$ZEE_TEST_PROBE_FILE"\nprintf "%s\\n" "Python 3.13.4"\n',{mode:0o700});
      symlinkSync(executable,launcher);
      const check=(version,declared)=>{
        writeFileSync(join(root,'pyvenv.cfg'),`version = ${version}\nexecutable = ${declared}\n`);
        const out=execFileSync(process.execPath,['--input-type=module','-e',
          `import {pythonCommand} from ${JSON.stringify(url)}; console.log(JSON.stringify(pythonCommand()))`],{
          encoding:'utf8',env:{...process.env,ZEE_PYTHON:launcher,ZEE_TEST_PROBE_FILE:log},
        });
        assert.deepEqual(JSON.parse(out),{command:launcher,prefix:[]});
      };
      check('3.13.4',executable);
      assert.equal(existsSync(log),false);
      check('3.14.0',executable);
      assert.equal(readFileSync(log,'utf8'),'--version\n');
      rmSync(log);
      check('3.13.4',join(bin,'some-other-executable'));
      assert.equal(readFileSync(log,'utf8'),'--version\n');
    } finally {rmSync(root,{recursive:true,force:true})}
  });
