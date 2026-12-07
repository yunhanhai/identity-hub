# 第三方依赖说明

Identity Hub 的业务实现为独立编写，未复制调研项目业务代码。源码采用 Apache-2.0，见 LICENSE。

本项目通过 pnpm 安装依赖；具体版本、完整性校验和传递依赖由 pnpm-lock.yaml 记录。主要组件如下，最终义务以各组件随附许可证为准：

| 组件 | 用途 | 许可 |
|---|---|---|
| Electron | 桌面运行时和浏览器会话 | MIT；Chromium 等组件另附声明 |
| electron-builder | Windows 安装包构建 | MIT |
| electron-updater | 安装版应用内更新 | MIT |
| React / React DOM | 界面 | MIT |
| Lucide React | 图标 | ISC |
| TypeScript | 类型检查 | Apache-2.0 |
| Vite / esbuild | 开发构建 | MIT |
| Playwright | 本地集成测试 | Apache-2.0 |
| Prettier | 源码格式 | MIT |

Windows 安装版附带 Electron 的 LICENSE.electron.txt、LICENSES.chromium.html，以及应用归档内实际随包依赖的版权和许可文本。
