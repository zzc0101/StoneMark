# StoneMark 首次运行引导与本机 Agent 统一绑定设计

## 一、设计目标与职责边界

1. **统一术语**：产品界面、使用说明与设计文档统一使用 **Agent**（覆盖 **Codex、Claude Code、Antigravity、DSH**），不再使用“宿主”称谓。
2. **聚焦人机交互桥梁**：UI 选型（Logo、产品布局、产品配色方案）的具体创意质量与审美能力属于 AI 模型和用户本身，StoneMark 不包揽生成质量，只专注提供**本机 Agent 自动绑定、交互引导协议注入、多视口可视化承接与标注验收闭环**。
3. **单一全局 Skill 源（方案 A）**：全局只在 `~/.agents/skills/stonemark-ui-workflow/SKILL.md` 维护唯一一份 Skill 实体，绝不在多个 Agent 目录下复制多份副本，保证后续新增功能时单处维护、全端生效。
4. **严格幂等与防重复配置**：无论用户多次安装、覆盖升级、更换安装路径还是重复点击同步，绝不产生重复 MCP 项、重复指令段，也不破坏用户原有配置。

---

## 二、首次运行引导（产品上手导览）

- **定位**：纯产品上手导览（非技术绑定检查表），帮助新用户在 30 秒内了解 StoneMark 的完整使用方式。
- **展示策略**：
  - 仅在软件首次运行时（`app-preferences.json` 中 `onboarding.completed === false`）于主界面就绪后自动弹出；
  - 支持随时点击「跳过引导」、按 `Esc` 关闭或按左右方向键切换步骤；关闭或完成后持久化 `onboarding.completed = true`，后续启动不再自动弹出；
  - 在「设置 → 常规 → 产品使用引导」提供「查看使用引导」按钮，用户随时可重新打开回看。
- **3 步导览内容**：
  1. **画板预览**：打开本地 HTML 原型目录（或内置样例），支持自适应 / 桌面 1440×900 / 手机 390×844 多视口、25%–300% 缩放与演示基线锁定。
  2. **标注与录制**：使用元素拾取、区域框选、圈注、悬停态取证与交互流程录制冻结问题现场。
  3. **Agent 协同闭环**：将标注批次交给本机 Agent 修改并回到 StoneMark 修订对比验收；在 Agent 中从零做 UI 时，也会自动引导先确定 Logo、产品布局与配色方案再接入 StoneMark 预览打磨。

---

## 三、本机 Agent 自动绑定与全局唯一 Skill（方案 A）

### 3.1 后台自动执行与兜底提醒

- **启动后台静默绑定**：软件启动时，主进程在后台自动扫描本机 4 个受支持 Agent，对已检测到且未被用户主动解绑（`userUnbound !== true`）的 Agent 自动执行幂等绑定或路径刷新，不打断首次使用引导。
- **启动执行前缺失提醒**：当用户从交接页点击「启动 Agent」执行任务前，主进程通过 `d18:check-agent-launch-readiness` 校验本机 Agent 状态：
  - 若本机**一个 Agent 都没找到**或目标 Agent 未安装：拦截启动并展示醒目提醒卡片，提供直达「设置 → Agent 接入」手动同步的入口；
  - 若目标 Agent 已安装但尚未绑定或配置已过期：展示提醒并提供「同步并继续启动」一键完成绑定后继续执行。
- **设置页手动同步**：在「设置 → Agent 接入」顶部提供「本机 Agent 自动绑定与手动同步」卡片，展示全局唯一 Skill 路径与 4 个 Agent 的 `MCP / 全局 Skill / 指令入口` 三项状态，支持「重新扫描」「手动同步全部 Agent」及单个 Agent 的「同步绑定 / 重新同步 / 解绑」。

### 3.2 四大 Agent 绑定矩阵

全局唯一 Skill 实体路径：`~/.agents/skills/stonemark-ui-workflow/SKILL.md`（附 `.stonemark-managed.json` 记录版本与 SHA-256）。

| Agent | 全局 MCP 配置（不锁死单工作区） | Skill 挂载方式（方案 A） | 全局指令文件（3~5 行锚点块） |
| :--- | :--- | :--- | :--- |
| **Codex** | `~/.codex/config.toml`（TOML `[mcp_servers.stonemark]`） | `~/.codex/skills/stonemark-ui-workflow` 软链/Junction 指向唯一源 | `~/.codex/AGENTS.md` |
| **Claude Code** | `~/.claude.json`（JSON `mcpServers.stonemark`） | `~/.claude/skills/stonemark-ui-workflow` 软链/Junction 指向唯一源 | `~/.claude/CLAUDE.md` |
| **Antigravity** | `~/.gemini/config/mcp_config.json`（JSON `mcpServers.stonemark`） | 原生扫描 `~/.agents/skills/`，无需额外链接 | `~/.gemini/GEMINI.md` |
| **DSH** | `~/.dsh/plugins/stonemark-dsh-connector/`（`package.json` + `cordis.patch.yml`） | `~/.dsh/skills/stonemark-ui-workflow` 软链/Junction 指向唯一源 | `~/.dsh/AGENTS.md` |

> **受限文件系统降级策略**：若目标系统禁止创建软链/联接或目标目录已被用户自有非受管文件占用，绝不粗暴覆盖，也不拷贝副本，而是记为 `degraded`（已关联），直接通过全局指令锚点中的规范路径读取 `~/.agents/skills/stonemark-ui-workflow/SKILL.md`。

### 3.3 幂等与防重复配置保障

1. **JSON 配置（Claude Code / Antigravity）**：解析现有 JSON 后仅更新 `mcpServers.stonemark`，保留其他所有字段并通过临时文件 + `rename` 原子替换；若原文件 JSON 损坏则中止写入并报错提示。
2. **TOML 配置（Codex）**：专用区块解析器提取所有 `[mcp_servers.stonemark]` 及子表 `[mcp_servers.stonemark.*]`，历史重复节自动收敛替换为唯一一份，保留其余 TOML 配置与注释。
3. **DSH 插件目录**：固定目录名 `stonemark-dsh-connector`，覆盖升级原地原子更新，不产生带随机后缀的重复插件目录。
4. **全局指令锚点块**：使用成对标记包裹：
   ```markdown
   <!-- STONEMARK_MANAGED_START:agent-entry v1 -->
   ## StoneMark 协作入口
   - 涉及 UI / 页面 / 原型设计任务时，先阅读并遵循全局 Skill：`~/.agents/skills/stonemark-ui-workflow/SKILL.md`（若项目尚无 Logo、产品布局与配色设计，先分步引导用户选型，再结合 StoneMark 预览与打磨）。
   - 涉及 StoneMark（石标）评审、标注修改或反馈批次时，优先调用 `stonemark` MCP 工具读取冻结上下文与证据。
   <!-- STONEMARK_MANAGED_END:agent-entry -->
   ```
   - 存在 1 段或多段时合并替换为唯一一段；未找到时末尾追加；解绑时整段干净移除；若检测到未闭合半截标记则中止写入保护原有文件。
5. **全量解绑清理**：单个 Agent 解绑仅清理该 Agent 自身配置并标记 `userUnbound = true`；当全部 4 个 Agent 均已解除绑定时，自动清理受管的 `~/.agents/skills/stonemark-ui-workflow/` 目录。

---

## 四、模块与接口索引

- 绑定核心引擎：[src/desktop/agent-bindings.ts](file:///Users/zzc/ai-product/StoneMark/src/desktop/agent-bindings.ts)
- 首次运行产品引导：[src/desktop/ui/onboarding.js](file:///Users/zzc/ai-product/StoneMark/src/desktop/ui/onboarding.js)
- 主进程 IPC 与静默同步：[src/desktop/main.ts](file:///Users/zzc/ai-product/StoneMark/src/desktop/main.ts)（`d18:list-agent-bindings`、`d18:sync-all-agents`、`d18:bind-agent`、`d18:unbind-agent`、`d18:check-agent-launch-readiness`、`d18:agent-bindings-changed`）
- 设置页手动同步面板：[src/desktop/views/settings.js](file:///Users/zzc/ai-product/StoneMark/src/desktop/views/settings.js)
- 执行前缺失提醒：[src/desktop/views/handoff.js](file:///Users/zzc/ai-product/StoneMark/src/desktop/views/handoff.js)
