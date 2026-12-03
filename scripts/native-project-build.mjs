// Compile ordinary native pages as one document transaction. Complex package
// closures (states, repeaters, masters) still use the existing assembly path.
import { readFileSync } from 'node:fs';
import { guidKey } from './duplicate-page.mjs';
import { encodePayload, field, parsePayload } from './parse-payload.mjs';
import { encodeRecord, readRecords, writeRecordBatch } from './rp-records.mjs';
import { freshenFlatPage, registerPagePackage } from './merge-pages.mjs';
import { removeGlobalVariableFromGraph } from './create-global-variable.mjs';
import { writeNativeSceneGraph } from './native-scene.mjs';
import { materializeNativeControlGraph } from './native-forms.mjs';
import { readBlankTemplate } from './blank-template.mjs';
import { setWidgetNameInGraph } from './name-widget.mjs';
import { synthesizeNativeFormWidgetGraph } from './native-widget-synthesizer.mjs';
import { writeTextBlock } from './set-widget-text.mjs';

export function supportsFlatNativeProject(plan, pages) {
  return plan.language === 'rp/1' && !plan.masters?.length && (plan.adaptiveViews ?? []).every(v => v.activation === 'native')
    && !Object.keys(plan.variables ?? {}).length
    && pages.every(page => !page.dynamicPanels?.length && !page.repeaters?.length
      && !page.nativeStyles?.length && !page.masters?.length);
}

export function openFlatNativeProject() {
  const template = readBlankTemplate(9).buffer;
  const records = readRecords(template);
  const document = records.find(record => record.className === 'Axure:DesignDocument');
  const sourcePages = records.filter(record => record.className === 'Axure:Page');
  if (!document || sourcePages.length !== 1 || records.some(record => ['Axure:PanelState', 'Axure:Master'].includes(record.className))) {
    throw new Error('Resolved Axure template is no longer a one-page blank project');
  }
  const sourcePage = { ...sourcePages[0], strings: [...sourcePages[0].strings] };
  const doc = parsePayload(document);
  const graphs = new Map([[document.index, doc]]);
  const baseInfo = [...doc.objects.values()].find(o => o.className === 'Axure:PackageInfo'
    && document.strings[field(o.body, 'package-id')?.values?.[0] - 1] === 'Axure:Page');
  if (!baseInfo) throw new Error('Template is missing its page PackageInfo');
  removeGlobalVariableFromGraph(doc, 'OnLoadVariable');
  const pages = [], seen = new Set();
  const raw = record => encodeRecord(record, record.strings, encodePayload(graphs.get(record.index).roots));
  return {
    template, records, graphs,
    addPage(stage, name, prefix) {
      if (seen.has(name)) throw new Error(`[ERR_DUPLICATE_PAGE_NAME] Target .rp already has page named "${name}"`);
      seen.add(name);
      const first = pages.length === 0;
      const record = first ? sourcePages[0] : { ...sourcePage, index: records.length, strings: [...sourcePage.strings] };
      const graph = parsePayload(sourcePage);
      if ([...graph.objects.values()].some(o => o.className.startsWith('Axure:DiagramObject:'))) {
        throw new Error('Resolved Axure template is no longer a blank project');
      }
      const guid = first ? null : freshenFlatPage(graph);
      if (first) {
        let index = document.strings.indexOf(name) + 1;
        if (!index) index = document.strings.push(name);
        Object.assign(field(baseInfo.body, 'package-name'), { tag: 8, text: name, value: index });
      } else {
        registerPagePackage(doc, document.strings, baseInfo, name, guid);
        records.push(record);
      }
      graphs.set(record.index, graph);
      let widgets;
      const start = Date.now();
      writeNativeSceneGraph(graph, record.strings, JSON.parse(readFileSync(stage.mainAxvgPath ?? stage.axvgPath, 'utf8')), doc, {
        stagePrefix: prefix, onSceneWritten: count => { widgets = count.widgets; },
      });
      const elapsedMs = Date.now() - start;
      const inputs = (stage.nativeInputs ?? []).map(inp => {
        const args = { ...inp, width: inp.w, height: inp.h };
        if (inp.kind) {
          const report = materializeNativeControlGraph(graph, record.strings, args, template);
          return { page: name, name: inp.name, kind: inp.kind, id: report.id, geometry: report.geometry };
        }
        // The RP/1 input lowering still uses the original transparent native
        // TextBox over its drawn field chrome. Keep that same encoding.
        const report = synthesizeNativeFormWidgetGraph(graph, record.strings, { ...args, kind: 'input', inputStyle: inp.style });
        writeTextBlock(record, graph, graph.objects.get(report.id), inp.name, inp.value ?? '');
        return { page: name, name: inp.name, id: report.id, geometry: report.geometry };
      });
      pages.push({ record, guid });
      return { stage: { page: name, role: 'scene', backend: 'native', cached: false, widgets, elapsedMs }, inputs };
    },
    widgets() {
      return pages.flatMap(({ record }) => [...graphs.get(record.index).objects.values()]
        .filter(object => object.className.startsWith('Axure:DiagramObject:'))
        .map(object => ({ record: record.index, id: object.id,
          type: object.className.slice('Axure:DiagramObject:'.length),
          name: field(field(object.body, 'name-block') ?? {}, 'text')?.text })));
    },
    applyNames(edits) {
      for (const { record, id, name } of edits) setWidgetNameInGraph(records[record], graphs.get(record), id, name);
    },
    finish() {
      if (!pages.length) throw new Error('Cannot write a document without pages');
      return writeRecordBatch(template,
        [document, pages[0].record].map(record => ({ record, raw: raw(record) })),
        pages.slice(1).map(({ record, guid }) => ({ key: guidKey(guid), raw: raw(record) })));
    },
  };
}
