use std::time::Instant;
use zee_canvas_core::{
    audit_page, compute_auto_layout, parse_color, Board, Engine, LayoutInput, LayoutItem,
    NodePatch, PageScene, Scene, SceneNode,
};

fn make_synthetic_scene(pages: usize, nodes_per_page: usize) -> Scene {
    let mut out_pages = Vec::with_capacity(pages);
    for p in 0..pages {
        let mut nodes = Vec::with_capacity(nodes_per_page);
        for i in 0..nodes_per_page {
            let col = i % 25;
            let row = i / 25;
            nodes.push(SceneNode {
                id: format!("n_{}_{}", p, i),
                scoped_id: format!("p{}/n_{}_{}", p, p, i),
                page_id: format!("p{}", p),
                parent_id: Some(format!("root_{}", p)),
                parent_scoped_id: Some(format!("p{}/root_{}", p, p)),
                node_type: if i % 3 == 0 {
                    "label".into()
                } else {
                    "box".into()
                },
                x: 20.0 + col as f32 * 60.0,
                y: 20.0 + row as f32 * 40.0,
                w: 52.0,
                h: 32.0,
                fill: Some(if i % 2 == 0 { "#FFFFFF" } else { "#1C3328" }.into()),
                color: Some("#1E2A24".into()),
                text: if i % 3 == 0 {
                    Some("节点".into())
                } else {
                    None
                },
                font_size: Some(13.0),
                depth: 2,
                render_order: i as i32,
                visible: true,
                ..SceneNode::default()
            });
        }
        out_pages.push(PageScene {
            id: format!("p{}", p),
            name: format!("Page {}", p),
            board: Board {
                screen_w: 1600.0,
                screen_h: 2000.0,
                total_w: 1600.0,
                total_h: 2000.0,
                ..Board::default()
            },
            nodes,
            ..PageScene::default()
        });
    }
    Scene {
        document_id: "bench".into(),
        revision: 1,
        pages: out_pages,
        ..Scene::default()
    }
}

#[test]
fn ten_thousand_node_rtree_perf() {
    let scene = make_synthetic_scene(10, 1000);
    let mut engine = Engine::new();
    engine.set_viewport(1440.0, 1050.0, 2.0);
    let t0 = Instant::now();
    engine.load_scene(scene);
    let load_ms = t0.elapsed().as_secs_f64() * 1000.0;

    engine.fit_page(0, 240.0, 40.0, 260.0, 40.0);

    let t_hit = Instant::now();
    for i in 0..200 {
        let sx = 400.0 + (i % 20) as f32 * 20.0;
        let sy = 200.0 + (i / 20) as f32 * 20.0;
        let _ = engine.hit_test_screen(sx, sy, true);
    }
    let hit_avg_ms = (t_hit.elapsed().as_secs_f64() * 1000.0) / 200.0;

    let t_frame = Instant::now();
    let floats = engine.build_frame(0);
    let frame_ms = t_frame.elapsed().as_secs_f64() * 1000.0;

    let t_snap = Instant::now();
    let _snap = engine.snap_drag(0, &["n_0_5".into()], 3.0, 2.0, 6.0);
    let snap_ms = t_snap.elapsed().as_secs_f64() * 1000.0;

    eprintln!(
        "[bench 10k nodes] load={:.2}ms hit_avg={:.4}ms frame={:.2}ms snap={:.4}ms floats={} visible={} culled={}",
        load_ms, hit_avg_ms, frame_ms, snap_ms, floats, engine.frame_stats.visible_nodes, engine.frame_stats.culled_nodes
    );

    assert!(floats > 0);
    assert!(engine.frame_stats.culled_nodes > 5000, "offscreen boards must be culled");
    assert!(hit_avg_ms < 0.5, "hit_test avg must be < 0.5ms, got {:.4}ms", hit_avg_ms);
    assert!(snap_ms < 2.0, "snap must be < 2ms, got {:.4}ms", snap_ms);
}

#[test]
fn camera_zoom_at_roundtrip_invariant() {
    let mut engine = Engine::new();
    engine.camera.set(200.0, 150.0, 1.0);
    let anchor_x = 732.0;
    let anchor_y = 481.0;
    let (wx0, wy0) = engine.camera.screen_to_world(anchor_x, anchor_y);
    for _ in 0..10 {
        engine.camera.zoom_at(anchor_x, anchor_y, 1.1);
        engine.camera.zoom_at(anchor_x, anchor_y, 1.0 / 1.1);
    }
    let (wx1, wy1) = engine.camera.screen_to_world(anchor_x, anchor_y);
    assert!((engine.camera.zoom - 1.0).abs() < 1e-4, "zoom drifted: {}", engine.camera.zoom);
    assert!((wx1 - wx0).abs() < 1e-2 && (wy1 - wy0).abs() < 1e-2);
    // Max zoom reaches 25600%
    engine.camera.zoom_at(anchor_x, anchor_y, 1000.0);
    assert_eq!(engine.camera.zoom, 256.0);
}

#[test]
fn taffy_auto_layout_row_and_grid() {
    let res = compute_auto_layout(&LayoutInput {
        direction: "row".into(),
        container_w: 300.0,
        container_h: 60.0,
        gap: 12.0,
        row_gap: None,
        padding: [8.0, 16.0, 8.0, 16.0],
        align: Some("center".into()),
        justify: None,
        columns: None,
        items: vec![
            LayoutItem { id: "a".into(), w: 80.0, h: 36.0, flex_grow: 0.0, fill_cross: false },
            LayoutItem { id: "b".into(), w: 100.0, h: 44.0, flex_grow: 0.0, fill_cross: false },
        ],
    });
    assert_eq!(res.items.len(), 2);
    assert!((res.items[0].x - 16.0).abs() < 0.1);
    assert!((res.items[1].x - (16.0 + 80.0 + 12.0)).abs() < 0.1);
    assert!((res.items[0].y - 12.0).abs() < 0.1); // centered vertically in 60px

    let grid = compute_auto_layout(&LayoutInput {
        direction: "grid".into(),
        container_w: 220.0,
        container_h: 0.0,
        gap: 12.0,
        row_gap: Some(10.0),
        padding: [0.0; 4],
        align: None,
        justify: None,
        columns: Some(2),
        items: vec![
            LayoutItem { id: "g1".into(), w: 0.0, h: 40.0, flex_grow: 0.0, fill_cross: false },
            LayoutItem { id: "g2".into(), w: 0.0, h: 40.0, flex_grow: 0.0, fill_cross: false },
            LayoutItem { id: "g3".into(), w: 0.0, h: 40.0, flex_grow: 0.0, fill_cross: false },
        ],
    });
    assert!((grid.items[0].w - 104.0).abs() < 0.5);
    assert!((grid.items[2].y - 50.0).abs() < 0.5);
}

#[test]
fn wcag_contrast_and_overflow_audit() {
    let page = PageScene {
        id: "p1".into(),
        name: "Test".into(),
        board: Board { screen_w: 390.0, screen_h: 844.0, total_w: 390.0, total_h: 844.0, ..Board::default() },
        nodes: vec![
            SceneNode {
                id: "bg".into(),
                scoped_id: "p1/bg".into(),
                node_type: "box".into(),
                x: 0.0, y: 0.0, w: 390.0, h: 844.0,
                fill: Some("#FFFFFF".into()),
                depth: 1, render_order: 1, visible: true,
                ..SceneNode::default()
            },
            SceneNode {
                id: "bad_txt".into(),
                scoped_id: "p1/bad_txt".into(),
                parent_scoped_id: Some("p1/bg".into()),
                node_type: "label".into(),
                x: 20.0, y: 40.0, w: 400.0, h: 24.0,
                color: Some("#EAEAEA".into()),
                text: Some("低对比溢出".into()),
                font_size: Some(14.0),
                depth: 2, render_order: 2, visible: true,
                ..SceneNode::default()
            },
        ],
        ..PageScene::default()
    };
    let report = audit_page(&page, None);
    assert!(report.issues.iter().any(|i| i.code == "W_LOW_CONTRAST"));
    assert!(report.issues.iter().any(|i| i.code == "W_HORIZONTAL_OVERFLOW"));
}

#[test]
fn smart_selection_and_alt_distances() {
    let scene = Scene {
        pages: vec![PageScene {
            id: "home".into(),
            name: "Home".into(),
            board: Board { screen_w: 400.0, screen_h: 800.0, total_w: 400.0, total_h: 800.0, ..Board::default() },
            nodes: vec![
                SceneNode { id: "a".into(), scoped_id: "home/a".into(), node_type: "box".into(), x: 20.0, y: 100.0, w: 80.0, h: 40.0, visible: true, depth: 2, ..SceneNode::default() },
                SceneNode { id: "b".into(), scoped_id: "home/b".into(), node_type: "box".into(), x: 116.0, y: 100.0, w: 80.0, h: 40.0, visible: true, depth: 2, ..SceneNode::default() },
                SceneNode { id: "c".into(), scoped_id: "home/c".into(), node_type: "box".into(), x: 212.0, y: 100.0, w: 80.0, h: 40.0, visible: true, depth: 2, ..SceneNode::default() },
            ],
            ..PageScene::default()
        }],
        ..Scene::default()
    };
    let mut engine = Engine::new();
    engine.load_scene(scene);
    let smart = engine.spatial[0]
        .compute_smart_selection(&engine.scene.as_ref().unwrap().pages[0], &["a".into(), "b".into(), "c".into()])
        .expect("should detect uniform row");
    assert_eq!(smart.axis, "row");
    assert!((smart.gap - 16.0).abs() < 0.1);
    let alt = engine.spatial[0].compute_alt_distances(&engine.scene.as_ref().unwrap().pages[0], "a", Some("b"));
    assert!(alt.segments.iter().any(|s| s.axis == "h" && (s.distance - 16.0).abs() < 0.1));
    assert_eq!(parse_color("#166534").unwrap().to_u8(), [0x16, 0x65, 0x34, 255]);
    assert_eq!(parse_color("#FFFFFF00").unwrap().to_u8()[3], 0);
}

#[test]
fn patch_node_in_place_color_and_geometry() {
    let scene = Scene {
        pages: vec![PageScene {
            id: "home".into(),
            name: "Home".into(),
            board: Board { screen_w: 400.0, screen_h: 800.0, total_w: 400.0, total_h: 800.0, ..Board::default() },
            nodes: vec![SceneNode {
                id: "btn".into(),
                scoped_id: "home/btn".into(),
                node_type: "button".into(),
                x: 40.0, y: 100.0, w: 120.0, h: 44.0,
                fill: Some("#112233".into()),
                color: Some("#FFFFFF".into()),
                text: Some("提交".into()),
                visible: true,
                depth: 2,
                ..SceneNode::default()
            }],
            ..PageScene::default()
        }],
        ..Scene::default()
    };
    let mut engine = Engine::new();
    engine.set_viewport(1000.0, 900.0, 1.0);
    engine.load_scene(scene);
    engine.camera.set(0.0, 0.0, 1.0);

    // Pure visual patch (color + transparent stroke)
    assert!(engine.patch_node(0, "btn", &NodePatch {
        fill: Some("#FF3366".into()),
        stroke: Some("transparent".into()),
        ..NodePatch::default()
    }));
    let n = &engine.scene.as_ref().unwrap().pages[0].nodes[0];
    assert_eq!(n.fill.as_deref(), Some("#FF3366"));
    assert_eq!(n.stroke.as_deref(), Some("#FFFFFF00"));

    // Geometry patch updates spatial R-Tree hit test immediately
    let ab = engine.artboards[0].clone();
    assert!(engine.patch_node(0, "btn", &NodePatch {
        x: Some(200.0),
        y: Some(300.0),
        ..NodePatch::default()
    }));
    let old_hit = engine.hit_test_screen(ab.x + 80.0, ab.y + 120.0, true);
    assert!(old_hit.and_then(|h| h.node_id).is_none(), "old position must no longer hit button");
    let hit = engine.hit_test_screen(ab.x + 240.0, ab.y + 320.0, true).expect("should hit moved button");
    assert_eq!(hit.node_id.as_deref(), Some("btn"));
}

#[test]
fn prototype_noodles_filter_self_links_and_emit_fx_ops() {
    let scene = Scene {
        pages: vec![
            PageScene {
                id: "home".into(),
                name: "Home".into(),
                board: Board { screen_w: 390.0, screen_h: 844.0, total_w: 390.0, total_h: 844.0, ..Board::default() },
                nodes: vec![
                    SceneNode {
                        id: "self_tab".into(),
                        scoped_id: "home/self_tab".into(),
                        node_type: "button".into(),
                        x: 20.0, y: 780.0, w: 80.0, h: 40.0,
                        fill: Some("#FFFFFF".into()),
                        border_bottom: Some(serde_json::json!("2px solid #0D99FF")),
                        shadow: Some(serde_json::json!({ "x": 0, "y": 4, "blur": 12, "color": "rgba(0,0,0,0.2)" })),
                        italic: Some(true),
                        underline: Some(true),
                        text: Some("首页".into()),
                        on: Some(serde_json::json!({ "click": [{ "type": "link", "page": "home" }] })),
                        visible: true,
                        depth: 2,
                        ..SceneNode::default()
                    },
                    SceneNode {
                        id: "go_detail".into(),
                        scoped_id: "home/go_detail".into(),
                        node_type: "button".into(),
                        x: 20.0, y: 120.0, w: 120.0, h: 44.0,
                        on: Some(serde_json::json!({ "click": [{ "type": "link", "page": "detail" }] })),
                        visible: true,
                        depth: 2,
                        ..SceneNode::default()
                    },
                    SceneNode {
                        id: "go_detail_2".into(),
                        scoped_id: "home/go_detail_2".into(),
                        node_type: "button".into(),
                        x: 20.0, y: 200.0, w: 120.0, h: 44.0,
                        on: Some(serde_json::json!({ "click": [{ "type": "link", "page": "detail" }] })),
                        visible: true,
                        depth: 2,
                        ..SceneNode::default()
                    },
                ],
                ..PageScene::default()
            },
            PageScene {
                id: "detail".into(),
                name: "Detail".into(),
                board: Board { screen_w: 390.0, screen_h: 844.0, total_w: 390.0, total_h: 844.0, ..Board::default() },
                nodes: vec![SceneNode {
                    id: "back".into(),
                    scoped_id: "detail/back".into(),
                    node_type: "button".into(),
                    x: 16.0, y: 60.0, w: 60.0, h: 32.0,
                    on: Some(serde_json::json!({ "click": [{ "type": "link", "page": "home" }] })),
                    visible: true,
                    depth: 2,
                    ..SceneNode::default()
                }],
                ..PageScene::default()
            },
        ],
        ..Scene::default()
    };

    let mut engine = Engine::new();
    engine.set_viewport(1440.0, 900.0, 1.0);
    engine.load_scene(scene);
    engine.fit_all(20.0, 20.0, 20.0, 20.0);
    engine.selected_page_idx = Some(0);
    engine.show_noodles = true;
    engine.build_frame(0);

    // Inspect emitted display list ops carefully by walking op sizes
    let mut i = 0;
    let mut noodles: Vec<(f32, f32, f32)> = Vec::new(); // (tx, ty, focused)
    let mut saw_line = false;
    let mut saw_fx = false;
    let mut saw_text_flags = false;
    let ops = &engine.frame_data;
    while i < ops.len() {
        let op = ops[i];
        match op as i32 {
            1 => i += 13,
            2 => i += 17,
            3 => i += 10,
            4 => {
                if (ops[i + 19] as u32 & 3) == 3 {
                    saw_text_flags = true;
                }
                i += 22;
            }
            5 => i += 20,
            6 => i += 7,
            7 => i += 5,
            8 => i += 6,
            9 => i += 6,
            10 => {
                noodles.push((ops[i + 7], ops[i + 8], ops[i + 9]));
                i += 11;
            }
            11 => i += 6,
            12 => i += 6,
            13 => i += 6,
            14 => i += 5,
            15 => i += 6,
            16 => i += 5,
            17 => { saw_line = true; i += 11; }
            18 => { saw_fx = true; i += 25; }
            _ => panic!("unexpected op {}", op),
        }
    }

    assert!(saw_line, "border_bottom must emit OP_LINE");
    assert!(saw_fx, "shadow must emit OP_RECT_FX");
    assert!(saw_text_flags, "italic+underline must set OP_TEXT style_flags");
    // Expect 2 focused outgoing noodles home->detail (flag 1.0, no self-link home->home!) + 1 focused incoming noodle detail->home (flag 2.0)
    assert_eq!(noodles.len(), 3, "got noodles: {:?}", noodles);
    let focused_out: Vec<_> = noodles.iter().filter(|n| n.2 == 1.0).collect();
    let focused_in: Vec<_> = noodles.iter().filter(|n| n.2 == 2.0).collect();
    assert_eq!(focused_out.len(), 2);
    assert_eq!(focused_in.len(), 1);
    // Arrival points on detail artboard must be spread, not identical
    assert!((focused_out[0].1 - focused_out[1].1).abs() > 10.0, "noodle endpoints must spread: {:?}", focused_out);
}

#[test]
fn mixed_size_artboards_group_compactly() {
    let mut pages = Vec::new();
    for i in 0..10 {
        pages.push(PageScene {
            id: format!("m{}", i),
            name: format!("Mobile {}", i),
            board: Board { screen_w: 390.0, screen_h: 834.0, total_w: 390.0, total_h: 834.0, ..Board::default() },
            ..PageScene::default()
        });
    }
    for i in 0..2 {
        pages.push(PageScene {
            id: format!("w{}", i),
            name: format!("Web {}", i),
            board: Board { screen_w: 1280.0, screen_h: 832.0, total_w: 1280.0, total_h: 832.0, ..Board::default() },
            ..PageScene::default()
        });
    }
    let pos = zee_canvas_core::layout_artboards(&pages, 900.0, 760.0);
    // Neighboring mobile artboards must sit tightly side-by-side (gap < 120px, NOT 970px!)
    let dx_mobile = pos[1].0 - (pos[0].0 + 390.0);
    assert!(dx_mobile > 0.0 && dx_mobile < 120.0, "mobile horizontal gap too large: {}", dx_mobile);
    // Web section must start strictly below all mobile artboards
    let mobile_bottom = pos[..10].iter().map(|p| p.1 + 834.0).fold(0.0f32, f32::max);
    assert!(pos[10].1 > mobile_bottom + 80.0, "web section overlaps mobile section: {} vs {}", pos[10].1, mobile_bottom);
}

#[test]
fn combobox_display_text_and_padding_in_display_list() {
    let combo = SceneNode {
        id: "cb".into(),
        scoped_id: "p/cb".into(),
        node_type: "combobox".into(),
        x: 10.0, y: 20.0, w: 120.0, h: 36.0,
        text_vertical_align: Some("middle".into()),
        text_padding_x: Some(12.0),
        options: Some(vec![
            serde_json::json!({ "text": "全部", "selected": false }),
            serde_json::json!({ "text": "演出", "selected": true }),
        ]),
        visible: true,
        depth: 2,
        ..SceneNode::default()
    };
    assert_eq!(combo.display_text(), "演出");

    let combo_str = SceneNode {
        node_type: "combobox".into(),
        selected_index: Some(1),
        options: Some(vec![serde_json::json!("全部"), serde_json::json!("户外")]),
        ..SceneNode::default()
    };
    assert_eq!(combo_str.display_text(), "户外");

    let mut engine = Engine::new();
    engine.set_viewport(800.0, 600.0, 1.0);
    engine.load_scene(Scene {
        pages: vec![PageScene {
            id: "p".into(),
            name: "P".into(),
            board: Board { screen_w: 390.0, screen_h: 834.0, total_w: 390.0, total_h: 834.0, ..Board::default() },
            nodes: vec![combo],
            ..PageScene::default()
        }],
        ..Scene::default()
    });
    engine.build_frame(0);
    assert!(engine.frame_strings.iter().any(|s| s == "演出"), "combobox selected option must be emitted");
}

#[test]
fn dual_mode_shells_only_and_board_ops_match_full_frame() {
    let mk_node = |id: &str, txt: &str, x: f32, y: f32| SceneNode {
        id: id.into(),
        scoped_id: id.into(),
        node_type: "label".into(),
        text: Some(txt.into()),
        x,
        y,
        w: 120.0,
        h: 28.0,
        font_size: Some(14.0),
        color: Some("#111111".into()),
        visible: true,
        depth: 1,
        ..SceneNode::default()
    };

    let board = Board {
        screen_w: 390.0,
        screen_h: 834.0,
        total_w: 414.0,
        total_h: 858.0,
        shell_pad: 12.0,
        show_home_indicator: true,
        ..Board::default()
    };

    let mut engine = Engine::new();
    engine.set_viewport(1440.0, 900.0, 1.0);
    engine.load_scene(Scene {
        pages: vec![
            PageScene {
                id: "p0".into(),
                name: "Page 0".into(),
                board: board.clone(),
                nodes: vec![
                    mk_node("n0a", "Hello Zero", 16.0, 24.0),
                    mk_node("n0b", "Sub Zero", 16.0, 64.0),
                ],
                ..PageScene::default()
            },
            PageScene {
                id: "p1".into(),
                name: "Page 1".into(),
                board,
                nodes: vec![
                    mk_node("n1a", "Hello One", 16.0, 24.0),
                ],
                ..PageScene::default()
            },
        ],
        ..Scene::default()
    });
    engine.fit_all(20.0, 20.0, 20.0, 20.0);

    // Full frame emits both boards' nodes
    engine.build_frame(0);
    let full_total = engine.frame_stats.total_nodes;
    let full_visible_boards = engine.frame_stats.visible_boards;
    assert_eq!(full_total, 3);
    assert_eq!(full_visible_boards, 2);
    assert!(engine.frame_strings.iter().any(|s| s == "Hello Zero"));
    assert!(engine.frame_strings.iter().any(|s| s == "Hello One"));

    // Shells-only frame (flag bit 2) with no live page omits all internal node ops
    engine.live_page_idx = None;
    let shells_len = engine.build_frame(2);
    assert_eq!(engine.frame_stats.total_nodes, full_total);
    assert_eq!(engine.frame_stats.visible_boards, full_visible_boards);
    assert_eq!(engine.frame_stats.visible_nodes, full_total);
    assert_eq!(shells_len, 2 * 13); // exactly 2 OP_ARTBOARD_SHELL ops
    assert!(!engine.frame_strings.iter().any(|s| s == "Hello Zero"));
    assert!(!engine.frame_strings.iter().any(|s| s == "Hello One"));

    // Shells-only frame with live_page_idx = Some(1) emits full nodes ONLY for page 1
    engine.live_page_idx = Some(1);
    engine.build_frame(2);
    assert!(!engine.frame_strings.iter().any(|s| s == "Hello Zero"));
    assert!(engine.frame_strings.iter().any(|s| s == "Hello One"));

    // build_board_ops(0) produces board-local ops matching page 0's content
    let board0_len = engine.build_board_ops(0);
    assert!(board0_len > 0);
    assert!(engine.board_frame_strings.iter().any(|s| s == "Hello Zero"));
    assert!(engine.board_frame_strings.iter().any(|s| s == "Sub Zero"));
    assert!(!engine.board_frame_strings.iter().any(|s| s == "Hello One"));

    // First op is OP_TEXT at board-local (shell_pad + x, shell_pad + y) = (28, 36)
    assert_eq!(engine.board_frame_data[0], zee_canvas_core::OP_TEXT);
    assert_eq!(engine.board_frame_data[1], 28.0);
    assert_eq!(engine.board_frame_data[2], 36.0);
}

#[test]
fn prototype_flow_layout_groups_related_pages_without_overlap() {
    let mk_page = |id: &str, name: &str, total_w: f32, total_h: f32, nodes: Vec<SceneNode>| PageScene {
        id: id.into(),
        name: name.into(),
        board: Board {
            screen_w: total_w,
            screen_h: total_h,
            total_w,
            total_h,
            ..Board::default()
        },
        nodes,
        ..PageScene::default()
    };
    let link_node = |id: &str, name: &str, y: f32, w: f32, target: &str| SceneNode {
        id: id.into(),
        scoped_id: id.into(),
        node_type: "button".into(),
        name: Some(name.into()),
        x: 20.0,
        y,
        w,
        h: 44.0,
        visible: true,
        depth: 1,
        on: Some(serde_json::json!({ "click": [{ "type": "link", "page": target }] })),
        ..SceneNode::default()
    };
    let mut pages = vec![
        mk_page("hub_a", "Hub A", 390.0, 834.0, vec![
            link_node("a1", "Go A1", 120.0, 200.0, "a_detail"),
            link_node("t_b", "底部导航 B", 780.0, 60.0, "hub_b"),
        ]),
        mk_page("filler1", "F1", 390.0, 834.0, vec![]),
        mk_page("filler2", "F2", 390.0, 834.0, vec![]),
        mk_page("hub_b", "Hub B", 390.0, 834.0, vec![
            link_node("b1", "Go B1", 120.0, 200.0, "b_detail"),
            link_node("t_a", "底部导航 A", 780.0, 60.0, "hub_a"),
        ]),
        mk_page("a_detail", "A Detail", 390.0, 834.0, vec![
            link_node("back_a", "返回", 24.0, 40.0, "hub_a"),
        ]),
        mk_page("b_detail", "B Detail", 390.0, 834.0, vec![
            link_node("back_b", "返回", 24.0, 40.0, "hub_b"),
        ]),
        mk_page("a_orphan_sub", "A Sub", 390.0, 834.0, vec![
            link_node("back_a2", "返回", 24.0, 40.0, "hub_a"),
        ]),
        mk_page("filler3", "F3", 390.0, 834.0, vec![]),
        mk_page("filler4", "F4", 390.0, 834.0, vec![]),
        mk_page("admin_0", "Admin 0", 1280.0, 832.0, vec![]),
    ];
    let pos = zee_canvas_core::layout_prototype_flow(&pages);
    assert_eq!(pos.len(), pages.len());

    // Zero AABB overlaps
    for i in 0..pages.len() {
        for j in (i + 1)..pages.len() {
            let (ax, ay) = pos[i];
            let (bx, by) = pos[j];
            let aw = pages[i].board.total_w;
            let ah = pages[i].board.total_h;
            let bw = pages[j].board.total_w;
            let bh = pages[j].board.total_h;
            let overlap = ax < bx + bw && ax + aw > bx && ay < by + bh && ay + ah > by;
            assert!(!overlap, "boards {} and {} overlap: {:?} vs {:?}", i, j, pos[i], pos[j]);
        }
    }
    // Hub A -> A Detail and Hub A -> A Sub (via back-button inference!) sit to the right of Hub A in the same swimlane
    assert!(pos[4].0 > pos[0].0 + 390.0, "a_detail should lie right of hub_a");
    assert!(pos[6].0 > pos[0].0 + 390.0, "a_orphan_sub should be pulled into hub_a swimlane");
    // Web admin sits strictly below mobile band
    let mobile_max_y = (0..9).map(|i| pos[i].1 + pages[i].board.total_h).fold(0.0f32, f32::max);
    assert!(pos[9].1 > mobile_max_y + 100.0, "admin band must sit below mobile band");
    pages.clear();
}

#[test]
fn hit_test_bubbles_to_interactive_parent_and_ignores_bg_on_shallow_click() {
    let bg = SceneNode {
        id: "bg".into(),
        scoped_id: "p/bg".into(),
        node_type: "box".into(),
        x: 0.0,
        y: 0.0,
        w: 390.0,
        h: 834.0,
        depth: 0,
        visible: true,
        ..SceneNode::default()
    };
    let card_group = SceneNode {
        id: "card".into(),
        scoped_id: "p/card".into(),
        node_type: "box".into(),
        name: Some("活动卡片".into()),
        x: 20.0,
        y: 100.0,
        w: 350.0,
        h: 96.0,
        depth: 1,
        visible: true,
        children_ids: vec!["card_lbl".into()],
        on: Some(serde_json::json!({ "click": [{ "type": "link", "page": "p2" }] })),
        ..SceneNode::default()
    };
    let card_lbl = SceneNode {
        id: "card_lbl".into(),
        scoped_id: "p/card_lbl".into(),
        node_type: "label".into(),
        parent_id: Some("card".into()),
        text: Some("十佳歌手".into()),
        x: 40.0,
        y: 120.0,
        w: 180.0,
        h: 28.0,
        depth: 2,
        visible: true,
        ..SceneNode::default()
    };
    let hotspot = SceneNode {
        id: "hs".into(),
        scoped_id: "p/hs".into(),
        node_type: "box".into(),
        x: 20.0,
        y: 260.0,
        w: 120.0,
        h: 48.0,
        depth: 1,
        visible: true,
        on: Some(serde_json::json!({ "click": [{ "type": "link", "page": "p2" }] })),
        ..SceneNode::default()
    };

    let mut engine = Engine::new();
    engine.set_viewport(800.0, 900.0, 1.0);
    engine.load_scene(Scene {
        pages: vec![PageScene {
            id: "p".into(),
            name: "P".into(),
            board: Board { screen_w: 390.0, screen_h: 834.0, total_w: 390.0, total_h: 834.0, ..Board::default() },
            nodes: vec![bg, card_group, card_lbl, hotspot],
            ..PageScene::default()
        }],
        ..Scene::default()
    });
    engine.camera.set(0.0, 0.0, 1.0);
    let ab = &engine.artboards[0];

    // Shallow click on blank bg returns kind = "artboard" (not bg node!)
    let blank = engine.hit_test_screen_mode(ab.x + 350.0, ab.y + 700.0, false, false).unwrap();
    assert_eq!(blank.kind, "artboard");

    // Deep click (Cmd+Click) still hits bg node
    let deep_bg = engine.hit_test_screen_mode(ab.x + 350.0, ab.y + 700.0, true, false).unwrap();
    assert_eq!(deep_bg.node_id.as_deref(), Some("bg"));

    // Clicking inside card_lbl with prefer_interactive=true hits the interactive parent card!
    let card_hit = engine.hit_test_screen_mode(ab.x + 60.0, ab.y + 130.0, false, true).unwrap();
    assert_eq!(card_hit.node_id.as_deref(), Some("card"));

    // Clicking inside transparent hotspot with prefer_interactive=true hits hotspot!
    let hs_hit = engine.hit_test_screen_mode(ab.x + 60.0, ab.y + 280.0, false, true).unwrap();
    assert_eq!(hs_hit.node_id.as_deref(), Some("hs"));
}

#[test]
fn noodles_focus_ancestor_group_and_emit_incoming_links() {
    let mut engine = Engine::new();
    engine.set_viewport(1440.0, 900.0, 1.0);
    engine.load_scene(Scene {
        pages: vec![
            PageScene {
                id: "p0".into(),
                name: "P0".into(),
                board: Board { screen_w: 390.0, screen_h: 834.0, total_w: 390.0, total_h: 834.0, ..Board::default() },
                nodes: vec![
                    SceneNode {
                        id: "grp".into(),
                        scoped_id: "p0/grp".into(),
                        node_type: "box".into(),
                        x: 20.0, y: 100.0, w: 200.0, h: 60.0,
                        visible: true,
                        on: Some(serde_json::json!({ "click": [{ "type": "link", "page": "p1" }] })),
                        ..SceneNode::default()
                    },
                    SceneNode {
                        id: "child".into(),
                        scoped_id: "p0/child".into(),
                        node_type: "label".into(),
                        parent_id: Some("grp".into()),
                        text: Some("Tap".into()),
                        x: 30.0, y: 110.0, w: 100.0, h: 30.0,
                        visible: true,
                        ..SceneNode::default()
                    },
                ],
                ..PageScene::default()
            },
            PageScene {
                id: "p1".into(),
                name: "P1".into(),
                board: Board { screen_w: 390.0, screen_h: 834.0, total_w: 390.0, total_h: 834.0, ..Board::default() },
                nodes: vec![],
                ..PageScene::default()
            },
        ],
        ..Scene::default()
    });
    engine.fit_all(20.0, 20.0, 20.0, 20.0);

    // Selecting non-interactive child highlights ancestor grp's outgoing noodle (flags == 1.0)
    engine.selected_page_idx = Some(0);
    engine.selected_node_ids = vec!["child".into()];
    engine.show_noodles = true;
    engine.build_frame(2);
    let mut found_out = false;
    let mut i = 0;
    while i < engine.frame_data.len() {
        if engine.frame_data[i] == zee_canvas_core::OP_PROTOTYPE_NOODLE {
            if engine.frame_data[i + 9] == 1.0 {
                found_out = true;
            }
            i += 11;
        } else if engine.frame_data[i] == zee_canvas_core::OP_ARTBOARD_SHELL {
            i += 13;
        } else {
            break;
        }
    }
    assert!(found_out, "selecting child inside interactive parent must emit focused outgoing noodle (flag 1.0)");

    // Selecting target page p1 emits incoming noodle from p0 (flags == 2.0)
    engine.selected_page_idx = Some(1);
    engine.selected_node_ids.clear();
    engine.build_frame(2);
    let mut found_in = false;
    i = 0;
    while i < engine.frame_data.len() {
        if engine.frame_data[i] == zee_canvas_core::OP_PROTOTYPE_NOODLE {
            if engine.frame_data[i + 9] == 2.0 {
                found_in = true;
            }
            i += 11;
        } else if engine.frame_data[i] == zee_canvas_core::OP_ARTBOARD_SHELL {
            i += 13;
        } else {
            break;
        }
    }
    assert!(found_in, "selecting target page must emit incoming noodle (flag 2.0)");
}

#[test]
fn prototype_index_roundtrips_branch_addresses_and_invalidates_on_edit() {
    let mut scene = make_synthetic_scene(3, 1);
    scene.pages[0].nodes[0].on = Some(serde_json::json!({
        "click": {"cases": [
            {"when":"=flag","actions":[{"type":"show"},{"type":"navigate","pageId":"p1"}]},
            {"else":true,"actions":[{"type":"goto","to":"p1"}]}
        ]},
        "drag": [{"type":"link","page":"missing"},{"type":"link","page":"p0"},
            {"action":"openPage","target":"p2"}]
    }));
    let mut engine = Engine::new();
    engine.load_scene(scene.clone());
    let links = engine.prototype_links();
    assert_eq!(links.len(), 3);
    assert_eq!((links[0].branch, links[0].action, links[0].to), (Some(0), 1, 1));
    assert_eq!((links[1].branch, links[1].action, links[1].to), (Some(1), 0, 1));
    assert_eq!((links[2].event.as_str(), links[2].branch, links[2].to), ("drag", None, 2));
    for visible in [false, true] {
        let patch = NodePatch { visible: Some(visible), ..Default::default() };
        assert!(engine.patch_node(0, "n_0_0", &patch));
        assert_eq!(engine.prototype_links().len(), if visible { 3 } else { 0 });
    }
    scene.pages.remove(1);
    engine.load_scene(scene);
    assert_eq!(engine.prototype_links().len(), 1);
    assert_eq!(engine.prototype_links()[0].to, 1);
}

#[test]
fn prototype_overview_never_routes_through_boards_or_crosses_an_existing_corridor() {
    let mut scene = make_synthetic_scene(5, 1);
    for i in [0, 2] {
        scene.pages[i].nodes[0].on = Some(serde_json::json!({
            "click": [{"type":"link", "page": if i == 0 { "p1" } else { "p3" }}]
        }));
    }
    let mut engine = Engine::new();
    engine.load_scene(scene);
    for (i, (x, y)) in [(0., 2400.), (4800., 2400.), (2400., 0.), (2400., 4800.), (7000., 0.)].iter().enumerate() {
        engine.set_artboard_pos(i, *x, *y);
    }
    engine.fit_all(20., 20., 20., 20.);
    // Five shells (13 floats each), then just one of two competing routes (11 floats).
    assert_eq!(engine.build_frame(3), 5 * 13 + 11);
    engine.set_artboard_pos(4, 2400., 2400.);
    assert_eq!(engine.build_frame(3), 5 * 13);
    assert_eq!(engine.prototype_links().len(), 2);
}

#[test]
fn row_instance_runtime_picking_preserves_design_identity_and_native_input_targets() {
    use zee_canvas_core::spatial::PageSpatialIndex;
    use serde_json::json;
    let template = SceneNode {
        id: "entry".into(), scoped_id: "page/list/item/entry".into(),
        node_type: "input".into(), x: 5.0, y: 5.0, w: 40.0, h: 20.0,
        repeater_template_owner: Some(json!("page/list")), ..SceneNode::default()
    };
    let repeater = SceneNode {
        id: "list".into(), scoped_id: "page/list".into(), node_type: "repeater".into(),
        w: 100.0, h: 100.0, on: Some(json!({"itemload":[]})), ..SceneNode::default()
    };
    let row = |key: &str, y: f32, kind: &str| SceneNode {
        id: "entry".into(), scoped_id: format!("page/list/row-{key}/entry"),
        node_type: kind.into(), x: 5.0, y, w: 40.0, h: 20.0, depth: 3,
        row_instance_scope: Some(json!(format!("page/list/row-{key}"))), ..SceneNode::default()
    };
    let page = PageScene {
        id: "page".into(), board: Board { screen_w: 200.0, screen_h: 200.0, ..Board::default() },
        nodes: vec![repeater, template, row("a",5.0,"input"), row("b",55.0,"combobox")], ..PageScene::default()
    };
    let index = PageSpatialIndex::build(&page);
    let first = index.hit_test(&page, 10.0, 10.0, false, true).unwrap();
    let second = index.hit_test(&page, 10.0, 60.0, false, true).unwrap();
    assert_eq!(first.node_idx, Some(2));
    assert_eq!(second.node_idx, Some(3));
    assert_eq!(second.scoped_id.as_deref(), Some("page/list/row-b/entry"));
    assert_eq!(index.node_idx_of("entry"), Some(1));
    assert_eq!(index.node_idx_of("page/list/row-b/entry"), Some(3));
    assert_eq!(index.hit_test(&page, 10.0, 60.0, false, false).unwrap().node_idx, Some(0));
    assert_eq!(index.query_rect(0.0,0.0,100.0,100.0), vec![0]);
    assert!(!index.marquee_select(&page, 0.0, 0.0, 101.0, 101.0).iter().any(|s| s.contains("entry")));
}
