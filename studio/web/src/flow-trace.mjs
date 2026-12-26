// Focused neighborhood prototype flow canvas.
// All action identity comes from the Rust scene. Never infer a page from the
// arrival coordinates of a connector.
export function indexLinks(pages, links) {
  const graph = pages.map(() => ({ incoming: [], outgoing: [] }));
  for (const link of links) {
    graph[link.from].outgoing.push(link);
    graph[link.to].incoming.push(link);
  }
  for (const [i, item] of graph.entries()) {
    const nodes = pages[i].nodes;
    item.outgoing.sort((a, b) => {
      const p = nodes[a.node], q = nodes[b.node];
      return p.y + p.h / 2 - q.y - q.h / 2 || p.x - q.x || a.node - b.node;
    });
    item.incoming.sort((a, b) => (a.kind !== 'flow') - (b.kind !== 'flow') || a.from - b.from);
  }
  return graph;
}

// Subtract i * gap, then solve the bounded least-squares isotonic regression
// using pool-adjacent-violators. The caller pages before the interval fills.
export function spread(ys, min, max, gap) {
  const ceiling = max - (ys.length - 1) * gap;
  if (ceiling < min) throw new RangeError('No room for these ports');
  const blocks = [];
  ys.forEach((y, i) => {
    let sum = y - i * gap, count = 1;
    while (blocks.length && blocks.at(-1).mean > sum / count) {
      const last = blocks.pop();
      sum += last.sum;
      count += last.count;
    }
    blocks.push({ mean: sum / count, sum, count });
  });
  const result = [];
  for (const { mean, count } of blocks) {
    for (let i = 0; i < count; i++) result.push(Math.min(ceiling, Math.max(min, mean)) + result.length * gap);
  }
  return result;
}

// Shortest structural path only. Branch predicates are shown, never evaluated.
export function pathsFrom(graph, start) {
  const via = new Map([[start, null]]), queue = [start], distance = new Map([[start, 0]]);
  for (let i = 0; i < queue.length; i++) {
    for (const link of graph[queue[i]].outgoing) {
      if (via.has(link.to)) continue;
      via.set(link.to, link);
      distance.set(link.to, distance.get(link.from) + 1);
      queue.push(link.to);
    }
  }
  const path = (end) => {
    if (!via.has(end)) return null;
    const steps = [];
    for (let l = via.get(end); l; l = via.get(l.from)) steps.push(l);
    return steps.reverse();
  };
  path.distance = distance;
  return path;
}

function related(page, ids) {
  const selected = new Set(ids);
  const parents = new Map(page.nodes.map(n => [n.id, n.parentId]));
  const children = new Map();
  for (const [id, parent] of parents) {
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(id);
  }
  for (const id of ids) {
    let parent = parents.get(id);
    while (parent && !selected.has(parent)) { selected.add(parent); parent = parents.get(parent); }
  }
  const stack = ids.slice(), visited = new Set();
  while (stack.length) {
    const id = stack.pop();
    if (visited.has(id)) continue;
    visited.add(id);
    selected.add(id);
    stack.push(...(children.get(id) || []));
  }
  return selected;
}

const eventNames = new Map(Object.entries({ click: '点击', drag: '拖拽', swipe: '滑动', change: '更改', input: '输入', load: '载入', doubleClick: '双击' }));

export function describeLink(pages, link) {
  const node = pages[link.from].nodes[link.node];
  const spec = node.on[link.event];
  const branch = link.branch == null ? null : spec.cases[link.branch];
  const trigger = eventNames.get(link.event) || link.event;
  const condition = !branch ? '' : branch.else ? '否则' :
    typeof branch.when === 'string' ? branch.when.replace(/^=/, '') :
    branch.when != null ? JSON.stringify(branch.when) : '分支 ' + (link.branch + 1);
  const name = (node.name !== node.id && node.name) || node.text || node.name || node.id;
  const detail = [trigger, name, condition].filter(Boolean).join(' · ');
  return { name, trigger, condition, detail };
}

const pad = i => String(i + 1).padStart(2, '0');
const centerX = n => n.x + n.w / 2;
const centerY = n => n.y + n.h / 2;

function median(values, fallback = 0) {
  if (!values.length) return fallback;
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

// Group actual actions only. A conditional branch always keeps its own row.
// Each bundle has a real representative port (median source), never a synthetic edge.
export function groupLinks(pages, links, right) {
  const groups = new Map();
  for (const l of links) {
    const n = pages[l.from].nodes[l.node];
    const key = l.branch != null ? l : JSON.stringify([l.event, right ? l.to : (n.name || n.text || n.id)]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(l);
  }
  const rows = [];
  for (const members of groups.values()) {
    if (members.length < (right ? 2 : 3)) rows.push(...members);
    else rows.push({ ...members[Math.floor(members.length / 2)], members });
  }
  const rank = new Map(links.map((l, i) => [l, i]));
  const order = r => rank.get(r.members ? r.members[Math.floor(r.members.length / 2)] : r);
  return rows.sort((a, b) => order(a) - order(b));
}

// Legacy rail layout preserved for existing unit tests.
export function traceLayout(width, height, inset, page, incoming, outgoing, offsets) {
  const available = width - inset;
  const cx = inset + available / 2;
  const outer = Math.max(12, Math.min(48, available * 0.036), (available - 1220) / 2);
  const rail = Math.max(90, Math.min(261, available * 0.23));
  const top = 158, bottom = Math.max(top + 76, height - 72);
  const h = bottom - top, b = page.board;
  const room = Math.max(40, available - 2 * (outer + rail + Math.max(26, available * 0.068)));
  const scale = Math.min(room / b.totalW, h / b.totalH, 1.5);
  const w = b.totalW * scale;
  const board = { x: cx - w / 2, y: top + (h - b.totalH * scale) / 2, w, h: b.totalH * scale, scale };
  const capacity = Math.max(1, Math.min(9, Math.floor((h + 10) / 72)));
  function railLayout(items, right) {
    const x = right ? width - outer - rail : inset + outer;
    const count = Math.max(1, Math.ceil(items.length / capacity));
    const position = Math.min(count - 1, Math.max(0, offsets[+right]));
    const slice = items.slice(position * capacity, (position + 1) * capacity);
    const anchors = slice.map((link, i) => right
      ? board.y + (centerY(page.nodes[link.node]) + b.shellPad) * scale
      : board.y + board.h * (i + 1) / (slice.length + 1));
    const margin = Math.min(28, board.h * 0.12);
    const ports = spread(anchors, board.y + margin, board.y + board.h - margin,
      Math.min(16, (board.h - 2 * margin) / Math.max(1, slice.length)));
    const centers = spread(ports.map((y, i) => y * 0.62 + (top + h * (i + 1) / (slice.length + 1)) * 0.38),
      top + 30, bottom - 30, 72);
    const rows = slice.map((link, i) => ({
      link, right, y: centers[i], port: ports[i],
      x1: right ? board.x + w + 4 : x + rail, x2: right ? x : board.x - 4,
    }));
    return { x, right, count, position, rows, total: items.length };
  }
  return { board, cx, rail, capacity, sides: [railLayout(incoming, false), railLayout(outgoing, true)] };
}

// Partition direct neighbors of `current` into three mutually exclusive zones:
// right (forward flow destinations), bottom (tab/global nav switches), left (sources & back targets).
export function classifyNeighbors(pages, graph, current, options = {}) {
  const includeBackSources = !!options.includeBackSources;
  const byPage = new Map();
  const ensure = (p) => {
    if (!byPage.has(p)) byPage.set(p, { outLinks: [], inLinks: [] });
    return byPage.get(p);
  };
  for (const l of graph[current]?.outgoing || []) {
    if (l.to !== current) ensure(l.to).outLinks.push(l);
  }
  for (const l of graph[current]?.incoming || []) {
    if (l.from !== current) ensure(l.from).inLinks.push(l);
  }

  const left = [], right = [], bottom = [];
  let hiddenBackCount = 0;
  const curNodes = pages[current].nodes;

  for (const [pageIdx, { outLinks, inLinks }] of byPage) {
    if (!outLinks.length && !inLinks.length) continue;
    const hasOutFlow = outLinks.some(l => l.kind === 'flow');
    const hasOutTab = outLinks.some(l => l.kind === 'tab');
    const hasOutBack = outLinks.some(l => l.kind === 'back');
    const hasInFlow = inLinks.some(l => l.kind === 'flow');
    const hasInTab = inLinks.some(l => l.kind === 'tab');

    if (outLinks.length === 0 && !hasInFlow && !hasInTab) {
      if (!includeBackSources) {
        hiddenBackCount++;
        continue;
      }
    }

    const bidirectional = outLinks.length > 0 && inLinks.length > 0;
    if (hasOutFlow) {
      const flowOut = outLinks.filter(l => l.kind === 'flow');
      const sortKey = median(flowOut.map(l => centerY(curNodes[l.node])), 0);
      right.push({ pageIdx, side: 'right', outLinks, inLinks, bidirectional, _sort: sortKey });
    } else if (hasOutTab) {
      const tabOut = outLinks.filter(l => l.kind === 'tab');
      const sortKey = median(tabOut.map(l => centerX(curNodes[l.node])), 0);
      bottom.push({ pageIdx, side: 'bottom', outLinks, inLinks, bidirectional, _sort: sortKey });
    } else {
      const rank = hasInFlow ? 0 : hasInTab ? 1 : hasOutBack ? 2 : 3;
      const anchor = outLinks.length
        ? median(outLinks.map(l => centerY(curNodes[l.node])), 0)
        : median(inLinks.map(l => centerY(pages[pageIdx].nodes[l.node])), 0);
      left.push({ pageIdx, side: 'left', outLinks, inLinks, bidirectional, _rank: rank, _sort: anchor });
    }
  }

  right.sort((a, b) => a._sort - b._sort || a.pageIdx - b.pageIdx);
  bottom.sort((a, b) => a._sort - b._sort || a.pageIdx - b.pageIdx);
  left.sort((a, b) => a._rank - b._rank || a._sort - b._sort || a.pageIdx - b.pageIdx);

  const strip = ({ _sort, _rank, ...rest }) => rest;
  return {
    left: left.map(strip),
    right: right.map(strip),
    bottom: bottom.map(strip),
    hiddenBackCount,
  };
}

// World-space staggered neighborhood layout with guaranteed zero AABB overlap
// and open horizontal corridors for multi-column wire routing.
export function neighborhoodLayout(pages, current, classified) {
  const curBoard = pages[current].board;
  const Cw = Math.max(100, curBoard.totalW);
  const Ch = Math.max(100, curBoard.totalH);
  const center = {
    pageIdx: current,
    role: 'center',
    x: 0,
    y: 0,
    w: Cw,
    h: Ch,
    scale: 1,
    col: 0,
    channelY: null,
    item: null,
  };

  const gapFromCenter = Math.max(220, Math.min(340, Cw * 0.62));
  const rowGap = 136;
  const colGap = 156;

  const sizeOf = (pageIdx) => {
    const nb = pages[pageIdx].board;
    const tw = Math.max(100, nb.totalW);
    const th = Math.max(100, nb.totalH);
    const scale = Math.max(0.28, Math.min(0.68, (Ch * 0.68) / th, (Math.max(Cw, 640) * 0.95) / tw));
    return { scale, w: tw * scale, h: th * scale };
  };

  function layoutSide(items, isRight) {
    if (!items.length) return [];
    const role = isRight ? 'right' : 'left';
    const measured = items.map(item => ({ item, ...sizeOf(item.pageIdx) }));

    // Split into columns: <=3 single col; <=6 first col 3 rows; >6 first col 4 rows.
    const cols = [];
    if (measured.length <= 3) {
      cols.push(measured);
    } else {
      const cap = measured.length <= 6 ? 3 : 4;
      for (let i = 0; i < measured.length; i += cap) {
        cols.push(measured.slice(i, i + cap));
      }
    }

    const placedCols = [];
    let anchorEdge = isRight ? Cw + gapFromCenter : -gapFromCenter;
    let col0Bands = []; // occupied vertical intervals of column 0
    let col0GapCenters = [];
    let allPrevMinY = Infinity;
    let allPrevMaxY = -Infinity;

    for (let ci = 0; ci < cols.length; ci++) {
      const col = cols[ci];
      const colW = Math.max(...col.map(m => m.w));
      const colX = isRight ? anchorEdge : anchorEdge - colW;
      const colPlaced = [];

      if (ci === 0) {
        const totalH = col.reduce((s, m) => s + m.h, 0) + rowGap * Math.max(0, col.length - 1);
        let y = (Ch - totalH) / 2;
        for (const m of col) {
          colPlaced.push({
            pageIdx: m.item.pageIdx,
            role,
            x: colX,
            y,
            w: m.w,
            h: m.h,
            scale: m.scale,
            col: 0,
            channelY: null,
            item: m.item,
          });
          col0Bands.push([y, y + m.h]);
          y += m.h + rowGap;
        }
        for (let i = 0; i < colPlaced.length - 1; i++) {
          const prev = colPlaced[i], next = colPlaced[i + 1];
          // Sit slightly above the midpoint so screen-space titles above `next` stay clear.
          col0GapCenters.push(prev.y + prev.h + (next.y - (prev.y + prev.h)) * 0.4);
        }
      } else {
        const firstTop = col0Bands[0][0];
        const lastBot = col0Bands.at(-1)[1];
        const topChannel = (ci === 1 ? firstTop : Math.min(firstTop, allPrevMinY)) - rowGap * 0.58;
        const botChannel = (ci === 1 ? lastBot : Math.max(lastBot, allPrevMaxY)) + rowGap * 0.58;

        // Build ordered open corridors guaranteed outside col-0 (and for ci>=2, all prior columns).
        let channels;
        if (ci >= 2) {
          channels = [];
          const half = Math.ceil(col.length / 2);
          for (let i = 0; i < half; i++) channels.push(topChannel - (half - 1 - i) * 44);
          for (let i = half; i < col.length; i++) channels.push(botChannel + (i - half) * 44);
        } else if (col.length <= col0GapCenters.length) {
          const start = Math.floor((col0GapCenters.length - col.length) / 2);
          channels = col0GapCenters.slice(start, start + col.length);
        } else {
          channels = [topChannel, ...col0GapCenters, botChannel];
          let step = 1;
          while (channels.length < col.length) {
            const padStep = step * 48;
            if (step % 2 === 1) channels.unshift(topChannel - padStep);
            else channels.push(botChannel + padStep);
            step++;
          }
          if (channels.length > col.length) {
            const start = Math.floor((channels.length - col.length) / 2);
            channels = channels.slice(start, start + col.length);
          }
        }

        // Place each board centered around its assigned corridor, then resolve vertical collisions.
        for (let i = 0; i < col.length; i++) {
          const m = col[i];
          const chY = channels[i];
          colPlaced.push({
            pageIdx: m.item.pageIdx,
            role,
            x: colX,
            y: chY - m.h / 2,
            w: m.w,
            h: m.h,
            scale: m.scale,
            col: ci,
            channelY: chY,
            item: m.item,
          });
        }
        // Push downward to enforce >= rowGap spacing inside the column.
        for (let i = 1; i < colPlaced.length; i++) {
          const prev = colPlaced[i - 1], cur = colPlaced[i];
          if (cur.y < prev.y + prev.h + rowGap) {
            cur.y = prev.y + prev.h + rowGap;
          }
        }
        // Re-center the resolved stack vertically relative to its desired centers.
        const desiredMid = (channels[0] + channels.at(-1)) / 2;
        const actualMid = (colPlaced[0].y + colPlaced.at(-1).y + colPlaced.at(-1).h) / 2;
        const shift = desiredMid - actualMid;
        for (const b of colPlaced) b.y += shift;
      }

      for (const b of colPlaced) {
        allPrevMinY = Math.min(allPrevMinY, b.y);
        allPrevMaxY = Math.max(allPrevMaxY, b.y + b.h);
      }
      placedCols.push(...colPlaced);
      anchorEdge = isRight ? colX + colW + colGap : colX - colGap;
    }
    return placedCols;
  }

  const leftBoards = layoutSide(classified.left || [], false);
  const rightBoards = layoutSide(classified.right || [], true);

  // Bottom navigation strip positioned cleanly below center & side columns.
  const bottomItems = classified.bottom || [];
  const bottomBoards = [];
  if (bottomItems.length) {
    let maxSideBottom = 0;
    for (const b of leftBoards) maxSideBottom = Math.max(maxSideBottom, b.y + b.h);
    for (const b of rightBoards) maxSideBottom = Math.max(maxSideBottom, b.y + b.h);
    const hasSides = leftBoards.length > 0 || rightBoards.length > 0;
    const bottomY = hasSides ? Math.max(Ch, maxSideBottom) + 210 : Ch + 170;
    const gapX = 76;
    const rowGapY = 112;
    const rows = bottomItems.length <= 5
      ? [bottomItems]
      : [
          bottomItems.slice(0, Math.ceil(bottomItems.length / 2)),
          bottomItems.slice(Math.ceil(bottomItems.length / 2)),
        ];
    let curY = bottomY;
    for (let ri = 0; ri < rows.length; ri++) {
      const rowMeasured = rows[ri].map(item => ({ item, ...sizeOf(item.pageIdx) }));
      const rowW = rowMeasured.reduce((s, m) => s + m.w, 0) + gapX * Math.max(0, rowMeasured.length - 1);
      let x = (Cw - rowW) / 2;
      let rowH = 0;
      for (const m of rowMeasured) {
        bottomBoards.push({
          pageIdx: m.item.pageIdx,
          role: 'bottom',
          x,
          y: curY,
          w: m.w,
          h: m.h,
          scale: m.scale,
          col: ri,
          channelY: null,
          item: m.item,
        });
        x += m.w + gapX;
        rowH = Math.max(rowH, m.h);
      }
      curY += rowH + rowGapY;
    }
  }

  const boards = [center, ...leftBoards, ...rightBoards, ...bottomBoards];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const b of boards) {
    minX = Math.min(minX, b.x);
    minY = Math.min(minY, b.y);
    maxX = Math.max(maxX, b.x + b.w);
    maxY = Math.max(maxY, b.y + b.h);
  }
  const bounds = {
    minX: minX - 48,
    minY: minY - 40,
    maxX: maxX + 48,
    maxY: maxY + (bottomBoards.length ? 30 : 24),
  };
  return { center, boards, groups: { left: leftBoards, right: rightBoards, bottom: bottomBoards }, bounds };
}

function buildRoundedOrthoPath(points, radius = 18) {
  const path = new Path2D();
  if (!points.length) return path;
  path.moveTo(points[0][0], points[0][1]);
  for (let i = 1; i < points.length - 1; i++) {
    const [px, py] = points[i - 1];
    const [cx, cy] = points[i];
    const [nx, ny] = points[i + 1];
    const d1 = Math.hypot(cx - px, cy - py);
    const d2 = Math.hypot(nx - cx, ny - cy);
    const r = Math.min(radius, d1 * 0.45, d2 * 0.45);
    if (r < 1) {
      path.lineTo(cx, cy);
      continue;
    }
    const ax = cx - ((cx - px) / d1) * r;
    const ay = cy - ((cy - py) / d1) * r;
    const bx = cx + ((nx - cx) / d2) * r;
    const by = cy + ((ny - cy) / d2) * r;
    path.lineTo(ax, ay);
    path.quadraticCurveTo(cx, cy, bx, by);
  }
  const last = points.at(-1);
  path.lineTo(last[0], last[1]);
  return path;
}

function bundleByEvent(links, enabled) {
  if (!enabled) return links.map(l => ({ lead: l, members: [l] }));
  const groups = new Map();
  const out = [];
  for (const l of links) {
    if (l.branch != null) {
      out.push({ lead: l, members: [l] });
      continue;
    }
    const key = l.event;
    if (!groups.has(key)) {
      const bucket = [];
      groups.set(key, bucket);
      out.push(bucket);
    }
    groups.get(key).push(l);
  }
  return out.map(entry => {
    if (!Array.isArray(entry)) return entry;
    const lead = entry[Math.floor(entry.length / 2)];
    return { lead, members: entry };
  });
}

function nodeWorldRect(board, page, node) {
  const sp = page.board.shellPad;
  return {
    x: board.x + (sp + node.x) * board.scale,
    y: board.y + (sp + node.y) * board.scale,
    w: node.w * board.scale,
    h: node.h * board.scale,
  };
}

export function createFlowTrace({ state, engine, renderer, select, redraw, esc }) {
  const stage = document.getElementById('flow-stage');
  const homeBtn = document.getElementById('btn-trace-home');
  const backBtn = document.getElementById('btn-trace-back');
  const groupBtn = document.getElementById('btn-trace-group');
  const backsBtn = document.getElementById('btn-trace-backs');
  const targetSel = document.getElementById('trace-target');

  let graph, scene, current = 0, pathTo;
  let classified = { left: [], right: [], bottom: [], hiddenBackCount: 0 };
  let layout = null;
  let wires = [];
  let backSourceCount = 0;
  let grouped = true;
  let includeBackSources = false;
  let route = [];
  let history = [];
  let trail = [];
  let cam = { panX: 0, panY: 0, zoom: 1 };
  let hoverWire = null;
  let hoverBoardIdx = null;
  let hoverNodeId = null;
  let dragPan = null;
  let didFitSceneKey = null;
  let navScene, navQuery, navActive;

  const name = i => scene.pages[i].name || scene.pages[i].id;
  const display = i => name(i).replace(new RegExp('^' + pad(i) + '\\s+'), '') || name(i);
  const sourceNode = l => scene.pages[l.from].nodes[l.node];
  const isActive = () => state.mode === 'prototype' && state.prototypeView === 'trace';

  function getSafeInsets() {
    const focus = document.body.classList.contains('focus-canvas');
    const left = focus || renderer.width < 1100 ? 28 : 284;
    const right = !focus && document.body.classList.contains('inspector-open') ? 308 : 28;
    // Extra top/bottom screen-space allowance keeps section headers and pills clear of #prototype-bar and #flow-foot.
    return { l: left, t: 164, r: right, b: 108 };
  }

  function fitBounds(bounds) {
    if (!bounds || !renderer.width || !renderer.height) return;
    const ins = getSafeInsets();
    const availW = Math.max(120, renderer.width - ins.l - ins.r);
    const availH = Math.max(120, renderer.height - ins.t - ins.b);
    const bw = Math.max(100, bounds.maxX - bounds.minX);
    const bh = Math.max(100, bounds.maxY - bounds.minY);
    const zoom = Math.max(0.12, Math.min(1.15, Math.min(availW / bw, availH / bh)));
    cam = {
      panX: ins.l + (availW - bw * zoom) / 2 - bounds.minX * zoom,
      panY: ins.t + (availH - bh * zoom) / 2 - bounds.minY * zoom,
      zoom,
    };
  }

  function fitView() {
    if (!layout) return;
    fitBounds(layout.bounds);
    redraw();
  }

  function fitCenter() {
    if (!layout) return;
    const c = layout.center;
    fitBounds({ minX: c.x - 40, minY: c.y - 56, maxX: c.x + c.w + 40, maxY: c.y + c.h + 36 });
    redraw();
  }

  function zoomBy(factor, cx = renderer.width / 2, cy = renderer.height / 2) {
    const nextZoom = Math.max(0.08, Math.min(4.0, cam.zoom * factor));
    const wx = (cx - cam.panX) / cam.zoom;
    const wy = (cy - cam.panY) / cam.zoom;
    cam = { panX: cx - wx * nextZoom, panY: cy - wy * nextZoom, zoom: nextZoom };
    redraw();
  }

  function zoomTo(targetZoom) {
    const cx = renderer.width / 2, cy = renderer.height / 2;
    zoomBy(targetZoom / cam.zoom, cx, cy);
  }

  function panBy(dx, dy) {
    cam = { ...cam, panX: cam.panX + dx, panY: cam.panY + dy };
    redraw();
  }

  function pushTrail(idx) {
    const pos = trail.indexOf(idx);
    if (pos >= 0) trail = trail.slice(0, pos + 1);
    else {
      trail.push(idx);
      if (trail.length > 8) trail.shift();
    }
  }

  function go(idx, ids = [], remember = true) {
    if (!scene?.pages[idx]) return;
    if (remember && current !== idx) {
      history.push({ id: scene.pages[current].id, ids: state.selectedIds.slice() });
      if (history.length > 100) history.shift();
    }
    pushTrail(idx);
    hoverWire = null;
    hoverBoardIdx = null;
    hoverNodeId = null;
    select(idx, ids);
  }

  function wireLabel(members, lead) {
    const desc = describeLink(scene.pages, lead);
    if (members.length > 1) return `${desc.trigger} · ${members.length} 处入口`;
    return desc.condition ? `${desc.trigger} · ${desc.condition}` : `${desc.trigger} · ${desc.name}`;
  }

  function buildWires() {
    wires = [];
    if (!layout || !scene) return;
    const C = layout.center;
    const curPage = scene.pages[current];
    const spreadSafe = (ys, min, max, gap) => {
      if (!ys.length) return [];
      const usable = Math.max(0, max - min);
      const effGap = ys.length > 1 ? Math.min(gap, usable / (ys.length - 1)) : 0;
      if (max - (ys.length - 1) * effGap < min) {
        return ys.map((_, i) => min + (usable * (i + 1)) / (ys.length + 1));
      }
      return spread(ys, min, max, effGap);
    };

    // Right neighbors (center -> right flow)
    const rightPortY = [];
    const rightBundles = [];
    layout.groups.right.forEach((b, bi) => {
      const flowOut = b.item.outLinks.filter(l => l.kind === 'flow');
      const source = flowOut.length ? flowOut : b.item.outLinks;
      const groups = bundleByEvent(source, grouped);
      const anchors = groups.map(g => nodeWorldRect(C, curPage, curPage.nodes[g.lead.node]).y +
        nodeWorldRect(C, curPage, curPage.nodes[g.lead.node]).h / 2);
      const margin = Math.min(28, b.h * 0.14);
      const targets = spreadSafe(anchors, b.y + margin, b.y + b.h - margin, 18);
      groups.forEach((g, gi) => {
        const sr = nodeWorldRect(C, curPage, curPage.nodes[g.lead.node]);
        const x1 = sr.x + sr.w, y1 = sr.y + sr.h / 2;
        const x2 = b.x, y2 = targets[gi];
        rightPortY.push(y1);
        let path;
        let labelPt;
        if (b.col === 0) {
          const bend = Math.max(60, Math.min(180, (x2 - x1) * 0.45));
          path = new Path2D();
          path.moveTo(x1, y1);
          path.bezierCurveTo(x1 + bend, y1, x2 - bend, y2, x2, y2);
          labelPt = [0.125 * x1 + 0.375 * (x1 + bend) + 0.375 * (x2 - bend) + 0.125 * x2,
            0.125 * y1 + 0.375 * y1 + 0.375 * y2 + 0.125 * y2];
        } else {
          const lane = ((bi * 3 + gi) % 5) - 2;
          const gutterX = C.x + C.w + 76 + lane * 10;
          const corY = b.channelY + lane * 7;
          const entryX = b.x - 48 + lane * 4;
          path = buildRoundedOrthoPath([[x1, y1], [gutterX, y1], [gutterX, corY], [entryX, corY], [entryX, y2], [x2, y2]], 22);
          labelPt = [(gutterX + entryX) / 2, corY];
        }
        rightBundles.push({
          kind: 'out-flow',
          direction: 'right',
          board: b,
          pageIdx: b.pageIdx,
          lead: g.lead,
          members: g.members,
          x1, y1, x2, y2,
          ax: -1, ay: 0, // arrow points right (+x), tail points (-1, 0)
          path,
          labelPt,
          label: wireLabel(g.members, g.lead),
          dashed: false,
        });
      });
    });
    wires.push(...rightBundles);

    // Bottom neighbors (center -> bottom tab/nav)
    layout.groups.bottom.forEach((b, bi) => {
      const tabOut = b.item.outLinks.filter(l => l.kind === 'tab');
      const source = tabOut.length ? tabOut : b.item.outLinks;
      const groups = bundleByEvent(source, grouped);
      const anchors = groups.map(g => {
        const sr = nodeWorldRect(C, curPage, curPage.nodes[g.lead.node]);
        return sr.x + sr.w / 2;
      });
      const margin = Math.min(26, b.w * 0.16);
      const targets = spreadSafe(anchors, b.x + margin, b.x + b.w - margin, 16);
      groups.forEach((g, gi) => {
        const sr = nodeWorldRect(C, curPage, curPage.nodes[g.lead.node]);
        const x1 = sr.x + sr.w / 2, y1 = sr.y + sr.h;
        const x2 = targets[gi], y2 = b.y;
        let path, labelPt;
        if (b.col === 0) {
          const bend = Math.max(48, Math.min(160, (y2 - y1) * 0.45));
          path = new Path2D();
          path.moveTo(x1, y1);
          path.bezierCurveTo(x1, y1 + bend, x2, y2 - bend, x2, y2);
          labelPt = [(x1 + x2) / 2, (y1 + y2) / 2];
        } else {
          const lane = ((bi + gi) % 3) - 1;
          const dropY = y1 + 52 + lane * 8;
          const midY = b.y - 46 + lane * 6;
          const sideX = b.x < C.x + C.w / 2 ? b.x - 36 : b.x + b.w + 36;
          path = buildRoundedOrthoPath([[x1, y1], [x1, dropY], [sideX, dropY], [sideX, midY], [x2, midY], [x2, y2]], 20);
          labelPt = [sideX, (dropY + midY) / 2];
        }
        wires.push({
          kind: 'out-tab',
          direction: 'bottom',
          board: b,
          pageIdx: b.pageIdx,
          lead: g.lead,
          members: g.members,
          x1, y1, x2, y2,
          ax: 0, ay: -1, // arrow points down (+y)
          path,
          labelPt,
          label: wireLabel(g.members, g.lead),
          dashed: false,
        });
      });
    });

    // Left neighbors (left -> center incoming, or center -> left dashed back)
    const centerInQueue = [];
    layout.groups.left.forEach((b, bi) => {
      if (b.item.inLinks.length) {
        const srcPage = scene.pages[b.pageIdx];
        const groups = bundleByEvent(b.item.inLinks, grouped);
        groups.forEach((g, gi) => {
          const sr = nodeWorldRect(b, srcPage, srcPage.nodes[g.lead.node]);
          centerInQueue.push({ b, bi, gi, g, x1: sr.x + sr.w, y1: sr.y + sr.h / 2 });
        });
      } else if (b.item.outLinks.length) {
        // Pure back target (no incoming from that page)
        const groups = bundleByEvent(b.item.outLinks, grouped);
        groups.forEach((g, gi) => {
          const sr = nodeWorldRect(C, curPage, curPage.nodes[g.lead.node]);
          const x1 = sr.x, y1 = sr.y + sr.h / 2;
          const x2 = b.x + b.w, y2 = b.y + b.h / 2;
          let path, labelPt;
          if (b.col === 0) {
            const bend = Math.max(54, Math.min(150, Math.abs(x1 - x2) * 0.45));
            path = new Path2D();
            path.moveTo(x1, y1);
            path.bezierCurveTo(x1 - bend, y1, x2 + bend, y2, x2, y2);
            labelPt = [(x1 + x2) / 2, (y1 + y2) / 2];
          } else {
            const lane = ((bi * 2 + gi) % 5) - 2;
            const gutterX = C.x - 76 + lane * 10;
            const corY = b.channelY + lane * 7;
            const entryX = b.x + b.w + 48 + lane * 4;
            path = buildRoundedOrthoPath([[x1, y1], [gutterX, y1], [gutterX, corY], [entryX, corY], [entryX, y2], [x2, y2]], 22);
            labelPt = [(gutterX + entryX) / 2, corY];
          }
          wires.push({
            kind: 'out-back',
            direction: 'left',
            board: b,
            pageIdx: b.pageIdx,
            lead: g.lead,
            members: g.members,
            x1, y1, x2, y2,
            ax: 1, ay: 0, // arrow points left (-x)
            path,
            labelPt,
            label: wireLabel(g.members, g.lead),
            dashed: true,
          });
        });
      }
    });
    if (centerInQueue.length) {
      centerInQueue.sort((a, b) => a.y1 - b.y1);
      const margin = Math.min(36, C.h * 0.12);
      const targets = spreadSafe(centerInQueue.map(q => q.y1), C.y + margin, C.y + C.h - margin, 18);
      centerInQueue.forEach((q, qi) => {
        const { b, bi, gi, g, x1, y1 } = q;
        const x2 = C.x, y2 = targets[qi];
        let path, labelPt;
        if (b.col === 0) {
          const bend = Math.max(54, Math.min(180, (x2 - x1) * 0.45));
          path = new Path2D();
          path.moveTo(x1, y1);
          path.bezierCurveTo(x1 + bend, y1, x2 - bend, y2, x2, y2);
          labelPt = [(x1 + x2) / 2, (y1 + y2) / 2];
        } else {
          const lane = ((bi * 3 + gi) % 5) - 2;
          const entryX = b.x + b.w + 48 + lane * 4;
          const corY = b.channelY + lane * 7;
          const gutterX = C.x - 76 + lane * 10;
          path = buildRoundedOrthoPath([[x1, y1], [entryX, y1], [entryX, corY], [gutterX, corY], [gutterX, y2], [x2, y2]], 22);
          labelPt = [(entryX + gutterX) / 2, corY];
        }
        wires.push({
          kind: 'in',
          direction: 'left',
          board: b,
          pageIdx: b.pageIdx,
          lead: g.lead,
          members: g.members,
          x1, y1, x2, y2,
          ax: -1, ay: 0, // arrow points right into center
          path,
          labelPt,
          label: wireLabel(g.members, g.lead),
          dashed: false,
        });
      });
    }

    // Bidirectional return preview wires (only painted when that neighbor board is hovered).
    for (const b of [...layout.groups.right, ...layout.groups.bottom]) {
      if (!b.item.bidirectional) continue;
      const srcPage = scene.pages[b.pageIdx];
      const lead = b.item.inLinks[0];
      const sr = nodeWorldRect(b, srcPage, srcPage.nodes[lead.node]);
      if (b.role === 'right') {
        const x1 = b.x, y1 = sr.y + sr.h / 2;
        const x2 = C.x + C.w, y2 = Math.max(C.y + 32, Math.min(C.y + C.h - 32, y1));
        const lift = -Math.max(46, Math.min(96, Math.abs(x1 - x2) * 0.25));
        const path = new Path2D();
        path.moveTo(x1, y1);
        path.bezierCurveTo(x1 - 80, y1 + lift, x2 + 80, y2 + lift, x2, y2);
        wires.push({
          kind: 'bi-return',
          direction: 'right',
          board: b,
          pageIdx: b.pageIdx,
          lead,
          members: b.item.inLinks,
          x1, y1, x2, y2,
          ax: 1, ay: 0,
          path,
          labelPt: [(x1 + x2) / 2, (y1 + y2) / 2 + lift * 0.72],
          label: '返回 · ' + wireLabel(b.item.inLinks, lead),
          dashed: true,
          hoverOnly: true,
        });
      } else {
        const x1 = sr.x + sr.w / 2, y1 = b.y;
        const x2 = C.x + C.w * 0.35, y2 = C.y + C.h;
        const bend = Math.max(50, (y1 - y2) * 0.45);
        const path = new Path2D();
        path.moveTo(x1, y1);
        path.bezierCurveTo(x1 - 36, y1 - bend, x2 - 36, y2 + bend, x2, y2);
        wires.push({
          kind: 'bi-return',
          direction: 'bottom',
          board: b,
          pageIdx: b.pageIdx,
          lead,
          members: b.item.inLinks,
          x1, y1, x2, y2,
          ax: 0, ay: 1,
          path,
          labelPt: [(x1 + x2) / 2 - 28, (y1 + y2) / 2],
          label: '返回 · ' + wireLabel(b.item.inLinks, lead),
          dashed: true,
          hoverOnly: true,
        });
      }
    }
  }

  function updateFooterAndControls() {
    if (!stage || !scene) return;
    homeBtn.disabled = current === 0;
    backBtn.disabled = !history.length;
    groupBtn.classList.toggle('active', grouped);
    groupBtn.setAttribute('aria-pressed', String(grouped));
    backsBtn.hidden = backSourceCount === 0;
    backsBtn.textContent = `含返回来源 (${backSourceCount})`;
    backsBtn.classList.toggle('active', includeBackSources);
    backsBtn.setAttribute('aria-pressed', String(includeBackSources));

    const breadcrumb = route.length
      ? `<span>静态路径</span>${[route[0].from, ...route.map(l => l.to)].map(idx =>
          `<button data-step="${idx}" class="${idx === current ? 'active' : ''}" title="${esc(name(idx))}">${esc(display(idx))}</button>`).join(' → ')}
        <button data-clear-route aria-label="关闭路径">×</button>`
      : trail.length > 1
        ? `<span>浏览</span>${trail.map((idx, i) =>
            `${i ? '<span class="flow-crumb-sep">›</span>' : ''}<button data-step="${idx}" class="${idx === current ? 'active' : ''}" title="${esc(name(idx))}">${esc(pad(idx))} ${esc(display(idx))}</button>`).join('')}`
        : '';

    const tip = '<span>点关联画板切换聚焦 · 点当前页控件筛选连线 · 拖拽/滚轮缩放平移</span>';
    stage.innerHTML = `<div id="flow-foot">${breadcrumb || tip}</div>`;
  }

  function update() {
    const active = isActive() && !!state.scene?.pages.length;
    stage.hidden = !active;
    document.body.classList.toggle('trace-active', active);
    renderer.traceView = active ? trace : null;
    if (!active) {
      hoverWire = null;
      hoverBoardIdx = null;
      hoverNodeId = null;
      dragPan = null;
      if (state.mode === 'design') {
        history = [];
        trail = [];
        route = [];
        didFitSceneKey = null;
        scene = navScene = null;
      }
      return;
    }

    const sceneChanged = scene !== state.scene;
    if (sceneChanged) {
      scene = state.scene;
      graph = indexLinks(scene.pages, engine.prototypeLinks());
      history = history.filter(item => scene.pages.some(p => p.id === item.id));
      trail = trail.filter(i => i >= 0 && i < scene.pages.length);
      route = [];
      didFitSceneKey = null;
    }

    const idx = scene.pages.findIndex(p => p.id === state.activePageId);
    const next = idx < 0 ? 0 : idx;
    const pageChanged = sceneChanged || current !== next || !layout;
    if (pageChanged) {
      if (current !== next && !route.some(l => l.from === next || l.to === next)) route = [];
      current = next;
      if (!trail.length || trail.at(-1) !== current) pushTrail(current);
      pathTo = pathsFrom(graph, current);
      const options = scene.pages.flatMap((_, i) =>
        i === current ? [] : [{ i, steps: pathTo.distance.get(i) ?? Infinity }]
      ).sort((a, b) => a.steps - b.steps || a.i - b.i);
      targetSel.innerHTML = '<option value="">查找路径…</option>' + options.map(({ i, steps }) =>
        `<option value="${i}" ${isFinite(steps) ? '' : 'disabled'}>${isFinite(steps) ? steps + ' 步' : '无路径'} · ${esc(name(i))}</option>`).join('');
    }

    backSourceCount = classifyNeighbors(scene.pages, graph, current, { includeBackSources: false }).hiddenBackCount;
    classified = classifyNeighbors(scene.pages, graph, current, { includeBackSources });
    layout = neighborhoodLayout(scene.pages, current, classified);
    buildWires();

    const fitKey = `${scene.revision || 0}:${current}:${includeBackSources ? 1 : 0}`;
    if (didFitSceneKey !== fitKey) {
      didFitSceneKey = fitKey;
      fitBounds(layout.bounds);
    }

    updateFooterAndControls();
    redraw();
  }

  function screenToWorld(sx, sy) {
    return [(sx - cam.panX) / cam.zoom, (sy - cam.panY) / cam.zoom];
  }

  function hitBoard(wx, wy) {
    if (!layout) return null;
    const headerPad = 26 / Math.max(0.25, Math.min(1, cam.zoom));
    for (const b of layout.boards) {
      if (b.role === 'center') continue;
      const topPad = b.role === 'bottom' ? 0 : headerPad;
      const botPad = b.role === 'bottom' ? headerPad : 0;
      if (wx >= b.x && wx <= b.x + b.w && wy >= b.y - topPad && wy <= b.y + b.h + botPad) return b;
    }
    return null;
  }

  function hitCenterNode(wx, wy) {
    if (!layout) return null;
    const C = layout.center;
    if (wx < C.x || wx > C.x + C.w || wy < C.y || wy > C.y + C.h) return null;
    const page = scene.pages[current];
    const sp = page.board.shellPad;
    const px = wx - sp, py = wy - sp;
    const linkNodeSet = new Set(graph[current].outgoing.map(l => l.node));
    let bestLinked = null;
    let bestAny = null;
    for (let i = 0; i < page.nodes.length; i++) {
      const n = page.nodes[i];
      if (n.visible === false || n.type === 'phone-shell') continue;
      if (px < n.x || px > n.x + n.w || py < n.y || py > n.y + n.h) continue;
      const area = n.w * n.h;
      if (linkNodeSet.has(i)) {
        if (!bestLinked || area < bestLinked.w * bestLinked.h) bestLinked = n;
      } else if (!bestAny || area < bestAny.w * bestAny.h) {
        bestAny = n;
      }
    }
    return bestLinked || bestAny;
  }

  function hitWire(sx, sy) {
    if (!wires.length) return null;
    const [wx, wy] = screenToWorld(sx, sy);
    const ctx = renderer.ctx;
    ctx.save();
    ctx.resetTransform();
    try {
      for (const pxWidth of [6, 12, 18]) {
        ctx.lineWidth = pxWidth / Math.max(0.08, cam.zoom);
        for (const w of wires) {
          if (w.hoverOnly && hoverBoardIdx !== w.pageIdx) continue;
          if (ctx.isPointInStroke(w.path, wx, wy)) return w;
        }
      }
      return null;
    } finally {
      ctx.restore();
    }
  }

  function onWheel(e) {
    e.preventDefault();
    const rect = renderer.canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    if (e.metaKey || e.ctrlKey) {
      zoomBy(Math.pow(0.995, e.deltaY), sx, sy);
    } else if (e.shiftKey) {
      panBy(-(e.deltaX || e.deltaY), 0);
    } else {
      panBy(-e.deltaX, -e.deltaY);
    }
  }

  function onMouseDown(e) {
    if (!isActive() || !layout || e.button === 2) return;
    const rect = renderer.canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    dragPan = {
      startClientX: e.clientX,
      startClientY: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
      moved: false,
      sx,
      sy,
      forcePan: e.button === 1 || state.spacePressed || state.tool === 'pan',
      detail: e.detail,
    };
    if (dragPan.forcePan) renderer.canvas.style.cursor = 'grabbing';
  }

  function onMouseMove(e) {
    if (!isActive() || !layout) return;
    if (dragPan) {
      const dist = Math.hypot(e.clientX - dragPan.startClientX, e.clientY - dragPan.startClientY);
      if (dragPan.forcePan || dist > 4) {
        dragPan.moved = true;
        panBy(e.clientX - dragPan.lastX, e.clientY - dragPan.lastY);
        dragPan.lastX = e.clientX;
        dragPan.lastY = e.clientY;
        renderer.canvas.style.cursor = 'grabbing';
      }
      return;
    }
    const rect = renderer.canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const [wx, wy] = screenToWorld(sx, sy);

    const b = hitBoard(wx, wy);
    const nextBoard = b ? b.pageIdx : null;
    const w = b ? null : hitWire(sx, sy);
    const n = (!b && !w) ? hitCenterNode(wx, wy) : null;
    const nextNode = n && graph[current].outgoing.some(l => l.node === scene.pages[current].nodes.indexOf(n)) ? n.id : null;

    if (nextBoard !== hoverBoardIdx || w !== hoverWire || nextNode !== hoverNodeId) {
      hoverBoardIdx = nextBoard;
      hoverWire = w;
      hoverNodeId = nextNode;
      redraw();
    }
    renderer.canvas.style.cursor = (b || w || nextNode) ? 'pointer' : (state.spacePressed ? 'grab' : 'default');
  }

  function onMouseUp(e) {
    if (!dragPan) return;
    const d = dragPan;
    dragPan = null;
    renderer.canvas.style.cursor = state.spacePressed ? 'grab' : 'default';
    if (d.moved || d.forcePan || !layout) return;

    const rect = renderer.canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const [wx, wy] = screenToWorld(sx, sy);

    // 1. Clicking any neighbor board shifts focus to that page (never mimics preview).
    const b = hitBoard(wx, wy);
    if (b) {
      if (!route.some(l => l.to === b.pageIdx || l.from === b.pageIdx)) route = [];
      go(b.pageIdx, []);
      return;
    }

    // 2. Clicking a node on the centered board selects it to filter wires & edit destinations.
    const node = hitCenterNode(wx, wy);
    if (node) {
      const hasLink = graph[current].outgoing.some(l => scene.pages[current].nodes[l.node]?.id === node.id);
      if (hasLink || state.selectedIds[0] !== node.id) {
        if (!hasLink && node.isScreenBg) return;
        select(current, [node.id]);
      }
      return;
    }

    // 3. Clicking a wire highlights its source control (or double-click focuses target page).
    const w = hitWire(sx, sy);
    if (w) {
      if (d.detail >= 2) {
        go(w.pageIdx, []);
      } else if (w.kind.startsWith('out-')) {
        select(current, [sourceNode(w.lead).id]);
      } else {
        go(w.pageIdx, [sourceNode(w.lead).id]);
      }
      return;
    }

    // 4. Clicking empty canvas clears selection.
    if (state.selectedIds.length) select(current, []);
  }

  function onMouseLeave() {
    if (hoverWire || hoverBoardIdx != null || hoverNodeId) {
      hoverWire = null;
      hoverBoardIdx = null;
      hoverNodeId = null;
      redraw();
    }
  }

  // Event wiring for toolbar & footer
  stage.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.hasAttribute('data-step')) {
      go(Number(b.dataset.step), []);
    } else if (b.hasAttribute('data-clear-route')) {
      route = [];
      updateFooterAndControls();
      redraw();
    }
  });
  homeBtn?.addEventListener('click', () => {
    route = [];
    go(0, []);
  });
  backBtn?.addEventListener('click', () => {
    const prev = history.pop();
    if (!prev) return;
    const idx = scene.pages.findIndex(p => p.id === prev.id);
    if (idx >= 0) go(idx, prev.ids || [], false);
  });
  groupBtn?.addEventListener('click', () => {
    grouped = !grouped;
    buildWires();
    updateFooterAndControls();
    redraw();
  });
  backsBtn?.addEventListener('click', () => {
    includeBackSources = !includeBackSources;
    didFitSceneKey = null;
    update();
  });
  targetSel?.addEventListener('change', () => {
    if (!targetSel.value) return;
    route = pathTo(Number(targetSel.value)) || [];
    targetSel.value = '';
    select(current, []);
  });

  function drawPill(ctx, text, x, y, stroke, bg, fg, align = 'center') {
    ctx.save();
    ctx.font = '600 11px -apple-system, "PingFang SC", sans-serif';
    const tw = ctx.measureText(text).width + 14;
    const px = align === 'left' ? x : align === 'right' ? x - tw : x - tw / 2;
    ctx.fillStyle = bg;
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(px, y - 10, tw, 20, 10);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = fg;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, px + tw / 2, y + 0.5);
    ctx.restore();
  }

  function paint(ctx, light) {
    if (!layout || !scene) {
      return { totalNodes: 0, visibleNodes: 0, culledNodes: 0, visibleBoards: 0, noodleCount: 0, focusedNoodleCount: 0, redlineCount: 0 };
    }
    const page = scene.pages[current];
    const family = state.selectedIds.length ? related(page, state.selectedIds) : null;
    const routeStep = route.find(l => l.from === current);
    const blue = light ? '#0769d6' : '#55aaff';
    const green = light ? '#16816c' : '#53cfac';
    const purple = light ? '#5b5ce6' : '#8b8dff';
    const ink = light ? '#1f2622' : '#f2f4f7';
    const ink2 = light ? '#5b6560' : '#9aa3ac';
    const pillBg = light ? 'rgba(255,255,255,0.96)' : 'rgba(28,31,36,0.94)';

    const matchedWireSet = new Set();
    const matchedBoardSet = new Set();
    for (const w of wires) {
      const hitSelected = family && w.kind.startsWith('out-') && w.members.some(m => family.has(sourceNode(m).id));
      const hitHover = (hoverWire === w)
        || (hoverBoardIdx != null && w.pageIdx === hoverBoardIdx)
        || (hoverNodeId && w.kind.startsWith('out-') && w.members.some(m => sourceNode(m).id === hoverNodeId));
      const hitRoute = routeStep && w.members.includes(routeStep);
      if (hitSelected || hitHover || hitRoute) {
        matchedWireSet.add(w);
        matchedBoardSet.add(w.pageIdx);
      }
    }
    const hasActiveFocus = !!family || !!hoverWire || hoverBoardIdx != null || !!hoverNodeId || !!routeStep;

    const toScreen = (b) => ({
      x: b.x * cam.zoom + cam.panX,
      y: b.y * cam.zoom + cam.panY,
      w: b.w * cam.zoom,
      h: b.h * cam.zoom,
      scale: b.scale * cam.zoom,
    });

    // 1. Draw neighbor boards first (screen-space tiles via drawTraceBoard)
    for (const b of layout.boards) {
      if (b.role === 'center') continue;
      const dest = toScreen(b);
      const nbPage = scene.pages[b.pageIdx];
      renderer.drawTraceBoard(b.pageIdx, nbPage.board, dest);
      const isHovered = hoverBoardIdx === b.pageIdx;
      const isMatched = matchedBoardSet.has(b.pageIdx);
      const dim = hasActiveFocus && !isMatched && !isHovered;

      ctx.save();
      if (dim) {
        ctx.fillStyle = light ? 'rgba(243,244,242,0.48)' : 'rgba(24,26,28,0.5)';
        ctx.beginPath();
        ctx.roundRect(dest.x, dest.y, dest.w, dest.h, Math.max(4, nbPage.board.outerRadius * dest.scale));
        ctx.fill();
      }
      ctx.strokeStyle = isHovered || isMatched
        ? (b.role === 'left' ? green : b.role === 'bottom' ? purple : blue)
        : (light ? 'rgba(0,0,0,0.12)' : 'rgba(255,255,255,0.12)');
      ctx.lineWidth = isHovered ? 2.4 : isMatched ? 1.8 : 1;
      ctx.beginPath();
      ctx.roundRect(dest.x, dest.y, dest.w, dest.h, Math.max(4, nbPage.board.outerRadius * dest.scale));
      ctx.stroke();
      ctx.restore();
    }

    // 2. Draw center board on top with crisp focus border
    const centerDest = toScreen(layout.center);
    renderer.drawTraceBoard(current, page.board, centerDest);
    ctx.save();
    ctx.strokeStyle = blue;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(centerDest.x - 1, centerDest.y - 1, centerDest.w + 2, centerDest.h + 2, Math.max(6, page.board.outerRadius * centerDest.scale));
    ctx.stroke();
    ctx.restore();

    // 3. Draw world-space wires & trigger control highlights
    const z = cam.zoom;
    ctx.save();
    ctx.translate(cam.panX, cam.panY);
    ctx.scale(z, z);

    // Subtle hint outlines on all interactive outgoing nodes of the centered page
    const seenOutNode = new Set();
    for (const l of graph[current].outgoing) {
      if (seenOutNode.has(l.node)) continue;
      seenOutNode.add(l.node);
      const n = page.nodes[l.node];
      const r = nodeWorldRect(layout.center, page, n);
      const isSelected = state.selectedIds.includes(n.id) || (family && family.has(n.id));
      const isHoveredNode = hoverNodeId === n.id || [...matchedWireSet].some(w => w.kind.startsWith('out-') && w.members.some(m => m.node === l.node));
      ctx.strokeStyle = isSelected || isHoveredNode ? blue : (light ? 'rgba(7,105,214,0.28)' : 'rgba(85,170,255,0.3)');
      ctx.fillStyle = isSelected || isHoveredNode ? 'rgba(10,132,255,0.16)' : 'rgba(10,132,255,0.03)';
      ctx.lineWidth = (isSelected || isHoveredNode ? 2.2 : 1) / z;
      ctx.beginPath();
      ctx.roundRect(r.x, r.y, r.w, r.h, 4 / z);
      ctx.fill();
      ctx.stroke();
    }

    // Selected non-interactive node outline on center board
    for (const id of state.selectedIds) {
      const n = page.nodes.find(x => x.id === id);
      if (!n) continue;
      const ni = page.nodes.indexOf(n);
      if (seenOutNode.has(ni)) continue;
      const r = nodeWorldRect(layout.center, page, n);
      ctx.strokeStyle = blue;
      ctx.lineWidth = 2 / z;
      ctx.strokeRect(r.x, r.y, r.w, r.h);
    }

    // Wires
    let paintedWires = 0;
    const drawWire = (w, isHot) => {
      if (w.hoverOnly && hoverBoardIdx !== w.pageIdx) return;
      paintedWires++;
      const color = w.kind === 'in' || w.kind === 'bi-return'
        ? green
        : w.kind === 'out-tab' ? purple : blue;
      const alpha = isHot ? 1 : hasActiveFocus ? 0.14 : (w.dashed ? 0.58 : 0.72);
      const pxStroke = isHot ? 2.8 : 1.75;
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = Math.max(1.0, Math.min(3.4, pxStroke)) / z;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      if (w.dashed) ctx.setLineDash([6 / z, 4 / z]);
      ctx.stroke(w.path);
      ctx.setLineDash([]);

      // Start dot
      const dotR = (isHot ? 4.4 : 3.1) / z;
      ctx.beginPath();
      ctx.arc(w.x1, w.y1, dotR, 0, Math.PI * 2);
      ctx.fill();

      // Arrowhead at end
      const al = (isHot ? 9.5 : 7.5) / z;
      const aw = (isHot ? 4.6 : 3.6) / z;
      const tx = w.x2, ty = w.y2;
      const ux = w.ax, uy = w.ay;
      const px = -uy, py = ux;
      ctx.beginPath();
      ctx.moveTo(tx, ty);
      ctx.lineTo(tx + ux * al + px * aw, ty + uy * al + py * aw);
      ctx.lineTo(tx + ux * al - px * aw, ty + uy * al - py * aw);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    };

    for (const w of wires) if (!matchedWireSet.has(w)) drawWire(w, false);
    for (const w of wires) if (matchedWireSet.has(w)) drawWire(w, true);
    ctx.restore();

    // 4. Screen-space crisp labels (section titles, board titles, wire pills)
    const sectionHeader = (boards, text, dotColor) => {
      if (!boards.length) return;
      const minX = Math.min(...boards.map(b => b.x));
      const minY = Math.min(...boards.map(b => b.y));
      const sx = minX * cam.zoom + cam.panX;
      const sy = minY * cam.zoom + cam.panY - 40;
      ctx.save();
      ctx.fillStyle = dotColor;
      ctx.beginPath();
      ctx.arc(sx + 4, sy, 3.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.font = '600 12px -apple-system, "PingFang SC", sans-serif';
      ctx.fillStyle = ink2;
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      ctx.fillText(text, sx + 13, sy + 0.5);
      ctx.restore();
    };
    sectionHeader(layout.groups.left, `来源 · ${layout.groups.left.length}`, green);
    sectionHeader(layout.groups.right, `去向 · ${layout.groups.right.length}`, blue);
    if (layout.groups.bottom.length) {
      const bMinX = Math.min(...layout.groups.bottom.map(b => b.x));
      const bMaxX = Math.max(...layout.groups.bottom.map(b => b.x + b.w));
      const bMaxY = Math.max(...layout.groups.bottom.map(b => b.y + b.h));
      const label = `导航切换 · ${layout.groups.bottom.length}`;
      const cx = ((bMinX + bMaxX) / 2) * cam.zoom + cam.panX;
      const sy = bMaxY * cam.zoom + cam.panY + 38;
      ctx.save();
      ctx.font = '600 12px -apple-system, "PingFang SC", sans-serif';
      const tw = ctx.measureText(label).width;
      ctx.fillStyle = purple;
      ctx.beginPath();
      ctx.arc(cx - tw / 2 - 8, sy, 3.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = ink2;
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'center';
      ctx.fillText(label, cx, sy + 0.5);
      ctx.restore();
    }

    // Board titles (bottom boards place title below so incoming vertical wires stay unobstructed)
    const canvasHalo = light ? 'rgba(243,244,242,0.9)' : 'rgba(24,26,28,0.9)';
    const fitText = (text, maxW) => {
      if (ctx.measureText(text).width <= maxW) return text;
      let label = text;
      while (label.length > 3 && ctx.measureText(label + '…').width > maxW) label = label.slice(0, -1);
      return label + '…';
    };
    for (const b of layout.boards) {
      const dest = toScreen(b);
      const isCenter = b.role === 'center';
      const isBottom = b.role === 'bottom';
      const isHovered = hoverBoardIdx === b.pageIdx;
      const titleText = `${pad(b.pageIdx)} ${display(b.pageIdx)}${b.item?.bidirectional ? ' ⇄' : ''}`;
      const pillText = isCenter ? '当前聚焦' : isHovered ? '点击聚焦 ↗' : '';
      const pillColor = isCenter ? blue : b.role === 'left' ? green : isBottom ? purple : blue;

      ctx.save();
      let pillW = 0;
      if (pillText) {
        ctx.font = '600 11px -apple-system, "PingFang SC", sans-serif';
        pillW = ctx.measureText(pillText).width + 14;
      }
      ctx.font = `${isCenter ? '650 13px' : '560 11.5px'} -apple-system, "PingFang SC", sans-serif`;
      const stackPill = pillText && !isBottom && dest.w < pillW + 76;
      const maxTitleW = Math.max(48, dest.w - (!stackPill && pillText && !isBottom ? pillW + 10 : 4));
      const label = fitText(titleText, maxTitleW);
      const textW = ctx.measureText(label).width;

      if (isBottom) {
        const ty = dest.y + dest.h + 15;
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'center';
        ctx.fillStyle = isHovered ? ink : ink2;
        ctx.fillText(label, dest.x + dest.w / 2, ty);
        if (pillText) {
          drawPill(ctx, pillText, dest.x + dest.w / 2, dest.y + dest.h + 34, pillColor, pillBg, pillColor, 'center');
        }
      } else {
        const tx = dest.x + 2;
        const ty = dest.y - 7;
        ctx.fillStyle = canvasHalo;
        ctx.beginPath();
        ctx.roundRect(tx - 3, ty - 14, textW + 6, 17, 4);
        ctx.fill();
        ctx.fillStyle = isCenter || isHovered ? ink : ink2;
        ctx.textBaseline = 'bottom';
        ctx.textAlign = 'left';
        ctx.fillText(label, tx, ty);
        if (pillText) {
          const pBg = isCenter ? (light ? 'rgba(7,105,214,0.12)' : 'rgba(85,170,255,0.2)') : pillBg;
          if (stackPill) {
            drawPill(ctx, pillText, dest.x + dest.w / 2, dest.y - 34, pillColor, pBg, pillColor, 'center');
          } else {
            drawPill(ctx, pillText, dest.x + dest.w, dest.y - 16, pillColor, pBg, pillColor, 'right');
          }
        }
      }
      ctx.restore();
    }

    // Wire trigger pills for focused / hovered / route wires (cap at 6 to keep uncluttered)
    let pillCount = 0;
    for (const w of matchedWireSet) {
      if (w.hoverOnly && hoverBoardIdx !== w.pageIdx) continue;
      if (pillCount >= 6) break;
      pillCount++;
      const px = w.labelPt[0] * cam.zoom + cam.panX;
      const py = w.labelPt[1] * cam.zoom + cam.panY;
      const color = w.kind === 'in' || w.kind === 'bi-return'
        ? green
        : w.kind === 'out-tab' ? purple : blue;
      drawPill(ctx, w.label, px, py, color, pillBg, color, 'center');
    }

    const totalNodes = layout.boards.reduce((s, b) => s + scene.pages[b.pageIdx].nodes.length, 0);
    const visibleNodes = layout.boards.reduce((s, b) => s + scene.pages[b.pageIdx].nodes.filter(n => n.visible !== false).length, 0);
    return {
      totalNodes,
      visibleNodes,
      culledNodes: Math.max(0, totalNodes - visibleNodes),
      visibleBoards: layout.boards.length,
      noodleCount: paintedWires,
      focusedNoodleCount: matchedWireSet.size || paintedWires,
      redlineCount: 0,
      traceIncoming: graph[current].incoming.length,
      traceOutgoing: graph[current].outgoing.length,
    };
  }

  function renderPages(container, q) {
    if (navScene !== scene || navQuery !== q || !container.querySelector('.flow-pages')) {
      const items = scene.pages.map((p, i) => {
        if (q && ![name(i), pad(i)].join(' ').toLowerCase().includes(q)) return '';
        const item = graph[i];
        return `<button data-sel-page="${i}" title="${esc(name(i))} · 来源 ${item.incoming.length} · 去向 ${item.outgoing.length}">
          <span class="mono">${pad(i)}</span><b>${esc(display(i))}</b>
          <span class="flow-from">${item.incoming.length}</span><span class="flow-to">${item.outgoing.length}</span></button>`;
      });
      container.innerHTML = `<div class="flow-pages">
        <header><span>页面 · ${scene.pages.length}</span><span>入</span><span>出</span></header>
        ${items.join('') || '<div class="sec-hdr">没有匹配的页面</div>'}</div>`;
      container.querySelector('.flow-pages').onclick = e => {
        const btn = e.target.closest('[data-sel-page]');
        if (btn) {
          route = [];
          go(+btn.dataset.selPage, []);
        }
      };
      navActive = null;
      navScene = scene;
      navQuery = q;
    }
    if (navActive !== current) {
      container.querySelector('.page-active')?.classList.remove('page-active');
      const button = container.querySelector(`[data-sel-page="${current}"]`);
      button?.classList.add('page-active');
      if (button) requestAnimationFrame(() => {
        if (button.isConnected && button.classList.contains('page-active')) button.scrollIntoView({ block: 'nearest' });
      });
      navActive = current;
    }
  }

  const trace = {
    update,
    paint,
    renderPages,
    invalidate() {
      scene = null;
      didFitSceneKey = null;
      if (isActive()) update();
    },
    getCamera: () => ({ ...cam }),
    getLayout: () => layout,
    getCurrent: () => current,
    getWires: () => wires,
    fitView,
    fitCenter,
    zoomBy,
    zoomTo,
    panBy,
    onWheel,
    onMouseDown,
    onMouseMove,
    onMouseUp,
    onMouseLeave,
  };
  return trace;
}
