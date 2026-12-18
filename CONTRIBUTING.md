# 贡献指南

提交前运行 `pnpm typecheck`、`pnpm test`、`pnpm build`。更改浏览器环境、IPC 或签到交互时运行 `pnpm test:e2e`，修改站点适配时再运行 `pnpm test:providers`。

账号身份与签到状态应以同一浏览器 session 的服务端读取为依据。多日失败按资格周期聚合，未知提交先核实。不要使用全局默认 Cookie 或把真实密码、token、profile、trace 提交进 Git。

保持一个主工作区，使用同盘共享依赖缓存。构建前执行空间检查；测试数据只进入项目 scratch。用户数据 runtime 不是缓存。

新增真实站点适配需明确支持的认证方式、周期与失败语义，并提供脱敏响应和最小可复现测试。不要把某个 New API 部署成功推导为全部站点兼容。

日常用户通过 Windows 安装版和应用内更新使用软件。已授权的版本交付应更新版本与发布说明，运行 `pnpm package:win`，再用 `scripts/packaged-smoke.mjs` 验证生成的 `win-unpacked\Identity Hub.exe`。可传 `--previous <旧版 Identity Hub.exe>` 检查旧版数据恢复，传 `--check-update` 检查 GitHub 更新源。冒烟脚本参数是打包应用的可执行文件，不是 NSIS 安装器。

发布时将对应源码提交与版本标签同步到已授权仓库，并在 GitHub 同一版本完整上传安装器、`.exe.blockmap` 和 `latest.yml`。发布后核对公开下载、清单摘要与旧版检测新版；实际下载校验和执行安装升级应分别记录。源码启动脚本仅作开发入口，不作为已交付安装版功能的使用方式。
