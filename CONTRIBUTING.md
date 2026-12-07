# 贡献指南

提交前运行 `pnpm typecheck`、`pnpm test`、`pnpm build`。更改浏览器环境、IPC 或签到交互时运行 `pnpm test:e2e`，修改站点适配时再运行 `pnpm test:providers`。

账号身份与签到状态应以同一浏览器 session 的服务端读取为依据。多日失败按资格周期聚合，未知提交先核实。不要使用全局默认 Cookie 或把真实密码、token、profile、trace 提交进 Git。

保持一个主工作区，使用同盘共享依赖缓存。构建前执行空间检查；测试数据只进入项目 scratch。用户数据 runtime 不是缓存。

新增真实站点适配需明确支持的认证方式、周期与失败语义，并提供脱敏响应和最小可复现测试。不要把某个 New API 部署成功推导为全部站点兼容。
