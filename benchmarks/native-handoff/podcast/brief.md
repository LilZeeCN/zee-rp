Design and build a high-quality native Axure RP9 desktop prototype at 1100 × 900 for a podcast publishing check desk. Same required project and data below; choose layout freely; prioritize clarity, high visual quality and native editable interactions. You are the independent control author; use only the frozen older engine's docs and files at ../old, and write your source design.json and compiled design.rp in this directory. No web, no opening a foreground app, no installs and no touching other projects. If compiling via Node, import generatePrototype from ../old/scripts/mcp-tools.mjs and run strict native-handoff. Important: provide named business cases. This is a mock prototype, not an actual publisher or messaging system.

Brand: 片场电台 / 上线质检. Home title and page name: 待上线节目. Intro: 先审今天排期。缺发布凭据的节目只做跟进，不得送审。 Provide a way to view 交班概况. Frozen records, in intake order:
- 城市与风 S02E07 | 等待授权 | 尚缺片头音乐授权；授权补齐前不得送审。
- 深夜修表 EP18 | 可质检 | 今天 18:00 前完成；成片 28:40，字幕和封面已到。 This is the urgent episode, page 深夜修表质检.
- 路灯来信 EP04 | 已办结 | 已复核音量及字幕，排期已交给值班编辑。
- 咖啡站 EP31 | 可质检 | 明天 10:00 前完成；成片 19:12，仅需复核封面。 Details page 咖啡站复核说明.
- 雨夜读稿 EP09 | 等待授权 | 等受访者同意公开；不要提前提交。
Home clicking the two available items goes to their respective pages. No fake actions on blocked or completed items.

Review for 深夜修表: mention deadline, length/runtime, available materials; title 深夜修表质检. Give three decisions:
(1) 通过质检, goes to 质检通过, which says 交值班编辑复核排期。
(2) 听到声音问题, ask only for a nonempty field 问题时间点 and include example “如 12:40”; blank stays and shows 请填写问题时间点。 A valid nonempty value goes to 已记录声音问题, says 音频编辑按时间点检查。
(3) 发现字幕问题, ask only for a nonempty field 问题字幕 and include instruction “写明哪一句需要修改”; blank stays and shows 请填写需要改的字幕。 A valid nonempty value goes to 已记录字幕问题, says 字幕编辑会检查该句。
Details for 咖啡站复核说明: 核对封面标题和期数即可。 a route back to queue. If you make separate forms, show clear cancel. Return back to queue from results. Empty 交班概况, no actionable work, still shows both waiting items and completed item; explicitly says 本班没有待质检节目。 and 两档节目等凭据，留给下一班跟进。; back to queue. Don't implement live status updates, messaging, or publication.

Nothing in wording says you must use separate screens; you may choose the approach that best reduces mistakes, but the reason/timecode should never be required for the other option. Aim for a strong realistic baseline.
