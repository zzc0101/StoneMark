# StoneMark D12 Windows 验证记录

## 实现范围

桌面提供 Codex、Claude Code、DSH 的宿主配置、命令发现、批次启动、运行状态、授权等待、续接及停止入口。运行记录绑定工作区、实际源目录、批次和领取请求，保存在工作区服务中。

生产实现涉及 `src/contracts/ai-hosts.ts`、`src/workspace-service/database.ts`、`src/workspace-service/main.ts`、`src/workspace-service/client.ts`，以及 `src/desktop/ai-host-adapters.ts`、`src/desktop/ai-host-runtime.ts`、`src/desktop/ai-host-panel.js`、`src/desktop/main.ts`、`src/desktop/preload.cjs`、`src/desktop/shell.html`。

## 固定试包与验证结果

Windows x64 使用 Electron 45.3.3 的固定试包。D12 与 D13 联合桌面回归共 33 项，全部通过。报告 SHA-256 为 `6375a382fcd47e3d29be6269b736d6316fddcc26f2ce19ce328873b89c78aeb4`。[联合验证报告](../.artifacts/d11/run-1794957609688-6368-30cb50d9/verification.json)

试包位于 `.artifacts/d11/verified-d12d13-loading-fix/StoneMark-win32-x64`，其冻结清单 SHA-256 为 `8e0b002598228a7b587a882a118379a40737e19a9700ce778c157be31e202795`。它从 D12/D13 原始检查点派生，包内仅替换了修复加载状态的 `verification-panel.js`，共核对 1138 个文件。该脚本 SHA-256 为 `1247350ce15d56991b90fd4e168a03318e6f2bb2a1b8c699959d40d925bd3c08`。[冻结清单](../.artifacts/d11/verified-d12d13-loading-fix/package-manifest.json)

### 实际操作

- 从真实桌面的 AI 任务页保存隔离宿主配置，选择已发布批次并启动。
- Codex 协议夹具发起命令审批，界面显示命令、源目录和原因。点击允许后，适配器返回批准结果。
- 夹具读取本次交接指令与精确领取参数，经随包 MCP 入口领取，修改测试工作区的 HTML 文件，回报实际 SHA-256 并结束尝试。
- 服务端问题进入待复验，运行记录为 `succeeded`，领取请求与实际开始修订一致。
- 从已完成运行续接同一夹具会话，核对工作区、批次与源目录，再从桌面请求停止。受管进程退出，运行记录保存为 `stopped`。
- 通过正常窗口关闭入口退出，进程退出码为 0。

上述任务使用隔离协议夹具。三类真实宿主的 MCP 发现及连接结果沿用同一版本路线此前封存的 46 项基线，本轮未重复执行该长链。[三宿主基线](../.artifacts/d11/run-1794952204642-25692-9f534670/verification.json)

## 实际命令

在项目根目录设置 `STONEMARK_PACKAGE_ROOT` 为上述固定试包所在目录，并设置 `STONEMARK_D12D13_FAST=1` 后执行。

```powershell
node --import tsx scripts/verify-d12-windows.ts
npm.cmd run typecheck
```

两条命令均退出 0。联合脚本保留了报告、截图与进程日志。[本轮运行日志](../.artifacts/d11/d12d13-qa-1794957609373.log)

D12/D13 原始源码检查点的全量验证为 207 项，202 项通过、5 项跳过、0 项失败，类型检查和 Windows 试打包通过。后续 D14 开发使用独立工作区源码，固定试包保持封存。

## 2026-11-19 Windows R4 在线宿主补验

Codex 登录与线程级 MCP 工具发现通过。两次真实在线会话的首次 StoneMark 工具调用均在审批处被拒，R4 适配器缺少 MCP 确认请求处理。DSH 已从界面建立带截图的批次。无账号对照显示普通 SDK 可完成初始化，验收所用的 Node 读取限制阻止 SDK 在启动时探测依赖包清单。真实账户的模型调用和两条端到端交接仍待验收。本轮按要求暂缓 Claude Code。[D16 专项记录](E:/ai-tool/StoneMark/docs/StoneMark-D16-Windows验证记录.md:134)

## Windows R5 宿主修复

- Codex 在当前线程和回合中收到 StoneMark MCP 工具审批时，桌面显示工具及脱敏参数。并发请求按顺序呈现，用户的单次决定通过原 RPC 请求返回。停止或回合结束时取消未完成的审批。[适配器](E:/ai-tool/StoneMark/src/desktop/ai-host-adapters.ts:595) · [运行状态](E:/ai-tool/StoneMark/src/desktop/ai-host-runtime.ts) · [Codex 协议](https://learn.chatgpt.com/docs/app-server#mcp-server-elicitation-requests)
- 工作区服务根据同一批次和领取请求核对处理尝试及其全部逐条回报。宿主正常退出时，缺少领取或回报的任务标为「失败」，并显示具体原因和退出码。已提交的回报保留，未处理条目可从原批次继续。[退出确认](E:/ai-tool/StoneMark/src/workspace-service/database.ts:955)

类型检查通过。Codex 审批定向用例 6 项通过，宿主运行层 13 项通过，D12 持久化 14 项通过。用例覆盖并发审批、取消、缺少领取、部分回报、跨尝试隔离、重复确认和旧数据读写。[审批回归](E:/ai-tool/StoneMark/tests/ai-host-adapters.test.ts) · [运行层回归](E:/ai-tool/StoneMark/tests/ai-host-runtime.test.ts) · [持久化回归](E:/ai-tool/StoneMark/tests/workspace-d12.test.ts)

## 待验证范围

- 真实宿主在线领取批次、修改项目、回报并完成复验的链路仍待通过。
- macOS 的宿主定位、启动、续接、取消和权限交互尚未实机验证。
- 正式安装路径与升级后的回归记录见 D16。[Windows 安装验收](E:/ai-tool/StoneMark/docs/StoneMark-D16-Windows验证记录.md)
