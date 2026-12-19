export const LOCALE_STORAGE_KEY = 'stonemark-locale';

export function normalizeLocale(value) {
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'en' || normalized === 'en-us' || normalized.startsWith('en-')) {
      return 'en-US';
    }
  }
  return 'zh-CN';
}

const EXACT_ZH_TO_EN = new Map([
  // Shell, Sidebar & Global Actions
  ['主侧栏', 'Main Sidebar'],
  ['主导航', 'Primary Navigation'],
  ['设置导航', 'Settings Navigation'],
  ['快捷操作', 'Quick Actions'],
  ['石标 StoneMark 首页', 'StoneMark Home'],
  ['StoneMark 首页', 'StoneMark Home'],
  ['订单管理示例', 'Order Management Demo'],
  ['开始评审', 'Get Started'],
  ['体验示例项目', 'Try Demo Project'],
  ['打开本地目录', 'Open Local Folder'],
  ['当前版本', 'Current'],
  ['早上好', 'Good morning'],
  ['下午好', 'Good afternoon'],
  ['晚上好', 'Good evening'],
  ['开始原型评审', 'Start Prototype Review'],
  ['打开本地 HTML 原型，标注修改意见、交接 AI 并在画布上直接验收。', 'Open a local HTML prototype to annotate feedback, hand off to AI, and verify directly on the canvas.'],
  ['示例项目启动失败，请重试或导入本地目录。', 'Failed to open demo project. Please retry or import a local folder.'],
  ['收起侧边栏', 'Collapse sidebar'],
  ['展开侧边栏', 'Expand sidebar'],
  ['搜索', 'Search'],
  ['全局搜索', 'Global Search'],
  ['项目', 'Projects'],
  ['工作台', 'Workbench'],
  ['问题看板', 'Issues'],
  ['流程', 'Flows'],
  ['交付', 'Delivery'],
  ['设置', 'Settings'],
  ['分享', 'Share'],
  ['更多', 'More'],
  ['更多操作', 'More Actions'],
  ['首页', 'Home'],
  ['导入项目', 'Import Project'],
  ['状态与异常', 'States & Recovery'],
  ['快捷键说明', 'Keyboard Shortcuts'],
  ['键盘快捷键', 'Keyboard Shortcuts'],
  ['切换为浅色主题', 'Switch to Light Theme'],
  ['切换为深色主题', 'Switch to Dark Theme'],
  ['亮色', 'Light'],
  ['暗色', 'Dark'],
  ['浅色', 'Light'],
  ['深色', 'Dark'],
  ['跟随系统', 'System'],
  ['语言：切换为 English', 'Language: 简体中文'],
  ['切换语言：English', 'Switch Language: 简体中文'],
  ['关闭', 'Close'],
  ['取消', 'Cancel'],
  ['确认', 'Confirm'],
  ['继续', 'Continue'],
  ['保存', 'Save'],
  ['删除', 'Delete'],
  ['撤销', 'Revoke'],
  ['打开', 'Open'],
  ['查看', 'View'],
  ['刷新', 'Refresh'],
  ['重试', 'Retry'],
  ['选择项目', 'Select Project'],
  ['账户设置（当前版本预留，暂未开放用户管理）', 'Account (Reserved — user management not available in this version)'],
  ['账号入口（当前版本暂未开放用户管理，预留）', 'Account slot (Reserved — user management not available yet)'],
  ['当前版本暂未开放用户管理，此处为账号入口预留', 'User management is not available in this version; this account slot is reserved.'],

  // Boot Splash
  ['StoneMark 正在启动', 'Starting StoneMark'],
  ['石标 · 本地原型评审', 'Local Prototype Review'],
  ['正在连接本地工作区…', 'Connecting to local workspace…'],
  ['准备就绪', 'Ready'],
  ['离线模式就绪', 'Ready (Offline Mode)'],
  ['正在进入工作区…', 'Entering workspace…'],

  // Share Modal & Viewer
  ['本机只读评审分享', 'Local Read-Only Review Share'],
  ['在独立只读窗口中展示当前页面摘要与已发布问题，不会影响当前工作台。仅本机有效，可随时撤销。', 'Opens a read-only summary of the current page and published issues in a separate window without affecting the workbench. Valid locally and revocable anytime.'],
  ['会话有效期', 'Session Expiration'],
  ['有效期', 'Expiration'],
  ['1 天', '1 day'],
  ['7 天（默认）', '7 days (Default)'],
  ['30 天', '30 days'],
  ['创建并在独立窗口打开', 'Create & Open in Window'],
  ['已创建的本机只读会话', 'Created Local Read-Only Sessions'],
  ['正在加载本机分享会话…', 'Loading local share sessions…'],
  ['还没有已创建的本机只读会话。', 'No local read-only share sessions yet.'],
  ['项目只读摘要', 'Project Read-Only Summary'],
  ['已撤销', 'Revoked'],
  ['已过期', 'Expired'],
  ['有效', 'Active'],
  ['已撤销该只读会话。', 'Read-only session revoked.'],
  ['撤销失败，请重试。', 'Failed to revoke session. Please retry.'],
  ['已在独立窗口打开只读评审。', 'Opened read-only review in a separate window.'],
  ['创建只读评审会话失败，请稍后重试。', 'Failed to create read-only review session. Please retry.'],
  ['只读评审', 'Read-Only Review'],
  ['打开石标', 'Open StoneMark'],
  ['撤销分享', 'Revoke Share'],
  ['返回工作台', 'Back to Workbench'],

  // Shortcuts & Command Palette
  ['⌘+滚轮 / + / - / 0', '⌘+Wheel / + / - / 0'],
  ['Ctrl+滚轮 / + / - / 0', 'Ctrl+Wheel / + / - / 0'],
  ['搜索页面与问题', 'Search pages and issues'],
  ['切换页面', 'Switch views'],
  ['缩放或复位画布', 'Zoom or reset canvas'],
  ['保存当前标注', 'Save current annotation'],
  ['快捷取证', 'Quick evidence capture'],
  ['关闭浮层或返回', 'Close overlay or go back'],
  ['搜索页面、项目、问题或命令…', 'Search pages, projects, issues, or commands…'],
  ['搜索页面、项目或问题', 'Search pages, projects, or issues'],
  ['搜索页面、项目或问题…', 'Search pages, projects, or issues…'],
  ['没有匹配的页面或问题', 'No matching pages or issues'],
  ['↑↓ 选择', '↑↓ Select'],
  ['回车打开', 'Enter Open'],
  ['Esc 关闭', 'Esc Close'],
  ['正在加载', 'Loading'],
  ['没有匹配的结果', 'No matching results'],
  ['导航', 'Navigation'],
  ['命令', 'Commands'],
  ['页面', 'Pages'],
  ['问题', 'Issues'],
  ['快速跳转', 'Quick Jump'],

  // Home View
  ['WORKSPACE / 首页', 'WORKSPACE / HOME'],
  ['WORKSPACE / 全项目首页', 'WORKSPACE / GLOBAL HOME'],
  ['上午好，继续你的评审', 'Good morning, continue your review'],
  ['早上好，继续你的评审', 'Good morning, continue your review'],
  ['下午好，继续你的评审', 'Good afternoon, continue your review'],
  ['晚上好，继续你的评审', 'Good evening, continue your review'],
  ['早上好，全局评审概览', 'Good morning, Global Review Overview'],
  ['下午好，全局评审概览', 'Good afternoon, Global Review Overview'],
  ['晚上好，全局评审概览', 'Good evening, Global Review Overview'],
  ['早上好，全局数据洞察', 'Good morning, Global Insights'],
  ['下午好，全局数据洞察', 'Good afternoon, Global Insights'],
  ['晚上好，全局数据洞察', 'Good evening, Global Insights'],
  ['总览', 'Overview'],
  ['洞察', 'Insights'],
  ['首页视图', 'Home View'],
  ['统计周期', 'Time Range'],
  ['近 7 天', 'Last 7d'],
  ['近 14 天', 'Last 14d'],
  ['继续上次评审', 'Resume Last Review'],
  ['继续最近一次评审，或查看待验收问题。', 'Resume your latest review or inspect issues awaiting verification.'],
  ['打开一个本地 HTML 原型目录，开始你的第一次评审。', 'Open a local HTML prototype folder to start your first review.'],
  ['打开一个本地 HTML 原型目录，开始你的第一次跨项目评审。', 'Open a local HTML prototype folder to start your first cross-project review.'],
  ['打开项目', 'Open Project'],
  ['分享链接', 'Share Link'],
  ['继续上次的评审', 'Resume Last Review'],
  ['还没有打开项目', 'No Project Open Yet'],
  ['打开项目后会在这里保留页面和问题进度。', 'Your recent page and issue progress will appear here once a project is opened.'],
  ['继续评审', 'Continue Review'],
  ['选择本机 HTML 原型目录，扫描页面并登记入口。', 'Choose a local HTML prototype folder to scan pages and register entry points.'],
  ['选择文件夹…', 'Choose Folder…'],
  ['从分享链接打开', 'Open from Share Link'],
  ['粘贴同事发来的评审链接，直接进入问题看板。', 'Paste a review link from a teammate to jump straight to the issue board.'],
  ['粘贴链接…', 'Paste Link…'],
  ['最近项目', 'Recent Projects'],
  ['最近打开的项目', 'Recently Opened Projects'],
  ['查看全部', 'View All'],
  ['查看全部项目 →', 'View All Projects →'],
  ['查看全部流程 →', 'View All Flows →'],
  ['进入问题看板 →', 'Open Issue Board →'],
  ['前往工作台', 'Go to Workbench'],
  ['从模板开始', 'Start from Template'],
  ['当前项目概览', 'Current Project Overview'],
  ['全部项目 / 活跃', 'All Projects / Active'],
  ['全局待处理 / AI 处理中', 'Open / In AI'],
  ['等你人工验收', 'Awaiting Verification'],
  ['整体闭环率 / 平均耗时', 'Close Rate / Avg. Time'],
  ['闭环率', 'Close Rate'],
  ['全项目问题状态分布', 'Issue Status Distribution'],
  ['跨项目实时状态构成，悬停查看明细', 'Live cross-project status breakdown'],
  ['已通过验收', 'Verified & Passed'],
  ['待人工验收', 'Awaiting Review'],
  ['AI 修复处理中', 'AI Processing'],
  ['待提交 / 退回', 'Draft / Returned'],
  ['全项目每日新增问题 vs 人工验收通过', 'Daily created vs. manually passed across projects'],
  ['新增', 'Created'],
  ['通过', 'Passed'],
  ['新增（柱）', 'Created (Bar)'],
  ['验收通过（线）', 'Passed (Line)'],
  ['各项目评审进度对比', 'Project Review Progress'],
  ['按未闭环量排序，点击可直接进入项目工作台', 'Sorted by open issues; click to open workbench'],
  ['全局流程回放健康度', 'Global Flow Replay Health'],
  ['全局问题优先级构成', 'Global Priority Breakdown'],
  ['高优先级', 'High Priority'],
  ['中优先级', 'Medium Priority'],
  ['低优先级', 'Low Priority'],
  ['跨项目待验收队列', 'Cross-Project Review Queue'],
  ['去验收', 'Verify'],
  ['当前暂无跨项目待验收问题。', 'No cross-project issues awaiting verification.'],
  ['点击直达问题看板 →', 'Click to open Issue Board →'],
  ['当前无待验收项', 'No items awaiting review'],
  ['无高优先级积压', 'No high-priority backlog'],
  ['暂无耗时', 'No timing data'],
  ['新增问题（柱）与验收通过（线）的收敛关系', 'Convergence of newly created issues vs. passed reviews'],
  ['近 28 天评审活跃热力', '28-Day Review Activity Heatmap'],
  ['所有项目的标注、修复与验收总频次', 'Total annotations, fixes, and verifications across projects'],
  ['低活跃', 'Less'],
  ['高活跃', 'More'],
  ['AI 协同闭环耗时分布', 'AI Collaboration Close-Time Distribution'],
  ['从提交标注到人工验收通过的耗时区间', 'Time from draft submission to manual approval'],
  ['各项目问题负载排行', 'Project Issue Load Ranking'],
  ['点击项目条可直接进入该工作台', 'Click any project bar to open its workbench'],
  ['流程回归与质量指标', 'Flow Regression & Quality Metrics'],
  ['全项目核心交互流程与优先级收敛进度', 'Core replay flows & priority closure progress'],
  ['快速切换项目：', 'Quick Switch:'],
  ['本机服务正常', 'Local Service Ready'],
  ['本机服务未就绪', 'Local Service Not Ready'],
  ['还没有已登记项目', 'No Registered Projects Yet'],
  ['打开一个本地 HTML 原型目录或从内置模板创建项目，首页将自动汇总全部项目的评审与回放数据。', 'Open a local HTML prototype folder or start from a template to view aggregated review and replay insights here.'],
  ['暂无跨项目问题记录', 'No Issues Recorded Yet'],
  ['当前项目还没有评审问题，进入工作台开始标注后这里会自动生成统计图表。', 'No review issues found across projects yet. Start annotating in the workbench to populate live charts.'],
  ['暂无已录制流程', 'No Recorded Flows Yet'],
  ['暂无已闭环耗时样本', 'No closed issue timing samples yet'],
  ['暂无数据', 'No data'],
  ['暂无项目数据', 'No project data yet'],
  ['暂无最近项目', 'No recent projects yet'],
  ['查看流程 →', 'Flows →'],
  ['中位数 — · 暂无数据', 'Median — · No data'],
  ['当前尚未登记本地项目，图表均显示为 0 · 点击「打开项目」开始你的第一次评审', 'No local projects registered yet — charts show 0. Click "Open Project" to start your first review.'],
  ['整体评审闭环率 0% · 暂无项目与评审数据', 'Global close rate 0% · No project or review data yet'],
  ['当前尚未登记本地项目，所有图表均以 0 基线完整展示；点击「打开项目」开始评审后会自动汇聚指标。', 'No local projects are registered yet; all charts display a 0 baseline. Open a project to start collecting metrics.'],
  ['待处理', 'Pending'],
  ['已通过', 'Passed'],
  ['平均处理', 'Avg. Resolution'],
  ['草稿与退回问题', 'Draft & returned issues'],
  ['已完成人工验收', 'Manually verified'],
  ['从提出到验收通过', 'From reported to passed'],
  ['本机服务', 'Local Service'],
  ['已就绪', 'Ready'],
  ['未就绪', 'Not Ready'],
  ['检查中', 'Checking'],
  ['不可用', 'Unavailable'],
  ['查看诊断', 'Diagnostics'],
  ['等你验收', 'Awaiting Verification'],
  ['暂无待验收问题。', 'No issues awaiting verification.'],
  ['打开问题看板', 'Open Issue Board'],
  ['最近动态', 'Recent Activity'],
  ['最近还没有动态', 'No Recent Activity'],
  ['打开项目后会记录页面、问题与验收进度', 'Pages, issues, and verification activity will appear here once a project is opened.'],
  ['已打开当前页面', 'Current page open'],
  ['最近', 'Recent'],
  ['暂无已登记页面', 'No registered pages'],
  ['内置演示', 'Built-in Demo'],
  ['还没有最近项目', 'No recent projects yet'],

  // Workbench, Annotate, Recording, Present
  ['后退', 'Back'],
  ['前进', 'Forward'],
  ['默认场景', 'Default Scenario'],
  ['演示场景', 'Scenario'],
  ['修订版本', 'Revision'],
  ['预览视口', 'Preview Viewport'],
  ['自适应', 'Responsive'],
  ['桌面 1440', 'Desktop 1440'],
  ['手机 390', 'Mobile 390'],
  ['桌面', 'Desktop'],
  ['手机', 'Mobile'],
  ['自定义', 'Custom'],
  ['工作台模式', 'Workbench Mode'],
  ['浏览', 'Browse'],
  ['标注', 'Annotate'],
  ['录制', 'Record'],
  ['演示', 'Present'],
  ['抓手', 'Hand'],
  ['退出抓手', 'Exit Hand'],
  ['画布缩放与抓手', 'Canvas Zoom & Hand'],
  ['画布缩放', 'Canvas Zoom'],
  ['画布抓手模式', 'Canvas Hand Mode'],
  ['缩小画布', 'Zoom Out'],
  ['放大画布', 'Zoom In'],
  ['重置画布缩放', 'Reset Canvas Zoom'],
  ['缩小画布（Ctrl+-）', 'Zoom Out (Ctrl+-)'],
  ['放大画布（Ctrl++）', 'Zoom In (Ctrl++)'],
  ['重置画布缩放（Ctrl+0）', 'Reset Canvas Zoom (Ctrl+0)'],
  ['缩小画布（⌘+-）', 'Zoom Out (⌘+-)'],
  ['放大画布（⌘++）', 'Zoom In (⌘++)'],
  ['重置画布缩放（⌘+0）', 'Reset Canvas Zoom (⌘+0)'],
  ['缩小画布（Ctrl+滚轮向下 或 Ctrl+-）', 'Zoom Out (Ctrl+Wheel Down or Ctrl+-)'],
  ['缩小画布（⌘+滚轮向下 或 ⌘+-）', 'Zoom Out (⌘+Wheel Down or ⌘+-)'],
  ['放大画布（Ctrl+滚轮向上 或 Ctrl++）', 'Zoom In (Ctrl+Wheel Up or Ctrl++)'],
  ['放大画布（⌘+滚轮向上 或 ⌘++）', 'Zoom In (⌘+Wheel Up or ⌘++)'],
  ['当前画布比例，点击恢复适应窗口（Ctrl+滚轮缩放，Ctrl+0 复位）', 'Current canvas zoom, click to fit window (Ctrl+Wheel to zoom, Ctrl+0 to reset)'],
  ['当前画布比例，点击恢复适应窗口（⌘+滚轮缩放，⌘+0 复位）', 'Current canvas zoom, click to fit window (⌘+Wheel to zoom, ⌘+0 to reset)'],
  ['切换抓手模式（开启后可直接滚轮缩放与拖动画布，Esc 退出）', 'Toggle Hand mode (plain wheel zooms & drag pans; Esc exits)'],
  ['切换画布抓手模式：滚轮直接缩放、左键拖动画布（按 Esc 返回交互）', 'Toggle canvas hand mode: wheel to zoom, drag to pan (Esc to exit)'],
  ['重置视图', 'Reset View'],
  ['重置画布缩放和平移到适应窗口', 'Reset canvas zoom and pan to fit window'],
  ['正在加载页面…', 'Loading page…'],
  ['适应窗口', 'Fit'],
  ['已平移', 'Panned'],
  ['缩放', 'Zoom'],
  ['在浏览器打开', 'Open in Browser'],
  ['刷新修订', 'Refresh Revisions'],
  ['刷新版本', 'Refresh Versions'],
  ['切换原型版本', 'Switch Prototype Version'],
  ['收起右侧标注面板', 'Collapse annotation panel'],
  ['展开右侧标注面板', 'Expand annotation panel'],
  ['打开一个项目，开始画布评审', 'Open a project to start canvas review'],
  ['选择本地 HTML 原型目录即可浏览、标注问题并交接 AI，或先打开示例项目体验完整闭环。', 'Choose a local HTML prototype folder to browse, annotate, and hand off to AI, or try the demo project.'],
  ['打开项目后即可管理交互流程', 'Open a project to manage interactive flows'],
  ['选择本地 HTML 原型目录开始录制与回放关键路径，或直接打开示例项目体验完整流程。', 'Choose a local HTML prototype folder to record and replay key paths, or try the demo project.'],
  ['设为演示基线', 'Set as Baseline'],
  ['打开演示基线', 'Open Baseline'],
  ['保存截图', 'Save Screenshot'],
  ['刷新预览', 'Reload Preview'],
  ['Ctrl+滚轮或空白处滚轮缩放 · 空格/中键拖动画布 · 双击空白处复位', 'Ctrl+Wheel or scroll backdrop to zoom · Space/Middle-drag to pan · Double-click backdrop to reset'],
  ['⌘+滚轮或空白处滚轮缩放 · 空格/中键拖动画布 · 双击空白处复位', '⌘+Wheel or scroll backdrop to zoom · Space/Middle-drag to pan · Double-click backdrop to reset'],
  ['⌘+滚轮或双指捏合缩放 · 空格+拖动画布 · 双击空白处复位', '⌘+Wheel or pinch to zoom · Space+Drag to pan · Double-click backdrop to reset'],
  ['抓手模式：滚轮直接缩放 · 左键拖动画布 · 按 Esc 退出', 'Hand mode: Wheel to zoom · Drag to pan · Press Esc to exit'],
  ['抓手模式：直接滚轮缩放 · 左键拖动画布 · 双击空白处复位 · Esc 退出', 'Hand mode: Wheel to zoom · Drag to pan · Double-click backdrop to reset · Esc exits'],
  ['本次问题', 'Session Issues'],
  ['勾选已保存的问题后交给 AI', 'Select saved issues to hand off to AI'],
  ['还没有待提交的问题', 'No Pending Issues Yet'],
  ['切换到标注模式记录一条问题。', 'Switch to Annotate mode to capture an issue.'],
  ['开始标注', 'Start Annotating'],
  ['尚未选择问题', 'No issues selected'],
  ['打开一个已登记工作区后即可开始评审。', 'Open a registered workspace to begin reviewing.'],
  ['还没有打开工作区', 'No Workspace Open'],
  ['选择目标', 'Select Target'],
  ['框选区域', 'Select Region'],
  ['整页', 'Full Page'],
  ['圈注', 'Circle'],
  ['箭头', 'Arrow'],
  ['文字', 'Text'],
  ['高亮', 'Highlight'],
  ['笔迹', 'Freehand'],
  ['遮盖', 'Redact'],
  ['重新定位', 'Relocate'],
  ['保存草稿', 'Save Draft'],
  ['想怎么改', 'Expected Change'],
  ['实际表现', 'Actual Behavior'],
  ['严重程度', 'Severity'],
  ['复现步骤', 'Reproduction Steps'],
  ['添加附件', 'Add Attachment'],
  ['普通', 'Normal'],
  ['低', 'Low'],
  ['高', 'High'],
  ['阻塞', 'Blocking'],
  ['开始录制', 'Start Recording'],
  ['暂停录制', 'Pause Recording'],
  ['继续录制', 'Resume Recording'],
  ['停止录制', 'Stop Recording'],
  ['录制流程', 'Record Flow'],
  ['演示模式', 'Presentation Mode'],
  ['退出演示', 'Exit Presentation'],

  // Projects
  ['我的项目', 'My Projects'],
  ['项目管理', 'Project Management'],
  ['项目模板', 'Project Templates'],
  ['回收站', 'Trash'],
  ['活动项目', 'Active Projects'],
  ['已归档', 'Archived'],
  ['新建项目', 'New Project'],
  ['打开目录', 'Open Folder'],
  ['归档项目', 'Archive Project'],
  ['取消归档', 'Unarchive'],
  ['移入回收站', 'Move to Trash'],
  ['恢复项目', 'Restore Project'],
  ['永久移除登记', 'Remove Permanently'],
  ['存为模板', 'Save as Template'],
  ['创建项目目录', 'Create Project Folder'],
  ['重新定位目录', 'Relocate Folder'],
  ['页面清单', 'Registered Pages'],
  ['待登记页面', 'Unregistered Pages'],
  ['登记页面', 'Register Page'],
  ['默认模块', 'Default Module'],
  ['当前页面', 'Current Page'],

  // Board, Issues, Compare, Flows, Handoff, Delivery
  ['全部问题', 'All Issues'],
  ['全部', 'All'],
  ['草稿', 'Draft'],
  ['待提交', 'Draft'],
  ['待领取', 'Unclaimed'],
  ['处理中', 'Processing'],
  ['待重新定位', 'Needs Relocation'],
  ['等待修订', 'Waiting Revision'],
  ['待继续', 'Continuable'],
  ['待复验', 'Ready for Review'],
  ['待验收', 'Ready for Review'],
  ['已退回', 'Returned'],
  ['问题详情', 'Issue Detail'],
  ['验收对比', 'Verification Compare'],
  ['人工通过', 'Approve'],
  ['退回问题', 'Return Issue'],
  ['查看修改对比', 'View Diff Comparison'],
  ['在画布手动复验', 'Verify in Canvas'],
  ['流程与回放', 'Flows & Replay'],
  ['交互流程', 'Interactive Flows'],
  ['录制真实操作路径与检查点，在独立环境中一键回放验证。', 'Record real user flows and checkpoints, then replay and verify them in isolation.'],
  ['录制交互流程', 'Record Interactive Flow'],
  ['在画布中直接操作原型，自动记录关键步骤与检查点。', 'Interact directly with the prototype on the canvas to capture steps and checkpoints automatically.'],
  ['已保存流程', 'Saved Flows'],
  ['独立回放', 'Standalone Replay'],
  ['交给 AI', 'Hand Off to AI'],
  ['AI 协同交接', 'AI Handoff'],
  ['打包问题与冻结证据交给编码助手，追踪修复进度并就地对比验收。', 'Package issues and frozen evidence for your coding assistant, track progress, and verify diffs inline.'],
  ['AI 接入', 'AI Integration'],
  ['原对话继续', 'Continue in Chat'],
  ['MCP配置', 'MCP Config'],
  ['MCP 配置', 'MCP Config'],
  ['连接诊断', 'Diagnostics'],
  ['复制交接指令', 'Copy Handoff Prompt'],
  ['复制 MCP 配置', 'Copy MCP Config'],
  ['导出与评审包', 'Export & Review Bundles'],
  ['交付与导出', 'Delivery & Export'],
  ['导出可独立运行的离线原型，或打包评审记录与工作区备份。', 'Export standalone offline prototypes or package review bundles and workspace backups.'],
  ['交付与备份', 'Delivery & Backup'],
  ['按处理阶段追踪标注问题、冻结证据与人工验收状态。', 'Track annotated issues, frozen evidence, and manual verification by stage.'],
  ['关联本地原型目录，评审记录与流程数据独立保存，不修改源文件。', 'Link local prototype folders while keeping review records and flows separate from source files.'],
  ['管理主题外观、默认画布视口、AI 助手接入与本机服务状态。', 'Manage theme, default canvas viewport, AI assistant integration, and local service status.'],
  ['原型导出', 'Prototype Export'],
  ['评审包 / 备份', 'Review Bundle / Backup'],
  ['导入 / 恢复', 'Import / Restore'],
  ['预检导出', 'Preflight Export'],
  ['导出原型 ZIP', 'Export Prototype ZIP'],
  ['导出评审包', 'Export Review Bundle'],
  ['导出完整备份', 'Export Full Backup'],

  // Settings
  ['设置与诊断', 'Settings & Diagnostics'],
  ['设置分区', 'Settings Sections'],
  ['常规', 'General'],
  ['诊断', 'Diagnostics'],
  ['主题', 'Theme'],
  ['界面语言', 'Language'],
  ['选择应用显示语言，将同步更新界面与顶部菜单栏。', 'Choose the display language for the interface and top application menu bar.'],
  ['应用级默认偏好', 'App Default Preferences'],
  ['保存于本机桌面偏好，新项目或未单独配置的项目将继承这些默认值。', 'Saved locally for this desktop app; new or unconfigured projects inherit these defaults.'],
  ['应用级默认视口', 'Default App Viewport'],
  ['应用级默认缩放', 'Default App Zoom'],
  ['默认 AI 宿主', 'Default AI Host'],
  ['保存应用偏好', 'Save App Preferences'],
  ['应用级默认偏好已保存。', 'App default preferences saved.'],
  ['应用偏好保存失败，请重试。', 'Failed to save app preferences. Please retry.'],
  ['当前项目网络设置', 'Current Project Network Settings'],
  ['允许的网络来源', 'Allowed Network Origins'],
  ['每行一个 HTTP(S) 来源', 'One HTTP(S) origin per line'],
  ['保存设置', 'Save Settings'],
  ['设置已保存。', 'Settings saved.'],
  ['解析预览默认值', 'Resolve Preview Defaults'],
  ['项目默认视口与入口', 'Project Default Viewport & Entry'],
  ['打开 AI 接入', 'Open AI Integration'],
  ['关于', 'About'],
  ['石标 StoneMark 本机评审工作台', 'StoneMark Local Prototype Review Workbench'],
  ['版本 0.1.0 · 本地桌面交付版', 'Version 0.1.0 · Local Desktop Edition'],
  ['服务状态', 'Service Status'],
  ['存储用量', 'Storage Usage'],
  ['预览恢复', 'Preview Recovery'],
  ['重开当前页', 'Reopen Current Page'],
  ['从入口重开', 'Reopen Entry Page'],
  ['重试桌面服务', 'Retry Desktop Service'],
  ['打开一个已登记工作区后可编辑工作区设置。', 'Open a registered workspace to edit workspace settings.'],
  ['宽', 'Width'],
  ['高', 'Height'],
  ['当前没有诊断信息。', 'No diagnostics available.'],
  ['状态：', 'Status: '],
]);

const PATTERN_ZH_TO_EN = [
  [/^快捷键\s+(.+?)\s+可全局搜索页面与问题$/u, (_m, k) => `Press ${k} to search pages and issues`],
  [/^当前项目网络设置\s*·\s*(.+)$/u, (_m, name) => `Project Network Settings · ${name}`],
  [/^已应用主题：(.+)$/u, (_m, theme) => `Theme applied: ${EXACT_ZH_TO_EN.get(theme) || theme}`],
  [/^已切换界面语言为：(.+)$/u, (_m, lang) => `Language switched to: ${lang}`],
  [/^桌面\s+(\d+)\s*×\s*(\d+)(.*)$/u, (_m, w, h, rest) => `Desktop ${w} × ${h}${translateInlineTail(rest)}`],
  [/^手机\s+(\d+)\s*×\s*(\d+)(.*)$/u, (_m, w, h, rest) => `Mobile ${w} × ${h}${translateInlineTail(rest)}`],
  [/^自定义\s+(\d+)\s*×\s*(\d+)(.*)$/u, (_m, w, h, rest) => `Custom ${w} × ${h}${translateInlineTail(rest)}`],
  [/^自适应\s+(\d+)\s*×\s*(\d+)(.*)$/u, (_m, w, h, rest) => `Responsive ${w} × ${h}${translateInlineTail(rest)}`],
  [/^(\S+)\s*·\s*继续最近一次评审，或查看待验收问题。$/u, (_m, name) => `${name} · Resume your latest review or inspect issues awaiting verification.`],
  [/^当前页面：(.+?)\s*·\s*(\d+)\s*个页面已登记$/u, (_m, page, count) => `Current page: ${EXACT_ZH_TO_EN.get(page) || page} · ${count} registered pages`],
  [/^(\d+)\s*个可预览页面$/u, (_m, n) => `${n} previewable pages`],
  [/^(\d+)\s*个页面已登记$/u, (_m, n) => `${n} registered pages`],
  [/^共\s*(\d+)\s*条记录$/u, (_m, n) => `${n} total records`],
  [/^待处理\s*(\d+)$/u, (_m, n) => `${n} pending`],
  [/^待提交\s*(\d+)$/u, (_m, n) => `${n} draft`],
  [/^AI\s*处理中\s*(\d+)$/u, (_m, n) => `${n} in AI`],
  [/^待验收\s*(\d+)$/u, (_m, n) => `${n} to verify`],
  [/^待验收\s*(\d+)\s*条$/u, (_m, n) => `${n} awaiting verification`],
  [/^已选择\s*(\d+)\s*条问题$/u, (_m, n) => `${n} issue${Number(n) === 1 ? '' : 's'} selected`],
  [/^交给\s+([A-Za-z0-9 _-]+)\s*\((\d+)\)$/u, (_m, host, n) => `Send to ${host.trim()} (${n})`],
  [/^交给\s+([A-Za-z0-9 _-]+)$/u, (_m, host) => `Send to ${host.trim()}`],
  [/^(\d+)\s*分钟$/u, (_m, n) => `${n} min`],
  [/^(\d+)\s*字节$/u, (_m, n) => `${n} B`],
  [/^(\d+)\s*条问题\s*·\s*有效期至\s*(.+)$/u, (_m, n, dt) => `${n} issues · Expires ${dt}`],
  [/^(.+?)正在预览$/u, (_m, name) => `Previewing ${EXACT_ZH_TO_EN.get(name.trim()) || name.trim()}`],
  [/^预览与工作区能力可用\s*·\s*(.+)$/u, (_m, env) => `Preview & workspace ready · ${env}`],
  [/^(\d{4}\/\d{1,2}\/\d{1,2})\s*打开$/u, (_m, dt) => `Opened ${dt}`],
  [/^([A-Za-z0-9_-]+)（基线）$/u, (_m, rev) => `${rev} (Baseline)`],
  [/^第\s*(\d+)\s*版（基线）\s*·\s*最新$/u, (_m, n) => `v${n} (Baseline) · Latest`],
  [/^第\s*(\d+)\s*版（基线）$/u, (_m, n) => `v${n} (Baseline)`],
  [/^第\s*(\d+)\s*版\s*·\s*最新$/u, (_m, n) => `v${n} · Latest`],
  [/^第\s*(\d+)\s*版\s*·\s*(.+)$/u, (_m, n, rest) => `v${n} · ${rest}`],
  [/^第\s*(\d+)\s*版$/u, (_m, n) => `v${n}`],
  [/^修订\s+([A-Za-z0-9_-]+)$/u, (_m, rev) => `Revision ${rev}`],
  [/^已将\s*(.+?)\s*设为演示基线$/u, (_m, rev) => `Set ${translateText(rev, 'en-US')} as presentation baseline`],
  [/^已切换到「(.+)」$/u, (_m, name) => `Switched to "${translateText(name, 'en-US')}"`],
  [/^已打开「(.+)」$/u, (_m, name) => `Opened "${translateText(name, 'en-US')}"`],
  [/^(\d+)\s*项待验收$/u, (_m, n) => `${n} awaiting verification`],
  [/^服务状态：(.+)$/u, (_m, rest) => `Service status: ${EXACT_ZH_TO_EN.get(rest.trim()) || rest.trim()}`],
  [/^存储用量：(.+)$/u, (_m, rest) => `Storage usage: ${translateText(rest.trim(), 'en-US')}`],
  [/^待验收：(.+)$/u, (_m, rest) => `Awaiting verification: ${rest}`],
  [/^近\s*(\d+)\s*天评审与验收趋势$/u, (_m, n) => `Last ${n}d Review & Approval Trend`],
  [/^全项目评审吞吐趋势（近\s*(\d+)\s*天）$/u, (_m, n) => `Global Review Throughput (Last ${n}d)`],
  [/^连续活跃\s*(\d+)\s*天$/u, (_m, n) => `${n}d streak`],
  [/^总计\s*(\d+)$/u, (_m, n) => `Total ${n}`],
  [/^共\s*(\d+)\s*个$/u, (_m, n) => `${n} total`],
  [/^(\d+)\s*个本周活跃$/u, (_m, n) => `${n} active in 7d`],
  [/^共\s*(\d+)\s*条累计评审记录$/u, (_m, n) => `${n} total review issues`],
  [/^已验收通过\s*(\d+)\s*条$/u, (_m, n) => `${n} verified & passed`],
  [/^分布在\s*(\d+)\s*个项目$/u, (_m, n) => `Across ${n} project${Number(n) === 1 ? '' : 's'}`],
  [/^含\s*(\d+)\s*条高优先级问题$/u, (_m, n) => `${n} high-priority open`],
  [/^未闭环\s*(\d+)$/u, (_m, n) => `${n} open`],
  [/^高优\s*(\d+)$/u, (_m, n) => `High ${n}`],
  [/^跨项目待验收队列（(\d+)）$/u, (_m, n) => `Cross-Project Review Queue (${n})`],
  [/^流程通过：(\d+)\/(\d+)$/u, (_m, p, t) => `Flows passed: ${p}/${t}`],
  [/^整体评审闭环率\s*0%\s*·\s*已登记\s*(\d+)\s*个项目$/u, (_m, n) => `Global close rate 0% · ${n} project${Number(n) === 1 ? '' : 's'} registered`],
];

function translateInlineTail(tail) {
  if (!tail) return '';
  return tail
    .replace(/适应窗口/gu, 'Fit')
    .replace(/已平移/gu, 'Panned');
}

export function translateText(raw, locale = getLocale()) {
  if (locale !== 'en-US' || typeof raw !== 'string') return raw;
  const trimmed = raw.trim();
  if (!trimmed) return raw;
  const exact = EXACT_ZH_TO_EN.get(trimmed);
  if (exact) return raw.replace(trimmed, exact);
  for (const [pattern, formatter] of PATTERN_ZH_TO_EN) {
    const match = trimmed.match(pattern);
    if (match) {
      const translated = formatter(...match);
      return raw.replace(trimmed, translated);
    }
  }
  return raw;
}

const listeners = new Set();
let currentLocale = readInitialLocale();

export function readInitialLocale(win = globalThis.window, doc = globalThis.document, storage = globalThis.localStorage) {
  try {
    const q = new URLSearchParams(win?.location?.search || '').get('locale');
    if (q) return normalizeLocale(q);
  } catch { /* ignore */ }
  const attr = doc?.documentElement?.dataset?.locale;
  if (attr) return normalizeLocale(attr);
  try {
    const stored = storage?.getItem?.(LOCALE_STORAGE_KEY);
    if (stored) return normalizeLocale(stored);
  } catch { /* ignore */ }
  return 'zh-CN';
}

export function getLocale() {
  return currentLocale;
}

export function isEnglish(locale = currentLocale) {
  return normalizeLocale(locale) === 'en-US';
}

export function t(zh, en, locale = currentLocale) {
  return isEnglish(locale) ? en : zh;
}

export function onLocaleChange(callback) {
  if (typeof callback !== 'function') return () => {};
  listeners.add(callback);
  return () => listeners.delete(callback);
}

export function applyDocumentLocale(locale, doc = globalThis.document, win = globalThis.window) {
  const normalized = normalizeLocale(locale);
  if (doc?.documentElement) {
    doc.documentElement.lang = normalized === 'en-US' ? 'en' : 'zh-CN';
    doc.documentElement.dataset.locale = normalized;
  }
  try {
    const params = new URLSearchParams(win?.location?.search || '');
    if (params.has('locale') && typeof win?.history?.replaceState === 'function') {
      params.set('locale', normalized);
      const nextSearch = params.toString();
      win.history.replaceState(win.history.state, '', `${win.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${win.location.hash}`);
    }
  } catch { /* ignore */ }
}

export function setLocale(value, options = {}) {
  const { persist = true, syncIpc = true, storage = globalThis.localStorage, doc = globalThis.document, win = globalThis.window } = options;
  const next = normalizeLocale(value);
  const changed = next !== currentLocale;
  currentLocale = next;
  if (persist) {
    try { storage?.setItem?.(LOCALE_STORAGE_KEY, next); } catch { /* ignore */ }
  }
  applyDocumentLocale(next, doc, win);
  if (syncIpc) {
    try { win?.stonemarkDesktop?.setLocalePreference?.(next)?.catch?.(() => undefined); } catch { /* ignore */ }
  }
  if (changed) {
    for (const cb of [...listeners]) {
      try { cb(next); } catch { /* ignore */ }
    }
  }
  return next;
}

const TRANSLATABLE_ATTRS = ['title', 'aria-label', 'placeholder'];

export function installDomAutoTranslator(root, { win = globalThis.window } = {}) {
  if (!root || typeof MutationObserver === 'undefined') {
    return { refresh() {}, destroy() {} };
  }
  const originalText = new WeakMap();
  const originalAttrs = new WeakMap();
  let applying = false;

  const shouldSkipElement = (el) => {
    if (!el || el.nodeType !== 1) return false;
    const tag = el.tagName;
    return tag === 'SCRIPT' || tag === 'STYLE' || tag === 'CODE' || tag === 'PRE' || tag === 'TEXTAREA' || tag === 'INPUT' || el.hasAttribute?.('data-i18n-ignore');
  };

  const processTextNode = (node, locale) => {
    if (!node || node.nodeType !== 3) return;
    if (shouldSkipElement(node.parentElement)) return;
    const current = node.nodeValue ?? '';
    if (locale === 'en-US') {
      if (!originalText.has(node)) {
        const translated = translateText(current, 'en-US');
        if (translated !== current) {
          originalText.set(node, current);
          node.nodeValue = translated;
        }
      } else {
        const orig = originalText.get(node);
        const expected = translateText(orig, 'en-US');
        if (current !== expected) {
          const translated = translateText(current, 'en-US');
          if (translated !== current) {
            originalText.set(node, current);
            node.nodeValue = translated;
          }
        }
      }
    } else if (originalText.has(node)) {
      const orig = originalText.get(node);
      if (current === translateText(orig, 'en-US')) {
        node.nodeValue = orig;
      }
      originalText.delete(node);
    }
  };

  const processAttributes = (el, locale) => {
    if (!el || el.nodeType !== 1 || el.hasAttribute?.('data-i18n-ignore')) return;
    let stored = originalAttrs.get(el);
    for (const attr of TRANSLATABLE_ATTRS) {
      if (!el.hasAttribute(attr)) continue;
      const val = el.getAttribute(attr) ?? '';
      if (locale === 'en-US') {
        const prevOrig = stored?.get(attr);
        if (prevOrig === undefined) {
          const translated = translateText(val, 'en-US');
          if (translated !== val) {
            if (!stored) { stored = new Map(); originalAttrs.set(el, stored); }
            stored.set(attr, val);
            el.setAttribute(attr, translated);
          }
        } else if (val !== translateText(prevOrig, 'en-US')) {
          const translated = translateText(val, 'en-US');
          if (translated !== val) {
            stored.set(attr, val);
            el.setAttribute(attr, translated);
          }
        }
      } else if (stored?.has(attr)) {
        const orig = stored.get(attr);
        if (val === translateText(orig, 'en-US')) {
          el.setAttribute(attr, orig);
        }
        stored.delete(attr);
      }
    }
  };

  const walk = (node, locale) => {
    if (!node) return;
    if (node.nodeType === 3) {
      processTextNode(node, locale);
      return;
    }
    if (node.nodeType === 1) {
      processAttributes(node, locale);
      if (shouldSkipElement(node)) return;
      for (const child of node.childNodes) walk(child, locale);
    }
  };

  const refresh = (locale = getLocale()) => {
    applying = true;
    try {
      walk(root, locale);
    } finally {
      applying = false;
    }
  };

  const observer = new MutationObserver((records) => {
    if (applying || getLocale() !== 'en-US') return;
    applying = true;
    try {
      for (const rec of records) {
        if (rec.type === 'characterData') {
          processTextNode(rec.target, 'en-US');
        } else if (rec.type === 'attributes') {
          processAttributes(rec.target, 'en-US');
        } else if (rec.type === 'childList') {
          for (const added of rec.addedNodes) walk(added, 'en-US');
        }
      }
    } finally {
      applying = false;
    }
  });

  const syncObserver = (locale) => {
    observer.disconnect();
    refresh(locale);
    if (locale === 'en-US') {
      observer.observe(root, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
        attributeFilter: TRANSLATABLE_ATTRS,
      });
    }
  };

  const unsub = onLocaleChange(syncObserver);
  syncObserver(getLocale());

  return {
    refresh: () => refresh(getLocale()),
    destroy() {
      unsub();
      observer.disconnect();
    },
  };
}
