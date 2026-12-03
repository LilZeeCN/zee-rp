import { strict as assert } from 'node:assert';
import test from 'node:test';
import { planNativeBenchmark } from '../scripts/native-edit-benchmark.mjs';

const spec={widget:'消息入口',pages:['主页','分类','消息'],oldText:'聊天',newText:'消息',destination:'会话列表'};
const guid=i=>String(i).padStart(32,'0');
const page=(name,record,g,text='聊天')=>({name,record,widgets:g===undefined?[]:[{name:spec.widget,guid:guid(g),text}]});
const doc=()=>({pages:[page('主页',4,1),page('分类',5,2),page('消息',6,3),page('发现',7,4),page('会话列表',8),page('我的',9,5)]});

test('selected pages and same-name controls remain separate',()=>{
  const p=planNativeBenchmark(doc(),spec);
  assert.deepEqual(p.selected.map(x=>x.guid),[guid(1),guid(2),guid(3)]);
  assert.deepEqual(p.controls.map(x=>x.guid),[guid(4),guid(5)]);
});
test('ambiguous page, stale value and duplicate native ID fail closed',()=>{
  const a=doc();a.pages.push(page('主页',11,9));assert.throws(()=>planNativeBenchmark(a,spec),/目标页不唯一/);
  const b=doc();b.pages[0].widgets[0].text='不同';assert.throws(()=>planNativeBenchmark(b,spec),/现有文字/);
  const c=doc();c.pages[3].widgets[0].guid=guid(1);assert.throws(()=>planNativeBenchmark(c,spec),/GUID 不唯一/);
});
