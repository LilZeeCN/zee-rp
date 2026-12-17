## 最小修复 / Minimal fix

一个 PR 修一个问题。只改解决问题和防止它复发所必需的地方；无关重构、格式化和依赖升级请另开 PR。如果必须改公共逻辑，说明为什么局部改动不够，以及还会影响哪些平台或流程。

One bug per PR. Keep unrelated refactors, formatting, and dependency upgrades separate. If a shared change is necessary, explain why and what else it affects.

- **问题与复现 / Bug and steps**：关联 Issue（如 `Fixes #123`，仅当本 PR 完整解决该问题），写出最短复现步骤和改前现象。
- **修了什么 / What changed**：一句话说明出错原因、修复点，以及这个改动为什么够用。
- **怎么验证 / Verification**：同样的步骤，改后发生了什么？附实际运行的命令或手动步骤。能自动化就补一个**改前失败、改后通过**的回归测试；不能自动化就写手动验证。没跑的项请注明。
- **Windows 问题 / Windows bugs**：写明 Windows 和 zee-rp 版本；涉及 Axure 或 MCP 时，也注明 Axure 版本或 MCP 客户端。只在其他平台跑过，请标明 Windows 未验证。

纯文档改动可跳过复现，写清改了什么、怎么核对即可。 / For docs-only changes, say what changed and how you checked it.
