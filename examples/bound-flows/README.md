# 同一份流程，生成 Axure 原生逻辑和验证路径

过去要分别维护按钮里的规则、下一页和当前状态。对于从零创作的流程原型，改用 RP/1 JSON `statecharts.<name>.bind`：把状态放在哪个页面、哪个按钮触发什么事件声明一次。变更后重新生成，可以一并更新原生 Case 和状态跳转。

- [培训测验](quiz.json)：答错反馈、答对后解锁继续，完成与重来。
- [设备借用审核](review.json)：意见为空、同意、退回补件、返回审核。

```sh
node scripts/proto.mjs generate --spec examples/bound-flows/review.json --out-dir ./review-build --out-rp ./review.rp
ZEE_VERIFY_BOUND_OFFICIAL=1 npm run test:bound-native-flows
```

在 Axure RP 9 里选中对应的按钮，在「交互」里找业务命名的 Case。状态变量、条件和跳转都原生存在，不靠外置脚本运行。普通文本与字符串的相等比较、它们的且/或组合，优先生成 Axure 条件编辑器可分项修改的结构；复杂算式仍使用原公式。Axure 手工保存不依赖 RP/1 源码；反向把手改业务逻辑恢复成一张状态表还未实现。

`bind.variable` 是流程独有的状态变量；`bind.pages` 映射每个状态到页面 ID；`bind.events` 映射事件到精确的控件路径。相同状态下同一事件按顺序先匹配带 `guard` 的项，再匹配兜底。转场和状态迁移属于状态表，`actions` 只写其他同步效果。当前交接覆盖点击入口，初始状态必须位于第一页，不绑定中继器行，不允许运行动作再写本流程或其他流程拥有的状态。

MCP `generate_prototype({spec, output, verify:true})` 在未指定独立 `verifySteps` 时，会跑生成出的状态/页面断言；带条件的边可用 `witness` 写测试输入。标为 `not-run` 的路径没被证明：例如没有可用前序输入、或自循环不会改变状态和页面。涉及提示文字、显隐、数据变化等效果，仍需独立场景测试。默认返回的是已生成的文件，不是视觉评分。
