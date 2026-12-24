import { runPrototypeJob } from './prototype-job.mjs';
import { PROTOTYPE_SUCCESS_STATUSES } from './prototype-status.mjs';

let input = '';
for await (const chunk of process.stdin) input += chunk;
try {
  const output = await runPrototypeJob(JSON.parse(input));
  process.stdout.write(JSON.stringify(output));
  process.exitCode = PROTOTYPE_SUCCESS_STATUSES.includes(output.result.status) ? 0 : 1;
} catch (error) {
  process.stdout.write(JSON.stringify({result:{status:'failed', diagnostics:[{
    code:error.code ?? 'E_GENERATION_WORKER', message:error.message,
    nextAction:'保留失败现场，检查源码与环境后重试。'
  }]}}));
  process.exitCode = 1;
}
