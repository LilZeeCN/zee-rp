# 在 Chrome 画布上和 Codex 一起改稿

用 `studio_open_project` 打开工程，在 Chrome 打开返回的本机 URL。经典 DOM 画布是默认入口，可以通过「AI 批注」保存、检查和采纳候选。以下浮动批注与 Codex 会话界面说明以 Rust V2（试用）为准：点击顶部「Rust V2（试用）」或加 `?renderer=rust` 进入；经典画布保留更完整的富文本、矢量编辑和版本管理。也可以在仓库根目录直接启动样例。第一次运行时请给它一个新的工程目录。

```sh
node studio/cli.mjs start --project ./outputs/my-review --source examples/studio/qiyu-field-notes/source.json --port 4310
```

重开同一工程时省略 `--source`。同一浏览器、端口和工程会记住视角与画板位置。拖标题摆放画板，双击标题聚焦，`Shift + 1` 总览，`Shift + 2` 聚焦所选，`Tab` 隐藏或恢复工作区面板。整理画板只影响本机视图。

## 直接从 Chrome 改稿

1. 按 `C`，点一个图层、拖框标出一组图层，或按住 Shift 从目标拖出一支箭头。已选中图层时也可以点击「Codex」里的「批注所选图层」。要改父容器的间距，请直接在图层树选中父容器。
2. 写下修改要求，按 `⌘ Enter` 或 `Ctrl Enter`。也可以先保存多条，在批注列表里勾选并处理。一次最多排队 30 条，按工程串行执行。处理中可以停止。
3. 查看「原稿」「修改后」和「叠加」，核对属性及受影响的图层。可继续提要求、放弃或采纳。一次采纳对应一次撤销。只有已采纳的内容会进入设计和后续原型导出。
4. 其他操作更新了原稿时，旧候选无法直接采纳。目标未变可以点「在新稿上预览」，再检查一次。目标已变时先核对图层，再重置候选或重新标记。

打开「Codex → 对话」可直接提问。未选择图层时，发送范围为整个当前画板。设置里可以调整模型、推理强度和长期设计约束，或从一个可用的本机对话创建分支。分支保留上下文，之后独立继续。每个工程记住自己的对话。

本机需要已登录、支持 `codex app-server` 的 Codex CLI。Studio 通过本地标准输入输出启动临时连接，浏览器不需要 API Key。发送会使用当前 Codex 账号或配置的提供方，包括正常的模型用量。请求包含选区局部截图、节点、父布局、相关讨论、设计约束和候选命令。框选不等于隐私遮罩，截图可包含相邻内容。仅保存不会启动模型。默认批注截图与视觉证据仍由经典浏览器产生；可选 Rust headless 的批注截图和视觉自检需要显式设置 `ZEE_STUDIO_EXPERIMENTAL_RUST_CAPTURE=1`，属于尚未完全等价的实验能力。批注、候选、对话标识和设计约束保存在工程目录中的 `studio-annotations.json`，请按工程资料保护该文件。普通导出不包含批注。

## 交给正在使用的对话

在 Chrome 点「仅保存」，再点「复制给原 Codex 对话」并粘贴。若对话已连到同一工程的新版 MCP，直接说“处理这张画布的待办批注，提交候选给我审阅”即可。默认使用隔离候选模式，不往正在运行的桌面对话插入消息。只有用户明确选中「同一会话」并绑定 Thread ID，再点击发送，才会把批注投递给该会话；原会话沿用自己的权限，请先确认。若投递结果不明确，先在原对话核对，不能自动重投。实时 MCP 待命会话亦须通过界面显示的投递方式发送。Codex 与 Claude 的隔离候选模式不挂载 MCP 或内置工具；其他未验证的提供方仅支持保存后手动交接。候选由用户审阅后采纳，不转发模型原始思考或中间内容。

MCP 可选的 `studio_open_project.hostSession` 绑定元数据由 `studio_describe({topic:"workflow"})` 返回完整严格参数契约（provider、threadId、cwd、title、mode）；常规打开工程不需要它。

MCP 的 `studio_operations` 使用 `action: "annotations"`，连接参数用画布实际的 `url` 或 `projectDir`。下例中的 ID 与版本取自实际回包。

```js
const request = note => studio_operations({url, action: "annotations", note})
const {notes} = await request({action: "list"})
const {id} = notes.find(item => item.status === "pending" && !item.stale)
const {packet} = await request({action: "read", id})
const agent = "Codex"
await request({action: "claim", id, agent})
await request({
  action: "propose", id, agent, baseRevision: packet.baseRevision,
  commands: [{type: "setText", nodeId: packet.writable[0].nodeId, text: "溪边遇见翠鸟"}],
  message: "建议缩短标题，保留位置和字号。"
})
```

只在批注要求改标题、目标为可编辑文本时使用该示例命令。`read` 默认附 PNG，可传 `includeImage: false` 仅读结构。要追问可传 `{action:"reply", id, agent, message}`。没有待审候选时可用 `resolve` 结束讨论。批注入口不允许 MCP 代替用户采纳或启动模型。它对候选做选区、版本和内容校验，其他独立的编辑工具保持原有权限。

## 验证

`npm run test:studio-annotations` 验证 Chrome、全新 MCP 进程、版本冲突、持久化、撤销和相机。排队和中断使用可控的模拟响应，自动测试不会使用真实账号额度。要实测本机模型，在新建的栖羽样例上选首页标题，发送“改为「溪边遇见翠鸟」，文字颜色改为 #166534”。检查采纳前版本不变，采纳后标题和颜色均变化，再撤销一次。
