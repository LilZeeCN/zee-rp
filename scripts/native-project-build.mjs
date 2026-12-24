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

// An imported native diagram already owns its actual layers and backgrounds.
// Studio adds a canvas for layout. Do not materialize it as another two groups.
export function readNativeStage(path, canvasRoot) {
  const scene = JSON.parse(readFileSync(path,'utf8'));
  if (scene.nativePageCanvas) {
    const {rootName,rootPaint,color,width,height}=scene.nativePageCanvas;
    const [frame]=scene.scene.items;
    const [root]=frame.scene.items;
    const full=item=>item?.rect?.location?.x===0&&item.rect.location.y===0&&item.rect.size.width===width&&item.rect.size.height===height;
    const matching=item=>item?.itemType===1&&full(item)&&JSON.stringify(item.backgroundFills?.[0]?.color)===JSON.stringify(color);
    const bad=()=>{throw Object.assign(new Error('无法将页面布局根安全降为原生页面背景'),{code:'E_NATIVE_PAGE_CANVAS'});};
    if(scene.scene.items.length!==1||!frame.nativeCanvasWrapper||!matching(frame.backgroundShape)||frame.scene.items.length>1)bad();
    if(!root){if(rootPaint)bad();scene.scene.items=[];}
    else {
      if(root.name!==rootName||!full(root))bad();
      if(root.itemType===1){if(!rootPaint||!matching(root))bad();scene.scene.items=[];}
      else {
        if(root.itemType!==0)bad();
        const [background,...children]=root.scene.items;
        if(rootPaint&&(!matching(background)||background.name!=='bg-'+rootName))bad();
        scene.scene.items=rootPaint?children:root.scene.items;
      }
    }
    scene.pageBackground={color,width,height};
    return scene;
  }
  if (!canvasRoot) {
    // A generated page/stage canvas has no semantic identity or behavior. Emit
    // its real backing paint and owned contents in the same order, rather than
    // creating another full-page Axure group. Never unwrap an imported group.
    const items=scene.scene.items;
    if(items.length===1 && items[0].nativeCanvasWrapper && items[0].itemType===2 && !items[0].rotation && items[0].visible!==false &&
       items[0].rect?.location?.x===0 && items[0].rect?.location?.y===0){
      const frame=items[0];scene.scene.items=[...(frame.backgroundShape?[frame.backgroundShape]:[]),...frame.scene.items];
    }
    return scene;
  }
  const [frame] = scene.scene.items;
  const [root] = frame.scene.items;
  if (scene.scene.items.length!==1 || frame.itemType!==2 || frame.scene.items.length!==1 ||
      root?.itemType!==0 || root.name!==canvasRoot || root.tableColumns!==undefined)
    throw Object.assign(new Error('无法识别导入画布的原生层级'),{code:'E_IMPORT_CANVAS'});
  // The compiler emits the unedited white background first, followed by
  // all original objects. No name heuristic is applied to original layers.
  const [background,...items] = root.scene.items;
  if (background?.name!=='bg-'+canvasRoot || background.itemType!==1)
    throw Object.assign(new Error('无法识别导入画布底色'),{code:'E_IMPORT_CANVAS'});
  scene.scene.items = items;
  return scene;
}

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
      writeNativeSceneGraph(graph, record.strings, readNativeStage(stage.mainAxvgPath ?? stage.axvgPath,stage.canvasRoot), doc, {
        stagePrefix: prefix, onSceneWritten: count => { widgets = count.widgets; },
      });
      const elapsedMs = Date.now() - start;
      const inputs = (stage.nativeInputs ?? []).map(inp => {
        const args = { ...inp, width: inp.w, height: inp.h };
        if (inp.kind || inp.slotName) {
          const config=inp.kind?args:{...args,kind:'input',style:{fontFamily:'Inter',...inp.style,...inp.chrome},rotation:inp.style.rotation};
          if(!inp.kind)delete config.style.rotation;
          const report = materializeNativeControlGraph(graph, record.strings, config, template);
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
