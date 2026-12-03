// Check that the same official native input keeps its text and feedback when the window widens.
import assert from 'node:assert/strict';
import { join, dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { exportPrototype } from '../../../scripts/authoring-workflow.mjs';
import { launchChrome } from '../../../studio/cdp.mjs';

const [rp,out] = process.argv.slice(2).map(file => resolve(file));
const exported = await exportPrototype({ rp, output:out, cwd:dirname(rp), noCache:true });
assert.equal(exported.status,'completed',JSON.stringify(exported));
const browser=await launchChrome({width:390,height:840,dpr:1});
try {
  const page=await browser.openPage(pathToFileURL(join(out,'报修登记.html')).href);
  const str=x=>JSON.stringify(x);
  const element=name=>`document.querySelector('[data-label='+CSS.escape(${str(name)})+']')`;
  const item=element('取件号');
  await page.waitForFunction(`Math.abs(${item}.getBoundingClientRect().left-44)<3`);
  await page.evaluate(`${item}.querySelector('input').focus()`);
  await page.send('Input.insertText',{text:'fix72'});
  await page.evaluate(`${element('核对并登记')}.click()`);
  const error=element('登记错误说明');
  await page.waitForFunction(`${error}.innerText.includes('取件号不符')`);
  await page.evaluate(`window.__intakeInputForResizeProbe=${item}.querySelector('input')`);
  await page.send('Emulation.setDeviceMetricsOverride',{width:880,height:840,deviceScaleFactor:1,mobile:false});
  await page.waitForFunction(`Math.abs(${item}.getBoundingClientRect().left-470)<3`);
  const state=await page.evaluate(`({value:${item}.querySelector('input').value,same:window.__intakeInputForResizeProbe===${item}.querySelector('input'),error:${error}.innerText})`);
  assert.deepEqual(state,{value:'fix72',same:true,error:'取件号不符，请核对纸质单'});
  console.log(JSON.stringify({officialResize:'passed', ...state}));
} finally { await browser.close(); }
