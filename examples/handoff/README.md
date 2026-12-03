# 从空白生成一份可由人接手的 Axure 工程

退款申请是从 RP/1 定义生成的两页 RP9 项目，不依赖已有原型或人工页面。

```sh
node scripts/proto.mjs generate --spec examples/handoff/refund-request.json --out-dir ./refund-build --out-rp ./退款申请.rp
npm run test:native-human-handoff
# macOS + Axure RP9 + Chrome：另验官方 HTML 中的实际流程
ZEE_VERIFY_HANDOFF_OFFICIAL=1 npm run test:native-human-handoff
```

## 只拿到 .rp，怎么接手？

1. 在 Axure 打开「01 申请退款」，选中画布上的「提交退款」按钮，打开右侧「交互」。
2. 展开「Click or Tap」。第一条是「退款原因为空：留在本页并提示」，原生条件直接比较「退款原因输入框」与空文字，「Set Text」的目标是「退款提示」。
3. 第二条是「退款原因已填：打开受理页」，「Open Link」的目标是「02 退款已受理」。每个动作都在按钮原本所在的位置，不必找额外的运行程序。
4. 要改页面上按钮的字，编辑画布按钮；要改提交时出现的提示，编辑第一条 Case 里的「Set Text」，不是只改画布上的初始提示。
5. 另存、重开并试两次：空着提交应留在当前页；填写后提交应打开受理页。受理页的返回按钮应能回到申请页。

Axure 保存的 .rp 可以独立继续编辑；重新从旧 JSON 生成不会自动包含人工修改。本样例没有验证复杂嵌套程序或 RP11 原生生成。
