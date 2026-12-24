import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { assertNotProtected } from './engine.mjs';

// Both automatic Tasks and explicit jobs execute the synchronous tool contract.
export async function runPrototypeJob({type, arguments:args, inputHashes}, compiler, cancelled) {
  const {callCommandTool} = await import('./mcp-tools.mjs');
  const unchanged = () => {
    if (cancelled?.()) throw Object.assign(new Error('已取消生成'),{code:'E_JOB_CANCELLED'});
    for (const [path, hash] of Object.entries(inputHashes)) {
      assertNotProtected(path);
      if (createHash('sha256').update(readFileSync(path)).digest('hex') !== hash)
        throw Object.assign(new Error('排队或生成期间输入已变化：' + path), { code: 'E_STALE_JOB_INPUT',
          diagnostics: [{ code: 'E_STALE_JOB_INPUT', pointer: '/source', message: '排队或生成期间输入已变化，请以最新内容重新提交。' }] });
    }
  };
  unchanged();
  const name = type==='revise-prototype' ? 'revise_prototype' : 'generate_prototype';
  const response = await callCommandTool(name,args,{compiler,beforePublish:unchanged});
  return {result:response.structuredContent, images:response.content.filter(c=>c.type==='image')};
}
