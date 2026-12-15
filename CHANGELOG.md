# Changelog

## 0.5.1

- 修复 Windows 上 CLI 发现的 SyntaxError：npm 全局安装同时生成无扩展名的 sh 壳（`codebuddy`，`#!/bin/sh`）与 `codebuddy.cmd`，旧的候选顺序会选中 sh 壳并交给 node 执行，报 `basedir=$(dirname ...)` 语法错误。
- Windows 候选改为 `.cmd`/`.exe`/`.bat` 优先、无扩展名最后，并按候选名优先于目录遍历，确保 `.cmd` 一定胜过 sh 壳。
- 解析到 npm 启动器（`.cmd`/sh 壳）时，读取其内容提取真正的 JS 入口（`node_modules/.../bin/codebuddy`）并由 node 执行；`.cmd` 不再被直接 spawn（Windows 上会 `spawn EINVAL`）。无从提取时 `.cmd` 退回 `cmd.exe /c`，sh 壳则跳过。
- 用户无需手动改 `cliCommand`；填无扩展名 sh 壳路径也能自动解包。新增 Windows 启动器处理的回归测试。

## 0.5.0

- 会话续接第二层：`workbuddy_followup` 现在既能按 taskId，也能按任意 `sessionId` 续接（包括人类在桌面端手动开的会话）；`taskId` 查不到时会自动当作 sessionId 处理。
- 新增 `workbuddy_switch(sessionId)`：设定桌宠当前关注的会话；followup 不传目标时续接它。
- 续接外部会话前，会把桌面 `~/.workbuddy/projects/<sessionId>.jsonl` 反向导入桥接 CLI 的会话目录，使 `--resume` 能找到并原地续接；续接完成仍同步回桌面。
- `workbuddy_history` 描述更新：明确任何会话（桥接或桌面）都能续接。环境提示词加入会话切换决策与当前关注会话变量 `{{workbuddy.focus}}`。
- 续接沿用目标会话的模型、工作目录与当前权限模式；会话目录受白名单范围约束。

## 0.4.0

- 新增 `workbuddy_sessions` / `workbuddy_history`：桌宠可先看会话元数据（名称 / ID / 目录 / 状态），判断不清再按需读对话，避免一次性倒出全部历史。
- 会话名称优先取真实首条用户消息（剥离 `<system-reminder>` / `<user_query>` 包装），不再显示脏的助手回复开头。
- `workbuddy_history` 默认只返回最近 2 条，支持 `fromStart` 从开头读、`before` 游标往前翻。
- 新增配置 `sessionScope`（默认 `allowed`，仅白名单目录内会话；`all` 为全部会话）并在面板显示；环境提示词加入渐进式会话选择决策链。

## 0.3.0

- 新增 `workbuddy_permissions` / `workbuddy_set_permission`，桌宠可查询并自主切换 WorkBuddy 任务权限，选择写回 Coo 配置并跨重启保留。
- 权限模式新增 `bypassPermissions`（允许完全访问）：无头任务改用 `-y` 跳过权限确认；其余模式仍走 `--permission-mode`。
- `workbuddy_assign` 增加可选 `permissionMode` 参数，可为单次任务临时指定权限；追加指示沿用原任务权限。
- WebUI 面板显示当前权限并可直接下拉切换；环境提示词加入当前权限变量。

## 0.2.0

- 新增 `workbuddy_models` / `workbuddy_set_model`，桌宠可查询并自主切换 WorkBuddy 任务模型，选择会写回 Coo 配置并跨重启保留。
- `workbuddy_assign` 增加可选 `model` 参数，可为单次任务临时指定模型；追加指示沿用原任务模型。
- WebUI 面板显示当前模型，并可直接下拉切换；环境提示词加入当前模型变量。

## 0.1.0

- 首个版本：World 工具 `workbuddy_assign` / `workbuddy_status` / `workbuddy_followup` / `workbuddy_cancel`。
- WorkBuddy 原生 `Stop` / `StopFailure` hook 安装、测试与卸载；独立 Node 运行时发现。
- 本地 token 接收端，按 `session_id` 关联任务并去重；完成 / 错误事件回到桌宠。
- WebUI 面板显示接收端、hook 与任务状态。
