// Build each output beside its destination. Keep the previous generation
// until every rename succeeds, including reports on another volume.
import { lstatSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { acquireOutputLock } from '../scripts/file-lock.mjs';
import { assertWritable, physResolve } from '../scripts/engine.mjs';

export const conflict = (path, reason = '输出已存在') =>
  Object.assign(new Error(reason + '：' + path), {code:'EEXIST', path});

const physical = path => {
  const name = physResolve(path);
  return process.platform === 'linux' ? name : name.toLowerCase();
};
export function overlappingOutputs(a,b) {
  const left = physical(a), right = physical(b);
  return left === right || left.startsWith(right+sep) || right.startsWith(left+sep);
}

export function withPublication(paths, build, check = () => {}, { optional = [] } = {}) {
  const roots = new Map(), releases = [], targets = [], moved = [], published = [];
  let preserve = false;
  function cleanup() {
    try {
      if (!preserve) for (const path of roots.values()) rmSync(path, {recursive:true, force:true});
    } finally {
      for (const release of releases.reverse()) release();
    }
  }
  function commit(value) {
    check();
    try {
      for (const {key, dest, staged, backup} of targets) {
        const old = lstatSync(dest, {throwIfNoEntry:false});
        const next = lstatSync(staged, {throwIfNoEntry:false});
        if (!next) {
          if (optional.includes(key)) continue;
          throw Object.assign(new Error('缺少待发布文件 '+dest),{code:'E_OUTPUT_INCOMPLETE'});
        }
        if (old) {
          if (old.isSymbolicLink() || old.isDirectory() !== next.isDirectory())
            throw conflict(dest, '输出类型冲突');
          renameSync(dest, backup);
          moved.push({dest,backup});
        }
        renameSync(staged, dest);
        published.push({dest,staged});
      }
      return value;
    } catch (cause) {
      const errors = [];
      for (const {dest,staged} of published.reverse()) {
        try { renameSync(dest, staged); } catch (e) { errors.push(e); }
      }
      for (const {dest,backup} of moved.reverse()) {
        try { renameSync(backup, dest); } catch (e) { errors.push(e); }
      }
      if (errors.length) {
        preserve = true;
        throw Object.assign(new AggregateError([cause,...errors], '回滚未完成，备份保留在 ' + [...roots.values()].join(', ')),
          {code:'E_OUTPUT_RECOVERY'});
      }
      throw cause;
    }
  }
  const staged = {};
  let pending;
  try {
    for (const [key, path] of Object.entries(paths)) {
      const dest = resolve(path);
      assertWritable(dest);
      if (lstatSync(dest,{throwIfNoEntry:false})?.isSymbolicLink() ||
          targets.some(t => overlappingOutputs(dest,t.dest) || overlappingOutputs(dest,t.dest+'.lock') || overlappingOutputs(dest+'.lock',t.dest)))
        throw conflict(dest, '符号链接或输出路径重叠');
      targets.push({key,dest});
    }
    for (const target of targets) {
      const {key,dest} = target;
      releases.push(acquireOutputLock(dest));
      const parent = realpathSync(dirname(dest));
      if (!roots.has(parent)) roots.set(parent, mkdtempSync(join(parent,'.zee-publish-')));
      const root = roots.get(parent);
      mkdirSync(join(root,'next'),{recursive:true});
      staged[key] = target.staged = join(root,'next',basename(dest));
      target.backup = join(root,'previous-'+key);
    }
    check();
    const result = build(staged);
    if (result?.then) {
      pending = Promise.resolve(result).then(commit).finally(cleanup);
      return pending;
    }
    return commit(result);
  } finally {
    if (!pending) cleanup();
  }
}
