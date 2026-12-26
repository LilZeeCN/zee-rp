use crate::scene::PageScene;
use std::collections::{HashMap, HashSet, VecDeque};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum EdgeKind {
    PrimaryFlow,
    GlobalNav,
    BackNav,
}

#[derive(Debug, serde::Serialize)]
pub struct PrototypeLink {
    pub from: usize,
    pub to: usize,
    pub node: usize,
    pub event: String,
    pub branch: Option<usize>,
    pub action: usize,
    pub kind: &'static str,
}

pub fn prototype_links(pages: &[PageScene]) -> Vec<PrototypeLink> {
    let by_id: HashMap<_, _> = pages.iter().enumerate().map(|(i, p)| (p.id.as_str(), i)).collect();
    let mut links = Vec::new();
    for (from, page) in pages.iter().enumerate() {
        for (node, n) in page.nodes.iter().enumerate() {
            if !n.visible || n.on.is_none() { continue; }
            n.visit_links(|event, branch, action, target| {
                let Some(&to) = by_id.get(target) else { return };
                if from != to {
                    links.push(PrototypeLink {
                        from, to, node, event: event.to_string(), branch, action,
                        kind: n.classify_link_edge(&page.board),
                    });
                }
            });
        }
    }
    links
}

/// Swimlane-clustered Sugiyama flow layout for Prototype Noodles mode.
///
/// Goals:
/// 1. Pull pages connected by real forward user flows (`PrimaryFlow`) close together
///    into left-to-right swimlanes anchored by global navigation hubs (bottom tabs / entry page).
/// 2. Pull sub-pages that only have a back-button edge into their parent's swimlane.
/// 3. Separate mobile (`<=640px`) and wide web/admin (`>640px`) bands cleanly.
/// 4. Minimize edge crossings inside each swimlane via 8 alternating Sugiyama barycenter sweeps.
/// 5. Wrap tall depth columns into balanced sub-columns (`<= 4` rows/subcolumn) with generous
///    gutters (`gap_x = 180/220`, `gap_y = 110`, `swimlane_gap_y = 220`) and zero AABB overlaps.
pub fn layout_prototype_flow(pages: &[PageScene]) -> Vec<(f32, f32)> {
    layout_links(pages, &prototype_links(pages))
}

pub(crate) fn layout_links(pages: &[PageScene], links: &[PrototypeLink]) -> Vec<(f32, f32)> {
    let n = pages.len();
    let mut edge_kind = HashMap::new();
    let mut global_nav_in = vec![HashSet::new(); n];
    for link in links {
        let kind = match link.kind {
            "tab" => {
                global_nav_in[link.to].insert(link.from);
                EdgeKind::GlobalNav
            }
            "back" => EdgeKind::BackNav,
            _ => EdgeKind::PrimaryFlow,
        };
        let slot = edge_kind.entry((link.from, link.to)).or_insert(kind);
        if kind == EdgeKind::PrimaryFlow || *slot == EdgeKind::BackNav {
            *slot = kind;
        }
    }

    // Build adjacency lists
    let mut primary_out: Vec<Vec<usize>> = vec![Vec::new(); n];
    let mut primary_in: Vec<Vec<usize>> = vec![Vec::new(); n];
    let mut inferred_out: Vec<Vec<usize>> = vec![Vec::new(); n];
    let mut all_undir: Vec<HashSet<usize>> = vec![HashSet::new(); n];
    let mut primary_edge_set: HashSet<(usize, usize)> = HashSet::new();

    for (&(u, v), &k) in &edge_kind {
        all_undir[u].insert(v);
        all_undir[v].insert(u);
        if k == EdgeKind::PrimaryFlow {
            primary_out[u].push(v);
            primary_in[v].push(u);
            primary_edge_set.insert((u, v));
        }
    }

    // Back-button inference: if u --back--> v and no primary flow connects u and v, infer v -> u
    for (&(u, v), &k) in &edge_kind {
        if k == EdgeKind::BackNav
            && !primary_edge_set.contains(&(v, u))
            && !primary_edge_set.contains(&(u, v))
        {
            if !inferred_out[v].contains(&u) {
                inferred_out[v].push(u);
            }
        }
    }
    for adj in &mut primary_out {
        adj.sort_unstable();
    }
    for adj in &mut primary_in {
        adj.sort_unstable();
    }
    for adj in &mut inferred_out {
        adj.sort_unstable();
    }

    // 2. Partition into mobile (<=640) and wide (>640) bands
    let mut mobile_idx = Vec::new();
    let mut wide_idx = Vec::new();
    for (i, p) in pages.iter().enumerate() {
        if p.board.total_w > 640.0 {
            wide_idx.push(i);
        } else {
            mobile_idx.push(i);
        }
    }

    let mut positions = vec![(0.0f32, 0.0f32); n];
    let mut cur_y = 60.0f32;
    let band_gap_y = 260.0f32;

    if !mobile_idx.is_empty() {
        let bottom = layout_band(
            &mobile_idx,
            pages,
            &primary_out,
            &primary_in,
            &inferred_out,
            &global_nav_in,
            &all_undir,
            &edge_kind,
            cur_y,
            180.0,
            110.0,
            220.0,
            4,
            &mut positions,
        );
        cur_y = bottom + band_gap_y;
    }

    if !wide_idx.is_empty() {
        let _bottom = layout_band(
            &wide_idx,
            pages,
            &primary_out,
            &primary_in,
            &inferred_out,
            &global_nav_in,
            &all_undir,
            &edge_kind,
            cur_y,
            220.0,
            140.0,
            220.0,
            3,
            &mut positions,
        );
    }

    positions
}

#[allow(clippy::too_many_arguments)]
fn layout_band(
    band: &[usize],
    pages: &[PageScene],
    primary_out: &[Vec<usize>],
    primary_in: &[Vec<usize>],
    inferred_out: &[Vec<usize>],
    global_nav_in: &[HashSet<usize>],
    all_undir: &[HashSet<usize>],
    edge_kind: &HashMap<(usize, usize), EdgeKind>,
    start_y: f32,
    gap_x: f32,
    gap_y: f32,
    swimlane_gap_y: f32,
    max_rows_per_subcol: usize,
    positions: &mut [(f32, f32)],
) -> f32 {
    if band.is_empty() {
        return start_y;
    }
    let band_set: HashSet<usize> = band.iter().copied().collect();
    let start_x = 80.0f32;

    // Small tightly-coupled bands (e.g. 6 Web Admin boards) -> clean compact grid ordered by degree
    if band.len() <= 8 {
        let mut sorted = band.to_vec();
        sorted.sort_by(|&a, &b| {
            let deg_a = primary_out[a].iter().filter(|x| band_set.contains(x)).count()
                + primary_in[a].iter().filter(|x| band_set.contains(x)).count();
            let deg_b = primary_out[b].iter().filter(|x| band_set.contains(x)).count()
                + primary_in[b].iter().filter(|x| band_set.contains(x)).count();
            deg_b.cmp(&deg_a).then_with(|| a.cmp(&b))
        });
        let cols = if sorted.len() <= 3 { sorted.len() } else { 3 };
        let max_w = band
            .iter()
            .map(|&i| pages[i].board.total_w.max(100.0))
            .fold(100.0f32, f32::max);
        let max_h = band
            .iter()
            .map(|&i| pages[i].board.total_h.max(100.0))
            .fold(100.0f32, f32::max);
        let mut max_bottom = start_y;
        for (slot, &pi) in sorted.iter().enumerate() {
            let col = slot % cols;
            let row = slot / cols;
            let x = start_x + col as f32 * (max_w + gap_x);
            let y = start_y + row as f32 * (max_h + gap_y);
            positions[pi] = (x, y);
            max_bottom = max_bottom.max(y + pages[pi].board.total_h);
        }
        return max_bottom;
    }

    // 1. Hub / Swimlane Root discovery
    let mut hubs: Vec<usize> = Vec::new();
    let mut hub_set: HashSet<usize> = HashSet::new();

    // Global nav targets (e.g., bottom tab roots) with >= 2 distinct global-nav sources in band
    for &i in band {
        let nav_sources = global_nav_in[i].iter().filter(|s| band_set.contains(s)).count();
        if nav_sources >= 2 && hub_set.insert(i) {
            hubs.push(i);
        }
    }
    // Always include band's first page as a root if not already present
    if let Some(&first) = band.first() {
        if hub_set.insert(first) {
            hubs.push(first);
        }
    }
    // Add strong entry hubs: high outgoing flow (>= 3) with zero primary incoming from band
    let mut entry_candidates: Vec<(usize, usize)> = band
        .iter()
        .copied()
        .filter(|&i| !hub_set.contains(&i))
        .filter_map(|i| {
            let p_in = primary_in[i].iter().filter(|x| band_set.contains(x)).count();
            let out_score = primary_out[i].iter().filter(|x| band_set.contains(x)).count()
                + inferred_out[i].iter().filter(|x| band_set.contains(x)).count();
            if p_in == 0 && out_score >= 3 {
                Some((i, out_score))
            } else {
                None
            }
        })
        .collect();
    entry_candidates.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    for (i, _) in entry_candidates {
        if hubs.len() >= 8 {
            break;
        }
        if hub_set.insert(i) {
            hubs.push(i);
        }
    }
    hubs.sort_unstable();
    if hubs.len() > 8 {
        // Keep highest-degree hubs (always preserving band[0])
        let first = band[0];
        hubs.sort_by(|&a, &b| {
            let a_first = a == first;
            let b_first = b == first;
            b_first
                .cmp(&a_first)
                .then_with(|| global_nav_in[b].len().cmp(&global_nav_in[a].len()))
                .then_with(|| {
                    (primary_out[b].len() + inferred_out[b].len())
                        .cmp(&(primary_out[a].len() + inferred_out[a].len()))
                })
                .then_with(|| a.cmp(&b))
        });
        hubs.truncate(8);
        hubs.sort_unstable();
    }

    // 2. Multi-source BFS assignment (lane_id, depth)
    let mut lane_of: HashMap<usize, usize> = HashMap::new();
    let mut depth_of: HashMap<usize, usize> = HashMap::new();
    let mut q_primary: VecDeque<(usize, usize, usize)> = VecDeque::new();
    let mut q_inferred: VecDeque<(usize, usize, usize)> = VecDeque::new();

    for (lane_id, &hub) in hubs.iter().enumerate() {
        lane_of.insert(hub, lane_id);
        depth_of.insert(hub, 0);
        q_primary.push_back((hub, lane_id, 0));
    }

    while !q_primary.is_empty() || !q_inferred.is_empty() {
        let (u, lane, depth) = if let Some(item) = q_primary.pop_front() {
            item
        } else {
            q_inferred.pop_front().unwrap()
        };
        for &v in &primary_out[u] {
            if band_set.contains(&v) && !lane_of.contains_key(&v) {
                lane_of.insert(v, lane);
                depth_of.insert(v, depth + 1);
                q_primary.push_back((v, lane, depth + 1));
            }
        }
        for &v in &inferred_out[u] {
            if band_set.contains(&v) && !lane_of.contains_key(&v) {
                lane_of.insert(v, lane);
                depth_of.insert(v, depth + 1);
                q_inferred.push_back((v, lane, depth + 1));
            }
        }
    }

    // Attach remaining unassigned nodes to any neighboring swimlane, else a trailing orphan lane
    let mut orphans: Vec<usize> = band
        .iter()
        .copied()
        .filter(|i| !lane_of.contains_key(i))
        .collect();
    for _pass in 0..4 {
        let mut next_orphans = Vec::new();
        let mut progressed = false;
        for u in orphans {
            let mut votes: HashMap<usize, (usize, usize)> = HashMap::new();
            for &v in &all_undir[u] {
                if let (Some(&l), Some(&d)) = (lane_of.get(&v), depth_of.get(&v)) {
                    let entry = votes.entry(l).or_insert((0, d));
                    entry.0 += 1;
                    entry.1 = entry.1.min(d);
                }
            }
            if let Some((&best_lane, &(_, best_d))) = votes
                .iter()
                .max_by(|a, b| a.1 .0.cmp(&b.1 .0).then_with(|| b.0.cmp(a.0)))
            {
                lane_of.insert(u, best_lane);
                depth_of.insert(u, best_d + 1);
                progressed = true;
            } else {
                next_orphans.push(u);
            }
        }
        orphans = next_orphans;
        if !progressed || orphans.is_empty() {
            break;
        }
    }

    let mut lane_count = hubs.len();
    if !orphans.is_empty() {
        let extra_lane = lane_count;
        lane_count += 1;
        for (idx, u) in orphans.into_iter().enumerate() {
            lane_of.insert(u, extra_lane);
            depth_of.insert(u, idx / max_rows_per_subcol.max(1));
        }
    }

    // 3. Swimlane affinity ordering (start with lane containing band[0])
    let mut lane_members: Vec<Vec<usize>> = vec![Vec::new(); lane_count];
    for &i in band {
        if let Some(&l) = lane_of.get(&i) {
            lane_members[l].push(i);
        }
    }
    let mut cross_weight: Vec<Vec<usize>> = vec![vec![0; lane_count]; lane_count];
    for (&(u, v), &k) in edge_kind {
        if let (Some(&lu), Some(&lv)) = (lane_of.get(&u), lane_of.get(&v)) {
            if lu != lv {
                let w = if k == EdgeKind::PrimaryFlow { 3 } else { 1 };
                cross_weight[lu][lv] += w;
                cross_weight[lv][lu] += w;
            }
        }
    }

    let mut lane_order: Vec<usize> = Vec::with_capacity(lane_count);
    let mut placed_lanes: HashSet<usize> = HashSet::new();
    if let Some(&first_lane) = lane_of.get(&band[0]) {
        lane_order.push(first_lane);
        placed_lanes.insert(first_lane);
    }
    while lane_order.len() < lane_count {
        let next = (0..lane_count)
            .filter(|l| !placed_lanes.contains(l) && !lane_members[*l].is_empty())
            .max_by(|&a, &b| {
                let score_a: usize = lane_order.iter().map(|&p| cross_weight[a][p]).sum();
                let score_b: usize = lane_order.iter().map(|&p| cross_weight[b][p]).sum();
                let min_a = lane_members[a].iter().copied().min().unwrap_or(usize::MAX);
                let min_b = lane_members[b].iter().copied().min().unwrap_or(usize::MAX);
                score_a.cmp(&score_b).then_with(|| min_b.cmp(&min_a))
            });
        match next {
            Some(l) => {
                lane_order.push(l);
                placed_lanes.insert(l);
            }
            None => break,
        }
    }

    // 4. Sugiyama barycenter crossing minimization + compact multi-subcolumn placement
    let mut cur_y = start_y;
    let mut max_bottom = start_y;

    // Pack entire lanes on shelves. Stacking a dozen independent hubs vertically
    // made the fit-all zoom proportional to 1 / hubs even on a wide monitor.
    let area: f32 = band.iter().map(|&i| {
        (pages[i].board.total_w + gap_x) * (pages[i].board.total_h + gap_y)
    }).sum();
    let shelf_width = (area * 1.65).sqrt();
    let mut shelf_x = start_x;
    for lane_id in lane_order {
        let members = &lane_members[lane_id];
        if members.is_empty() {
            continue;
        }
        let max_d = members
            .iter()
            .filter_map(|i| depth_of.get(i).copied())
            .max()
            .unwrap_or(0);
        let mut columns: Vec<Vec<usize>> = vec![Vec::new(); max_d + 1];
        for &i in members {
            let d = depth_of.get(&i).copied().unwrap_or(0);
            columns[d].push(i);
        }
        for col in &mut columns {
            col.sort_unstable();
        }

        // 8 alternating forward/backward barycenter sweeps
        if columns.len() > 1 {
            let mut pos_in_col: HashMap<usize, f32> = HashMap::new();
            let sync_pos = |cols: &[Vec<usize>], map: &mut HashMap<usize, f32>| {
                map.clear();
                for col in cols {
                    let denom = col.len().max(1) as f32;
                    for (idx, &node) in col.iter().enumerate() {
                        map.insert(node, (idx as f32 + 0.5) / denom);
                    }
                }
            };
            sync_pos(&columns, &mut pos_in_col);
            let members_set: HashSet<usize> = members.iter().copied().collect();
            for sweep in 0..8 {
                if sweep % 2 == 0 {
                    for d in 1..columns.len() {
                        let prev_set: HashSet<usize> = columns[d - 1].iter().copied().collect();
                        columns[d].sort_by(|&a, &b| {
                            let ba = barycenter(a, &prev_set, &members_set, all_undir, &pos_in_col);
                            let bb = barycenter(b, &prev_set, &members_set, all_undir, &pos_in_col);
                            ba.partial_cmp(&bb)
                                .unwrap_or(std::cmp::Ordering::Equal)
                                .then_with(|| a.cmp(&b))
                        });
                        sync_pos(&columns, &mut pos_in_col);
                    }
                } else {
                    for d in (0..columns.len() - 1).rev() {
                        let next_set: HashSet<usize> = columns[d + 1].iter().copied().collect();
                        columns[d].sort_by(|&a, &b| {
                            let ba = barycenter(a, &next_set, &members_set, all_undir, &pos_in_col);
                            let bb = barycenter(b, &next_set, &members_set, all_undir, &pos_in_col);
                            ba.partial_cmp(&bb)
                                .unwrap_or(std::cmp::Ordering::Equal)
                                .then_with(|| a.cmp(&b))
                        });
                        sync_pos(&columns, &mut pos_in_col);
                    }
                }
            }
        }

        // Split oversized depth columns (> max_rows_per_subcol) into balanced sub-columns
        let mut visual_cols: Vec<Vec<usize>> = Vec::new();
        for col in columns {
            if col.is_empty() {
                continue;
            }
            if col.len() <= max_rows_per_subcol {
                visual_cols.push(col);
            } else {
                let sub_cols = (col.len() + max_rows_per_subcol - 1) / max_rows_per_subcol;
                let per_col = (col.len() + sub_cols - 1) / sub_cols;
                for chunk in col.chunks(per_col) {
                    visual_cols.push(chunk.to_vec());
                }
            }
        }

        // Measure swimlane height & assign absolute non-overlapping coordinates
        let col_heights: Vec<f32> = visual_cols
            .iter()
            .map(|col| {
                let sum_h: f32 = col.iter().map(|&i| pages[i].board.total_h.max(100.0)).sum();
                sum_h + gap_y * col.len().saturating_sub(1) as f32
            })
            .collect();
        let lane_h = col_heights.iter().copied().fold(0.0f32, f32::max);

        let lane_w: f32 = visual_cols.iter().map(|col| {
            col.iter().map(|&i| pages[i].board.total_w.max(100.0)).fold(0.0, f32::max) + gap_x
        }).sum();
        if shelf_x > start_x && shelf_x + lane_w - gap_x > start_x + shelf_width {
            shelf_x = start_x;
            cur_y = max_bottom + swimlane_gap_y;
        }
        let mut cur_x = shelf_x;
        for (ci, col) in visual_cols.iter().enumerate() {
            let col_w = col
                .iter()
                .map(|&i| pages[i].board.total_w.max(100.0))
                .fold(100.0f32, f32::max);
            let mut ry = cur_y + (lane_h - col_heights[ci]) * 0.5;
            for &pi in col {
                positions[pi] = (cur_x, ry);
                let bh = pages[pi].board.total_h.max(100.0);
                max_bottom = max_bottom.max(ry + bh);
                ry += bh + gap_y;
            }
            cur_x += col_w + gap_x;
        }
        shelf_x = cur_x + gap_x * 0.5;
    }

    max_bottom
}

fn barycenter(
    node: usize,
    adj_col: &HashSet<usize>,
    _lane_set: &HashSet<usize>,
    all_undir: &[HashSet<usize>],
    pos_in_col: &HashMap<usize, f32>,
) -> f32 {
    let mut sum = 0.0f32;
    let mut cnt = 0usize;
    for &nb in &all_undir[node] {
        if adj_col.contains(&nb) {
            if let Some(&p) = pos_in_col.get(&nb) {
                sum += p;
                cnt += 1;
            }
        }
    }
    if cnt > 0 {
        sum / cnt as f32
    } else {
        pos_in_col.get(&node).copied().unwrap_or(0.5)
    }
}
