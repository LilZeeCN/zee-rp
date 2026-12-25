// RP/1's rectangular scene -> editable RP 9 objects. No clipboard, GUI or cache.
import { randomBytes, createHash } from 'node:crypto';
import { readRecords, encodeRecord, replaceRecord } from './rp-records.mjs';
import { parsePayload, encodePayload, field, walkNodes, clonePayloadNode } from './parse-payload.mjs';
import { nativePathControls } from '../studio/vector-paths.mjs';
import { detectFileVersion } from './version.mjs';

// Measured DOM edges are rounded independently. Snap shared edges once,
// without distributing a one-pixel rounding error over every column.
export function nativeTableGrid(cells, columns, width, height, tolerance = 1) {
  if (!Number.isInteger(columns) || columns < 1 || !cells.length || cells.length % columns) return null;
  const rows = cells.length / columns;
  const xs = Array.from({length: columns}, (_, i) => i ? cells[i].x : 0);
  const ys = Array.from({length: rows}, (_, i) => i ? cells[i * columns].y : 0);
  const widths = xs.map((x, i) => (xs[i + 1] ?? width) - x);
  const heights = ys.map((y, i) => (ys[i + 1] ?? height) - y);
  if (![...widths, ...heights].every(v => Number.isFinite(v) && v > 0)) return null;
  for (const [i, {x, y, w, h}] of cells.entries()) {
    const r = Math.floor(i / columns), c = i % columns;
    if (![x - xs[c], y - ys[r], x + w - xs[c] - widths[c], y + h - ys[r] - heights[r]]
      .every(delta => Math.abs(delta) <= tolerance)) return null;
  }
  return { xs, ys, widths, heights };
}

function pageStyleString(strings,text) {
  let i=strings.indexOf(text);
  if(i<0)i=strings.push(text)-1;
  return {tag:8,value:i+1,text};
}
function setPageStyleProperty(style,str,id,value) {
  const entries=field(style.body,'PropList').items;
  const found=entries.findIndex(p=>(field(p,'DOAName').value&0x3fffffff)===id);
  const entry={tag:1,entries:[[str('DOAName'),{tag:5,value:0xc0000000+id}],[str('Value'),value]]};
  if(found<0)entries.push(entry);else entries[found]=entry;
}
function setPageAlignment(style,str,alignment) {
  if(alignment===undefined)return; // Inherit the document style for legacy scenes.
  if(alignment!=='left'&&alignment!=='center')throw new Error('Invalid native page alignment');
  setPageStyleProperty(style,str,26,{tag:5,value:alignment==='center'?1:0});
}
function setPageViewerDimensions(style,str,{w,h}) {
  if(![w,h].every(v=>Number.isFinite(v)&&v>=0))throw new Error('Native player dimensions must be finite nonnegative numbers');
  setPageStyleProperty(style,str,105,{tag:1,entries:[[str('Width'),{tag:6,value:w}],[str('Height'),{tag:6,value:h}]]});
}
// The GUI paste assembler also produces a genuine RP9 page. Apply only the
// shared page-style fields, without re-emitting or flattening any widgets.
export function writeNativeViewerDimensions(file,dimensions,{pageRecord,alignment}={}) {
  if(detectFileVersion(file)!==9)throw new Error('Native player dimension writer requires RP 9');
  const record=readRecords(file).find(r=>r.className==='Axure:Page'&&(pageRecord===undefined||pageRecord===r.index));
  if(!record)throw new Error('Native player page record not found');
  const graph=parsePayload(record),strings=[...record.strings];
  const page=[...graph.objects.values()].find(o=>o.className==='Axure:Page');
  const style=graph.objects.get(field(page.body,'page-style').value);
  const str=text=>pageStyleString(strings,text);
  setPageViewerDimensions(style,str,dimensions);
  setPageAlignment(style,str,alignment);
  return replaceRecord(file,record,encodeRecord(record,strings,encodePayload(graph.roots)));
}

export function writeNativeScene(file, scene, { pageRecord, append = false, stagePrefix, onSceneWritten, onWidget } = {}) {
  if (detectFileVersion(file) !== 9) throw new Error('Native scene backend requires RP 9');
  const records = readRecords(file);
  const record = records.find(r => r.className === 'Axure:Page' && (pageRecord === undefined || pageRecord === r.index));
  if (!record) throw new Error('Native scene page record not found');
  const graph = parsePayload(record), strings = [...record.strings];
  const document = parsePayload(records.find(r => r.className === 'Axure:DesignDocument'));
  writeNativeSceneGraph(graph, strings, scene, document, { append, stagePrefix, onSceneWritten, onWidget });
  return replaceRecord(file, record, encodeRecord(record, strings, encodePayload(graph.roots)));
}

export function writeNativeSceneGraph(graph, strings, scene, docGraph, { append = false, stagePrefix, onSceneWritten, onWidget } = {}) {
  const page = [...graph.objects.values()].find(o => o.className === 'Axure:Page');
  const diagram = graph.objects.get(field(page.body, 'diagram').value);
  if (!append && field(diagram.body, 'diagram-objects').items.length) throw new Error('Native scene requires a blank page');
  const guids = graph.roots.find(n => n.tag === 30).values;
  const nullId = guids.indexOf('0'.repeat(32)) + 1;
  const str = text => pageStyleString(strings,text);
  const int = value => ({ tag: 5, value });
  const f64 = value => ({ tag: 6, value });
  const bool = value => ({ tag: 25, value });
  const ref = value => ({ tag: 3, value });
  const guid = value => ({ tag: 17, value });
  const list = items => ({ tag: 2, items });
  const map = obj => ({ tag: 1, entries: Object.entries(obj).map(([k, v]) => [str(k), v]) });
  const xy = (x, y) => map({ X: f64(x), Y: f64(y) });
  const pageStyle = graph.objects.get(field(page.body, 'page-style').value);
  setPageAlignment(pageStyle,str,scene.pageAlignment);
  const newId = () => { guids.push(randomBytes(16).toString('hex')); return guids.length; };
  const created = [];
  const obj = (id, className, body) => {
    const n = { tag: 9, id, className, classIndex: str(className).value, body: map(body) };
    created.push(n); graph.objects.set(id, n); return n;
  };

  // Keep the complete unchecked defaults: sparse styles can render but break the editor.
  const doc = [...docGraph.objects.values()].find(o => o.className === 'Axure:DesignDocument');
  const sheet = docGraph.objects.get(field(doc.body, 'StyleSheet').value);
  const defaults = docGraph.objects.get(field(sheet.body, 'DefaultStyle').value);
  const docGuids = docGraph.roots.find(n => n.tag === 30).values;
  const defaultProps = clonePayloadNode(field(defaults.body, 'PropList'));
  walkNodes([defaultProps], n => {
    if (n.tag === 8) Object.assign(n, str(n.text));
    if (n.tag === 17) {
      const value = docGuids[n.value - 1];
      let index = guids.indexOf(value) + 1;
      if (!index) { guids.push(value); index = guids.length; }
      n.value = index;
    }
  });
  const defaultIndices = new Map();
  for (const [index, p] of defaultProps.items.entries()) {
    const doa = field(p, 'DOAName');
    const key = doa.value & 0x3fffffff;
    doa.value = key + 0x80000000;
    if (!defaultIndices.has(key)) defaultIndices.set(key, index);
  }
  const color = c => {
    const channel = n => Math.max(0, Math.min(255, Math.round(n * 255)));
    return ((channel(c.a ?? 1) << 24) | (channel(c.r) << 16) | (channel(c.g) << 8) | channel(c.b)) >>> 0;
  };
  const paint = c => map({ 'fill-type': str('solid'), 'fill-color': int(c ? color(c) : 0) });
  if(scene.pageBackground)setPageStyleProperty(pageStyle,str,7,paint(scene.pageBackground.color));
  if(scene.viewerDimensions)setPageViewerDimensions(pageStyle,str,scene.viewerDimensions);
  // Match the RP9 serializer's normalized center, axis endpoints, and ARGB stop values.
  const paintGradient = gradient => {
    const { x, y } = gradient.center;
    const radians = (gradient.angle - 90) * Math.PI / 180;
    const radial = gradient.type === 'radial';
    const dx = Math.cos(radians);
    const dy = Math.sin(radians);
    const extent = 0.5 / Math.max(Math.abs(dx), Math.abs(dy));
    const center = radial ? xy(x, y) : xy(x - dx * extent, y - dy * extent);
    const axis1 = radial ? xy(x - 0.5, y) : xy(x + dx * extent, y + dy * extent);
    return map({
      'fill-type': str(radial ? 'radial-gradient' : 'linear-gradient'),
      'fill-center-point': center,
      'fill-axis1': axis1,
      ...(radial ? { 'fill-axis2': xy(x, y - 0.5) } : { 'fill-angle': f64(gradient.angle) }),
      'fill-offsets': list(gradient.offsets.map(f64)),
      'fill-colors': list(gradient.colors.map(entry => int(color(entry)))),
    });
  };
  const shadowValue = shadow => map({
    On: bool(true), OffsetX: f64(shadow.x), OffsetY: f64(shadow.y), BlurRadius: f64(shadow.blur),
    Color: int(color(shadow.color)), Spread: f64(shadow.spread),
  });
  const capabilities = { Layer: '0000000000080000', ImageBox: 'bffe07ff7f5bf132',
    Table: 'bfff73fe2748e032', TableCell: 'bfff73fe2740e032', VectorShape: 'bfff77ff7ffbed32' };
  function style(id, item, kind) {
    const hasDefaults = kind !== 'Layer' && kind !== 'Table';
    const props = hasDefaults ? { ...defaultProps, items: defaultProps.items.slice() } : list([]);
    const newIndices = new Map();
    const put = (key, value, det = true) => {
      const p = map({ DOAName: int((det ? 0xc0000000 : 0x40000000) + key), Value: value });
      const index = (hasDefaults ? defaultIndices.get(key) : undefined) ?? newIndices.get(key);
      if (index === undefined) {
        newIndices.set(key, props.items.length);
        props.items.push(p);
      } else props.items[index] = p;
    };
    const r = item.rect;
    put(101, xy(r.location.x, r.location.y));
    if(item.visible===false)put(110,bool(false)); // RP9 VISIBLE, used by the official HTML exporter
    if (item.rotation) put(50, f64(item.rotation)); // 原生旋转（度），Axure 保存/预览均消费
    if (kind !== 'Layer') put(105, map({ Width: f64(r.size.width), Height: f64(r.size.height) }));
    if (hasDefaults) {
      const fillColor = item.backgroundFills?.[0]?.type === 1 ? item.backgroundFills[0].color : null;
      const strokeColor = item.strokes?.[0]?.fill?.color;
      const hasVisibleFill = Boolean(fillColor && (fillColor.a ?? 1) > 0);
      const hasVisibleStroke = Boolean(item.strokes?.length && (item.strokeThickness ?? 0) > 0 && strokeColor && (strokeColor.a ?? 1) > 0);
      put(70, f64(item.opacity ?? 1));
      const material = item.nativeMaterial;
      const gradient = material?.gradient;
      put(71, f64((hasVisibleFill || hasVisibleStroke || gradient || material?.shadows?.length) ? (item.corners?.[0] ?? 0) : 0));
      if (material?.corners) {
        const mask = ['topLeft', 'topRight', 'bottomRight', 'bottomLeft']
          .reduce((value, name, index) => value | (material.corners.includes(name) ? 1 << index : 0), 0);
        put(81, int(mask));
      }
      const outer = material?.shadows?.find(shadow => !shadow.inset);
      const inner = material?.shadows?.find(shadow => shadow.inset);
      if (outer) put(72, shadowValue(outer));
      if (inner) put(73, shadowValue(inner));
      put(80, int(0)); // no phantom border sides
      put(7, gradient ? paintGradient(gradient) : paint(fillColor));
      put(8, paint(strokeColor));
      put(15, f64(item.strokes?.length ? item.strokeThickness : 0));
      put(10, int(item.textAlignment ?? 0));
      for (const key of [11, 12, 13, 14]) put(key, f64(key === 11 || key === 13 ? item.nativePaddingX ?? 0 : 0));
      if (item.strokes?.length) put(80, int(item.borderSides ?? 15));
      const paras = item.text?.paragraphs ?? [], p = paras[0], inlines = paras.flatMap(pr => pr.inlines ?? []), run = inlines[0];
      if (run) {
        const same = fn => inlines.every(rn => fn(rn) === fn(run));
        put(1, str(run.family), same(rn => rn.family));
        put(2, f64(run.size * 0.75), same(rn => rn.size));
        put(1001, int(run.weight), same(rn => rn.weight));
        put(1002, int(run.style ?? 0), same(rn => rn.style ?? 0));
        put(5, bool(run.underline ?? false), same(rn => Boolean(rn.underline)));
        put(95, bool(run.strikethrough ?? false), same(rn => Boolean(rn.strikethrough)));
        put(6, paint(run.textColor), same(rn => color(rn.textColor)));
        put(9, int(p.horizontalAlignment), paras.every(pr => pr.horizontalAlignment === p.horizontalAlignment));
        if (p.lineSpacing) put(20, f64(p.lineSpacing * 0.75));
        if (run.characterSpacing) put(91, f64(run.characterSpacing * 0.75), same(rn => rn.characterSpacing));
      }
      if (kind === 'ImageBox') {
        const image = item.backgroundFills[0];
        const raw = scene.imageMap?.[image.image];
        if (typeof raw !== 'string') throw new Error(`Native image missing data: ${image.image}`);
        const bytes = Buffer.from(raw, 'base64');
        const ext = bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ? '.png'
          : bytes[0] === 255 && bytes[1] === 216 ? '.jpg' : null;
        if (!ext) throw new Error('Native images require embedded PNG or JPEG');
        put(27, map({ Stream: { tag: 4, value: raw }, Extension: str(ext), Hash: str(createHash('md5').update(bytes).digest('base64')) }));
      }
    }
    if (hasDefaults) {
      // Copy defaults that survived the overrides. No mutable fields are
      // shared between widgets or between page and document packages.
      for (let i = 0; i < defaultProps.items.length; i++) {
        if (props.items[i] === defaultProps.items[i]) props.items[i] = clonePayloadNode(props.items[i]);
      }
    }
    return obj(id, 'Axure:Style', {
      LibraryId: guid(nullId), LibraryName: str(''), LegacyName: str(''),
      'style-name': str(`MyStyle-Axure:DiagramObject:${kind}`), Id: guid(newId()),
      PropList: props, Capabilities: { tag: 29, value: capabilities[kind] },
      All: bool(hasDefaults && kind !== 'TableCell'),
    });
  }
  function richText(item, id) {
    const paragraphs = item.text.paragraphs.map(p => {
      // Coalesce identical adjacent runs instead of writing one run per character.
      const runs = [];
      for (const run of p.inlines) {
        const { text, ...attrs } = run;
        const key = JSON.stringify(attrs);
        if (runs.at(-1)?.key === key) runs.at(-1).text += text;
        else runs.push({ key, text, attrs });
      }
      return map({ HorizontalAlignment: int(p.horizontalAlignment), LineSpacing: f64((p.lineSpacing ?? 0) * 0.75),
        ListInfo: map({ IndentLevel: int(0), ListType: int(0) }),
        Inlines: list(runs.map(({ text, attrs: r }) => map({
          Type: str('Axure:AttributedString:AxRun'), Text: str(text), Family: str(r.family), Size: f64(r.size * 0.75),
          Weight: int(r.weight), Style: int(r.style ?? 0), Stretch: int(r.stretch ?? 5),
          Underline: bool(r.underline ?? false), Color: int(color(r.textColor)), Baseline: int(0),
          CharacterSpacing: f64((r.characterSpacing ?? 0) * 0.75), Strikethrough: bool(r.strikethrough ?? false),
        }))),
      });
    });
    return map({ '*type': str('rich-text-block'),
      'attributed-string': map({ Version: map({ Major: int(9), Minor: int(0), Build: int(1), Revision: int(0) }), Paragraphs: list(paragraphs) }),
      'property-dictionary': map({ type: str('rich-text-object'), 'diagram-object-label': str(item.name),
        'text-object-id': guid(id), 'parent-diagram-id': guid(diagram.id) }),
    });
  }
  const names = new Map();
  let emittedWidgets = 0;
  function stageName(name) {
    if (stagePrefix === undefined || !name) return name;
    if (stagePrefix && (name.startsWith('frame-page') || name.startsWith('bg-frame-'))) name = stagePrefix + '-' + name;
    const count = (names.get(name) ?? 0) + 1;
    names.set(name, count);
    return count > 1 ? name + '-inner-' + count : name;
  }
  function vectorFields(item) {
    const controls = item.vectorPath
      ? nativePathControls(item.vectorPath, item.rect.size.width, item.rect.size.height)
      : [];
    if (item.vectorPath && !controls.length) throw new Error('Empty native path: ' + item.name);
    const encoded = controls.map(ring => list(ring.map(cp => map({
      Path: xy(cp.Path.X, cp.Path.Y),
      LowerHandle: xy(cp.LowerHandle.X, cp.LowerHandle.Y),
      HigherHandle: xy(cp.HigherHandle.X, cp.HigherHandle.Y),
      HigherSegmentExists: bool(cp.HigherSegmentExists),
    }))));
    return { ControlPoints: list(encoded), Shape: int(controls.length ? 300 : 0),
      'reference-page-package-id': { tag: 19, values: [1, nullId] } };
  }
  function emit(item, cell = false) {
    const fail = detail => { throw new Error(`Native scene ${item.name ?? item.id}: ${detail}`); };
    if (![0, 1, 2].includes(item.itemType)) fail(`unsupported itemType ${item.itemType}`);
    if (item.textRotation || item.effects?.length || item.textShadows?.length || item.paths?.length || item.isMask || item.flippedHorizontal || item.flippedVertical)
      fail('unsupported transform, effect or path'); // 2D rotation 已支持：DOA 50 (0xC0000000+50=3221225522，官方库 Menu Carat 180°/探针 15° 实证)
    const r = item.rect;
    if (!r || ![r.location?.x, r.location?.y, r.size?.width, r.size?.height].every(Number.isFinite)) fail('invalid rectangle');
    const group = item.itemType !== 1;
    const children = group ? [...(item.itemType === 2 && item.backgroundShape ? [item.backgroundShape] : []), ...(item.scene?.items ?? [])] : [];
    if (!group) {
      if (item.type !== 0 || (item.corners ?? []).some(n => n !== item.corners[0])) fail('only rectangular shapes with uniform radius are supported');
      if (item.backgroundFills?.length > 1 || item.strokes?.length > 1 || (item.backgroundFills ?? []).some(p => (![1, 3].includes(p.type)) || p.enabled === false)) fail('unsupported fill');
      if ((item.strokes ?? []).some(s => s.fill?.type !== 1) || item.textPadding?.length) fail('unsupported stroke or padding');
    }
    const kind = cell ? 'TableCell' : item.tableColumns !== undefined ? 'Table'
      : group ? 'Layer' : item.backgroundFills?.[0]?.type === 3 ? 'ImageBox' : 'VectorShape';
    if (cell && (group || item.rotation || item.vectorPath || item.nativeMaterial || item.corners?.some(Boolean)
      || item.backgroundFills?.some(p => p.type !== 1))) fail('unsupported table cell');
    if (item.nativePaddingX !== undefined && !(Number.isFinite(item.nativePaddingX) && item.nativePaddingX >= 0)) fail('invalid text padding');
    // Each companion needs a real silhouette for the native SVG shadow filter.
    // The opaque top surface covers that silhouette and leaves its shadow visible.
    const outerLayers = item.nativeMaterial?.shadows?.filter(shadow => !shadow.inset) ?? [];
    const shadowWidgets = [];
    if (outerLayers.length > 1) {
      const colors = item.nativeMaterial.gradient?.colors ?? [item.backgroundFills?.[0]?.color];
      if ((item.opacity ?? 1) !== 1 || !colors.every(fill => fill && (fill.a ?? 1) === 1)) {
        fail('multiple outer shadows require an opaque fill');
      }
      for (let i = outerLayers.length - 1; i > 0; i--) {
        shadowWidgets.push(...emit({
          ...item,
          name: `${item.name} · Outer shadow ${i + 1}`,
          backgroundFills: [{ type: 1, enabled: true, color: colors[0] }],
          strokes: [],
          text: undefined,
          nativeMaterial: { corners: item.nativeMaterial.corners, shadows: [outerLayers[i]] },
        }));
      }
    }
    const id = newId(), styleId = newId();
    emittedWidgets++;
    onWidget?.(item, guids[id - 1]);
    const body = {
      ...(kind === 'VectorShape' ? vectorFields(item) : {}),
      'name-block': map({ '*type': str('text-block'), text: str(stageName(item.name)),
        'property-dictionary': map({ type: str('label'), 'diagram-object-id': guid(id), 'parent-diagram-id': guid(diagram.id) }) }),
      tooltip: str(''), IsContained: bool(false), IsLocked: bool(item.isLocked ?? false), SelectedStyleGroup: str(''),
      MyStyle: ref(styleId), AdaptiveStyles: list([]), SubmitButton: ref(nullId),
      Disabled: bool(false), Selected: bool(false), VisibleFromSettings: bool(item.visible !== false),
    };
    const widget = obj(id, `Axure:DiagramObject:${kind}`, body);
    style(styleId, item, kind);
    if (!cell) field(diagram.body, 'diagram-objects').items.push(ref(id));
    if (kind === 'Table') {
      const columns = item.tableColumns;
      const grid = nativeTableGrid(children.map(({rect}) => ({
        x: rect.location.x - r.location.x, y: rect.location.y - r.location.y, w: rect.size.width, h: rect.size.height,
      })), columns, r.size.width, r.size.height);
      if (!grid) fail('table cells must form a contiguous rectangular grid in row order');
      const ids = children.map((child, i) => {
        const row = Math.floor(i / columns), col = i % columns;
        const rect = {location: {x: grid.xs[col], y: grid.ys[row]}, size: {width: grid.widths[col], height: grid.heights[row]}};
        return emit({...child, rect}, true)[0];
      });
      widget.body.entries.push(...map({
        'diagram-objects': list(ids.map(ref)), initialized: str('True'),
        rows: int(grid.heights.length), columns: int(columns), cells: list(ids.map(ref)),
        'row-heights': list(grid.heights.map(f64)), 'column-widths': list(grid.widths.map(f64)),
      }).entries);
    } else if (group) widget.body.entries.push([str('DiagramObjects'), list(children.flatMap(child => emit(child)).map(ref))], [str('Propagate'), bool(false)]);
    else {
      if (item.text) widget.body.entries.push([str('RichTextBlock'), richText(item, id)]);
      widget.body.entries.push([str('AutoFitHeight'), bool(false)], [str('AutoFitWidth'), bool(false)]);
      if (cell) {
        widget.body.entries.push([str('_IsEmpty'), bool(false)]);
        const stroke = item.strokes?.[0]?.fill?.color;
        for (const [i, side] of ['left', 'top', 'right', 'bottom'].entries()) {
          const edge = stroke && ((item.borderSides ?? 15) & (1 << i));
          widget.body.entries.push([str(side + '-border-width'), f64(edge ? item.strokeThickness : 0)],
            [str(side + '-border-color'), int(edge ? color(stroke) : 0)]);
        }
      }
      if (kind === 'ImageBox') widget.body.entries.push([str('PreserveCornersRectangle'), map({ X: f64(0), Y: f64(0), Width: f64(0), Height: f64(0) })], [str('fit-to-image'), bool(false)]);
    }
    return [...shadowWidgets, id];
  }
  if (Object.keys(scene.masters ?? {}).length) throw new Error('Native scene does not support masters');
  for (const item of scene.scene?.items ?? []) emit(item);
  graph.roots.splice(graph.roots.length - 1, 0, ...created);
  onSceneWritten?.({ widgets: emittedWidgets });
}
