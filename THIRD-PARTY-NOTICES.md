# 第三方依赖说明

Identity Hub 的业务实现为独立编写，未复制调研项目业务代码。源码采用 Apache-2.0，见 LICENSE。

本项目通过 pnpm 安装依赖；具体版本、完整性校验和传递依赖由 pnpm-lock.yaml 记录。主要组件如下，最终义务以各组件随附许可证为准：

| 组件 | 用途 | 许可 |
|---|---|---|
| Electron | 桌面运行时和浏览器会话 | MIT；Chromium 等组件另附声明 |
| React / React DOM | 界面 | MIT |
| Lucide React | 图标 | ISC |
| TypeScript | 类型检查 | Apache-2.0 |
| Vite / esbuild | 开发构建 | MIT |
| Playwright | 本地集成测试 | Apache-2.0 |
| Prettier | 源码格式 | MIT |

当前没有分发安装包。将来发布桌面二进制时必须保留 Electron 的 LICENSE、LICENSES.chromium.html 及实际随包依赖的版权和许可文本；本表不能替代这些原文。测试工具不会作为应用业务代码的一部分运行。
