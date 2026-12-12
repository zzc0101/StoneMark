# StoneMark UI 真实数据截图走查

- 本次覆盖 19 个路由，1440×900 与 1280×800 各一张，共 38 张 PNG。
- 夹具复制自 samples/orders-r18，并创建 draft、unclaimed、readyForReview 三条真实问题。
- 问题缺失态另做 DOM 检查，不计入截图路由。
- 对比页使用浏览器 Canvas 计算左右首屏差异，differentPixels=142055；result.json 记录数据上下文、检查结果、错误和 stderr。
