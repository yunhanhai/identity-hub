---
name: Identity Hub
description: 清晰的中文账号管理工作台
colors:
  primary: "#14665f"
  primary-hover: "#0b514c"
  ink: "#203b3d"
  muted: "#5d7173"
  ground: "#f3f6f6"
  paper: "#ffffff"
  rail: "#e5efec"
  line: "#dce5e4"
  danger: "#a33c39"
  warning: "#8c5b16"
  focus: "#b87518"
typography:
  heading:
    fontFamily: "Segoe UI Variable, Segoe UI, Microsoft YaHei UI, sans-serif"
    fontSize: "29px"
    fontWeight: 650
    lineHeight: 1.3
    letterSpacing: "-0.02em"
  body:
    fontFamily: "Segoe UI Variable, Segoe UI, Microsoft YaHei UI, sans-serif"
    fontSize: "14px"
    fontWeight: 400
  control:
    fontFamily: "Segoe UI Variable, Segoe UI, Microsoft YaHei UI, sans-serif"
    fontSize: "13px"
    fontWeight: 550
rounded:
  control: "7px"
  panel: "12px"
  badge: "4px"
spacing:
  inline: "8px"
  group: "16px"
  section: "24px"
  desktop-gutter: "34px"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.paper}"
    rounded: "{rounded.control}"
    padding: "9px 13px"
    height: "38px"
  button-primary-hover:
    backgroundColor: "{colors.primary-hover}"
---

# Design System: Identity Hub

## Overview

用平静的账号登记表呈现各身份的历史状态、本周期结果和处理动作。桌面任务界面优先使用熟悉的导航、表格、筛选和按钮；视觉选择基于已实现的原型，产品名称仍为暂定。

## Colors

绿色侧栏承载导航，青绿色只强调当前动作与选中状态。白色表格位于浅灰绿色底面。成功、警告、失败状态同时带文字，不依赖颜色；模拟环境提示使用浅蓝底。

## Typography

使用 Windows 系统无衬线与中文 UI 字体。页面标题 29px，账号名 14px，主操作 13px，辅助数据 12px；时间和数值采用等宽数字。桌面标题固定字号，窄屏缩到 24px。

## Layout

桌面采用 226px 侧栏，1150px 以下缩至 196px，760px 以下使用顶部导航与站点选择器。Windows 窗口最小宽 360px。账号列表的可用宽度达到 740px 以下时，每行改为纵向排列，保留账号、历史状态、今日结果、最近成功时间和操作。批次进度位于操作与筛选之间，失败原因位于对应账号内。

## Elevation & Depth

列表与设置采用边框和底色分层，不增加浮动卡片。仅侧边详情在遮罩上使用柔和左侧阴影，表示受保护的操作焦点。

## Shapes

工作区域 12px 圆角、按钮 7px、状态标签 4px。图标来自 Lucide，线条和文字搭配；身份首字作为账号头像而非导航图标。

## Components

主要按钮为“仅签到正常账号”，次要按钮发起全部签到。选中补签位于列表底部并显示数量。详情使用原生模态对话框，支持 Escape 和关闭后焦点恢复。表单保留输入，在出错字段旁给出提示并将焦点移回该字段。批次结束后，列表显示需处理的账号和补签入口。

## Do's and Don'ts

余额总览位于账号工作台标题与签到动作之间。主要金额以最后已知读数标识，金额、观察时间、覆盖账号数同时呈现；待刷新与无数据按钮筛选下方列表。站点数量展开内联明细及单位设置，逐账号明细提供原读数时间、最近读取结果、单账号重试与账号详情。窄窗口改为单列，金额保持等宽数字；微小非零值用边界显示。隐藏金额覆盖汇总、站点、逐账号与账号详情，切换页面保持本次运行的选择，不依赖颜色解释新旧数据。

余额刷新显示已处理数量和当前账号，停止请求有明确等待状态。停止或退出时保存当前读取，之后不再访问剩余账号；完成后报告更新、失败、跳过及尚未处理数量。账号详情继续沿用原生对话框，支持键盘打开、Escape 关闭并将焦点还给触发按钮。

- 保留模拟数据标识，历史状态和今日结果分栏。
- 未知结果显示“待核实”，不要显示成普通失败或成功。
- 正常阶段优先，异常有明确恢复入口。
- 不用装饰性图表、渐变、动画来代替实际数据。
- 窄窗口也要能在同一行账号内完成选择、查看原因和打开详情。
