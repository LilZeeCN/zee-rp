// generate_prototype 的两种 `design` 与“成功状态”只有这一份定义：同步路径、任务队列和工作进程都读这里。

// 一次生成或改稿走到了它这一阶段的终点；其余状态一律算失败。
export const PROTOTYPE_SUCCESS_STATUSES = Object.freeze(['completed', 'merged', 'planned', 'awaiting-mapping',
  'needs-design-decisions', 'design-valid', 'needs-storyboard', 'needs-business-source', 'storyboard-valid']);

// `design` 承载两套互不相干的契约：冻结优先路线的普通 HTML 稿，或 brief 路线的逐页任务决策。
// 二者只凭形状区分：HTML 稿必带 html/source/draft 或数组 pages；任务决策的 pages 是以页面 ID 为键的对象。
export const isTaskDecisionDesign = design => Boolean(design) && typeof design === 'object' && design.draft === undefined
  && design.html === undefined && design.source === undefined && !Array.isArray(design.pages);
