import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {generatePrototype} from './mcp-tools.mjs';
import {catalogIntentToSpec} from './catalog-intent.mjs';

const [path, out]=process.argv.slice(2);
if(!path || !out) {
  console.error('Usage: node scripts/compile-catalog-intent.mjs plan.json result.rp');
  process.exit(2);
}
const output=resolve(out);
try {
  const spec=catalogIntentToSpec(JSON.parse(readFileSync(path,'utf8')));
  const result=generatePrototype({spec,output,cwd:dirname(output),noCache:true,verifyMode:process.env.ZEE_INTENT_SHEETS==="1"?"full":"fast",nativeHandoff:'strict'});
  console.log(JSON.stringify(result));
  process.exitCode=result.status==='completed'?0:1;
} catch(error) {
  console.error(JSON.stringify({status:'failed',code:error.code,message:error.message}));
  process.exitCode=1;
}
