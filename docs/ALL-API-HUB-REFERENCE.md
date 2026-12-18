# All API Hub 余额总览参考与实现边界

核查日期：2026-12-17（北京时间）。用户提供的截图为 All API Hub v4.14.0。

## 已核实的项目

- 仓库：[qixing-jk/all-api-hub](https://github.com/qixing-jk/all-api-hub)。
- 对照版本：[v4.14.0](https://github.com/qixing-jk/all-api-hub/tree/d64c9df9ede6bb678ed9fc19897e03845f964dbd)，提交 `d64c9df9ede6bb678ed9fc19897e03845f964dbd`。
- [许可证](https://github.com/qixing-jk/all-api-hub/blob/d64c9df9ede6bb678ed9fc19897e03845f964dbd/LICENSE)：GNU AGPL v3。该项目是浏览器扩展，管理多个 AI 中转／供应商账号及余额、用量、签到和密钥。

本次读取公开仓库元数据、该版本许可证、余额汇总组件、资产分组、刷新结果接受逻辑与余额历史文档。没有安装扩展、导入个人扩展数据或运行其站点请求；源码存在与线上功能可用是两个不同结论。

## 借鉴与取舍

| 对照设计 | Identity Hub 的处理 |
| --- | --- |
| 最后已知余额与观察时间 | 汇总各账号最后有效读数，展示最早读取时间并标明本地缓存；不宣称实时余额 |
| 金额资产分组 | USD、CNY 分开；未配置明确规则的原始 quota 只按站点汇总 |
| 部分覆盖与无数据 | 展示有读数、待刷新、无数据数量；点击筛选账号，未知不会填成 0 |
| 刷新失败保留上次值与时间 | 登录过期、身份不符、缺 quota、窗口占用等保留旧值，不刷新旧读数的时间 |
| 站点数量入口 | 点击站点数量展开站点明细，查看每站账号数量与余额；点击站点转入原工作台 |
| 账号级余额与刷新结果 | 在站点内展开账号明细，保留原读数时间，提供单账号重试与既有账号详情入口 |
| 每日收入、支出、Token、估算净流入 | 当前没有可靠的对应日志及时间窗协议，明确为未接入，不从余额差额推算 |
| 多账号浏览器请求 | 继续使用本项目已建立的独立 Electron session，读取前核对用户 ID，不移植扩展的浏览器权限或 Cookie 注入方式 |

用户截图给出了明确的余额总览任务。界面采用 Identity Hub 原有中文账号工作台、青绿强调、白色表面和可折叠明细，未复制第三方图标、布局实现或品牌素材。

结合本项目串行隔离会话操作，另补充进度与停止：停止或托盘退出时让当前读取保存完毕，后续账号保持原样。隐藏金额覆盖逐账号及详情并在本次运行内随页面切换保留；微小非零值避免显示为零。这些行为按 Identity Hub 现有 IPC、存储及退出流程独立实现。

## 对照来源

- [余额总览入口](https://github.com/qixing-jk/all-api-hub/blob/d64c9df9ede6bb678ed9fc19897e03845f964dbd/src/entrypoints/popup/components/BalanceSection/index.tsx)
- [账号余额汇总](https://github.com/qixing-jk/all-api-hub/blob/d64c9df9ede6bb678ed9fc19897e03845f964dbd/src/features/AccountManagement/components/AccountBalanceSummary.tsx)
- [分资产展示](https://github.com/qixing-jk/all-api-hub/blob/d64c9df9ede6bb678ed9fc19897e03845f964dbd/src/features/AccountManagement/components/balancePortfolioPresentation.ts)
- [刷新接受与旧值语义](https://github.com/qixing-jk/all-api-hub/blob/d64c9df9ede6bb678ed9fc19897e03845f964dbd/src/services/accounts/refresh/balanceAcceptance.ts)
- [余额聚合与资产身份](https://github.com/qixing-jk/all-api-hub/blob/d64c9df9ede6bb678ed9fc19897e03845f964dbd/src/services/accounts/metrics/balanceProjection.ts)
- [余额历史说明](https://github.com/qixing-jk/all-api-hub/blob/d64c9df9ede6bb678ed9fc19897e03845f964dbd/docs/docs/balance-history.md)

Identity Hub 的余额模块依据用户任务、本项目接口契约和上述公开功能原则独立实现。没有将 AGPL 业务代码、组件或测试拷入 Apache-2.0 源码或随包资源；不把参考阅读标成第三方依赖。公开源码参考样本仅保存在项目外层 scratch，不参与构建。
