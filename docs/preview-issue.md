# 点给 AI 看：Axure 预览问题录制

在 Mac 上准备可用的 Axure RP 9 / RP 11 官方 HTML 导出宿主。开发目录可把下面的
`zee-rp` 换成 `node bin/axure.mjs`。此功能不会改变原始 `.rp`。

```sh
zee-rp preview-issue record /path/to/project.rp --page "页面名称"
```

1. 打开命令打印的本地预览地址。右下角点 **指出预览问题 → 开始记录**。
2. 像平常一样操作原型。点右下角结束，写一句「哪里不对」。
3. 点 **复制给 AI**，粘到 Codex 或其他助手；也可下载 JSON 保留复现记录。

记录包含原型文件指纹、起始页和当前页、实际点过的控件与原生身份、部分当前面板
和中继器状态。不会自动发送任何内容，也不会记录用户在原型表单内输入的值。
首版可重放普通点击、重复行点击和原型内同窗口跳页；输入、拖动或其他明确遗漏的
操作会在界面标出，不能冒充完整回放。

```sh
zee-rp preview-issue replay /path/to/project.rp ~/Downloads/zee-rp-issue.json
zee-rp preview-issue replay /path/to/project.rp ~/Downloads/zee-rp-issue.json --against /path/to/edited-copy.rp
```

默认只接受录制时使用的原始版本。显式选择改稿副本时，会先核对原件指纹，并验证
副本中的页面和原生控件还在。回放会执行真实浏览器点击、验证录到的页面跳转，
并返回本地证据目录；**回放完成不等于自动判断一句话描述的问题已修好**。
用 Ctrl+C 停止本地录制服务。录制服务只绑定本机，不面向局域网。
