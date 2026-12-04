// Only behavior actually observed in official Axure may select a native recipe.
// The reference proof is not a verification result for the caller's own .rp.
const expect = (target, text, rowIndex) => ({
  action: 'expect', target, expect: { text }, ...(rowIndex === undefined ? {} : { rowIndex }),
});
const click = (target, rowIndex) => ({ action: 'click', target, ...(rowIndex === undefined ? {} : { rowIndex }) });

export const nativeAuthoringProfiles = [
  {
    capability: 'shared-repeater-views',
    title: '看板或同页分栏共享一份数据',
    appliesWhen: '不同列要显示同一组记录的不同状态，并随一次新增、移动或删除一起更新。',
    state: 'official-reference-passed',
    recipe: 'native-shared-board',
    file: 'test/fixtures/rp1-shared-board.rp1',
    pages: ['board'],
    use: ['在 dataset 上写 shared=true；每个 repeater 用自己的 where。', '只写一条改状态或增删动作；列头统计显式写 repeater，整表用 scope=dataset。'],
    boundary: '同页、相同行键；不共享跨页、面板状态或母版的私有数据。',
    evidence: { engine: 'official', target: 9, scope: 'reference-fixture', stepsPassed: 39 },
    steps: [
      expect('board/queue_n', 'Queue 2'), expect('board/scheduled_n', 'Scheduled 2'),
      expect('board/running_n', 'Running 2'), expect('board/done_n', 'Done 3'), expect('board/all_n', 'Total 9'),
      click('board/queue/item/advance', 1),
      expect('board/queue_n', 'Queue 1'), expect('board/scheduled_n', 'Scheduled 3'),
      expect('board/running_n', 'Running 2'), expect('board/done_n', 'Done 3'), expect('board/all_n', 'Total 9'),
      expect('board/queue/item/title', 'Alpha', 0), expect('board/scheduled/item/title', 'Bravo', 0),
      click('board/filter'), expect('board/scheduled_n', 'Scheduled 1'),
      click('board/clear'), expect('board/scheduled_n', 'Scheduled 3'),
      click('board/create'), expect('board/done_n', 'Done 4'), expect('board/all_n', 'Total 10'),
      click('board/remove'), expect('board/scheduled_n', 'Scheduled 2'), expect('board/done_n', 'Done 4'),
      expect('board/all_n', 'Total 9'),
    ],
  },
  {
    capability: 'typed-native-fcalls',
    title: 'Axure 新增类型判断函数',
    state: 'not-eligible',
    reason: '旧实验生成的文件能构建，但官方回放中表达式标签没有得到预期值。',
    fallback: '继续使用已经有正式支持的 RP/1 类型判断和可验证条件分支。',
  },
  {
    capability: 'raw-native-expressions',
    title: '绕过 RP/1 类型系统的原生表达式',
    state: 'not-eligible',
    reason: '没有官方播放器通过的证据。',
    fallback: '优先用 RP/1 的受检表达式；缺函数时按最小可重放用例评估。',
  },
  {
    capability: 'native-show-hide-animation',
    title: '原生显示隐藏动画',
    state: 'not-eligible',
    reason: '没有针对视觉过渡与最终状态的官方播放器证据。',
    fallback: '用稳定的原生显隐或动态面板切换，不承诺未经验证的过渡。',
  },
];

export const findNativeAuthoringProfile = ({ capability, recipe } = {}) =>
  nativeAuthoringProfiles.find(item =>
    (capability === undefined || item.capability === capability) &&
    (recipe === undefined || item.recipe === recipe));

export function nativeReferenceVerification(recipe, rp) {
  if (!recipe) return null;
  const item = findNativeAuthoringProfile({ recipe });
  if (item?.state !== 'official-reference-passed') return null;
  return {
    tool: 'verify_prototype',
    arguments: { rp, engine: 'official', page: item.pages[0], steps: item.steps },
  };
}

export const publicNativeAuthoringProfile = ({ steps, file, ...publicFields }) => publicFields;
