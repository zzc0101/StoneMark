# StoneMark UI 真实数据截图走查

- 本次覆盖 19 个路由，1440×900 与 1280×800 各一张，共 38 张 PNG。
- 夹具复制自 samples/orders-r18，并创建 draft、unclaimed、readyForReview 三条真实问题。
- 问题缺失态另做 DOM 检查，不计入截图路由。
- result.json 记录数据上下文、检查结果、错误和 stderr；未配置自动像素 diff。
- /share/viewer 使用有效本地令牌并显示只读问题卡；失效令牌空态按钮为“打开 StoneMark”。交接处理中状态 DOM 检查确认隐藏“启动 AI 宿主”。
