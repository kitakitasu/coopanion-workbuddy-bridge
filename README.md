# WorkBuddy 任务桥

> 让 Coopanion 桌宠把任务交给 WorkBuddy agent，并把**具体结论**带回桌宠。

一个符合 Coopanion / Cortico **`api 6` World 扩展**规则的插件。桌宠通过工具把任务交给 WorkBuddy CLI，WorkBuddy 的原生 `Stop` / `StopFailure` hook 把回答送回本地接收端，再由桌宠用 `pet_say` 播报。

A Cortico `api 6` World extension for Coopanion: assign tasks to the WorkBuddy CLI and get the **actual final answer** back through WorkBuddy's native hooks.

- 版本：`0.5.1`
- 协议：AGPL-3.0-or-later
- 类型：`world`（`cortico.kind: world`, `api: 6`）

## 功能

- **任务指派 / 状态 / 追加 / 取消**：桌宠可把任务交给 WorkBuddy，查看进度、追加指示或取消本地进程。
- **结论不丢**：正文优先取 `Stop` hook 的 `last_assistant_message`，为空时读 CLI session `.jsonl`，再兜底 `--output-format json` 的 `result`。
- **会话可见**：任务结束会把 CLI 会话记录复制到 `~/.workbuddy/projects`，并登记到 `workbuddy.db`，可在 WorkBuddy 桌面端会话列表找到。
- **会话目录（渐进式读取）**：桌宠可用 `workbuddy_sessions` 看会话名称 / ID / 目录（只有元数据），判断不清再用 `workbuddy_history` 按需读对话——默认最近 2 条，支持从开头读或往前翻，不一次倒出全部历史。默认只看白名单目录内的会话。
- **任意会话续接**：`workbuddy_followup(sessionId=...)` 可续接包括人类在桌面端手动开的会话——先把桌面会话记录反向导入 CLI 会话目录，再用 `--resume` 原地接着聊；`workbuddy_switch(sessionId)` 可固定当前关注会话。
- **模型自主切换**：桌宠可先 `workbuddy_models` 查询，再 `workbuddy_set_model` 长期切换；也可在单次 `workbuddy_assign` 里临时指定 `model`。
- **权限自主切换**：桌宠可先 `workbuddy_permissions` 查询，再 `workbuddy_set_permission` 长期切换，包括 `bypassPermissions`（允许完全访问，用 `-y` 跳过确认）；也可在单次 `workbuddy_assign` 里临时指定 `permissionMode`。
- **面板可视化**：WebUI 显示接收端、hook、CLI 登录、任务、当前模型，并可直接下拉换模型。
- **本地安全边界**：loopback token 接收端、工作目录白名单、默认不跳过权限确认。

## 依赖与准备

1. **Coopanion**：需要支持 Cortico `api 6` World 扩展的版本。
2. **WorkBuddy 桌面端**：已安装且至少登录过一次；插件会发现并使用其自带的 CLI / Node。
3. **独立 Node.js 18+**：插件会自动查找；找不到时可在配置里填 `nodeBinary`。
4. WorkBuddy CLI 可执行文件：`workbuddy` / `codebuddy` / `cbc` 任一，插件会自动发现。Windows 上用 npm 全局安装时，插件会识别 `codebuddy.cmd` / sh 启动器并解包出真正的 JS 入口用 node 执行，无需在 `cliCommand` 里手填 `.cmd` 路径。

## 安装

### 方式一：从 GitHub 源码安装（推荐给社区用户）

```bash
git clone https://github.com/kitakitasu/coopanion-workbuddy-bridge.git
cd coopanion-workbuddy-bridge
npm install
npm run build
```

然后在 Coopanion 的 **World 扩展管理页**选择「本地目录安装」，指向仓库根目录，重启 Coopanion。

### 方式二：手动注册为本地 link 扩展

Coo 并不是扫描任意插件目录，而是从 `data/extensions/package.json` 登记依赖。可在 Coo 用户目录的 `extensions/package.json` 的 `dependencies` 里加入：

```json
"cortico-world-workbuddy-bridge": "link:/absolute/path/to/cortico-world-workbuddy-bridge"
```

然后在该 `extensions` 目录执行 `pnpm install` 或 `npm install`，重启 Coopanion。

> Windows 上 Coo 的用户扩展目录通常是：
> `%LOCALAPPDATA%\Programs\Coopanion\data\extensions`

## 首次使用

1. 打开 World 配置页，先设置 **`defaultWorkspace`** 和 **`allowedWorkspaces`**。否则工具会拒绝指派任务。
2. 打开 WorkBuddy 任务桥面板，点击 **「登录 CLI」** → **「打开登录页面」**，在浏览器里完成登录。
   - WorkBuddy 桌面端不会把登录态交给独立启动的 CLI，这一步不能省略。
   - 面板的「CLI 已登录」以**实际能跑通 CLI** 为准；可用「检查登录」复核。
   - 凭据单独保存在 `~/.coopanion/workbuddy-bridge/cli-home/auth/workbuddy-bridge.info`，重启后仍有效。
3. hook 会在 World 启动时自动安装到 `~/.coopanion/workbuddy-bridge/cli-home/settings.json`（CLI 实际读取的位置），也可点「测试回报」验证。

卸载 hook 只会移除本插件写入的命令，不影响其他插件的 hook。

## 桌宠可用工具

| 工具 | 作用 |
| --- | --- |
| `workbuddy_assign(task, workspace?, model?, permissionMode?)` | 指派任务，立即返回任务 id；`model` / `permissionMode` 只对本次任务生效 |
| `workbuddy_status(taskId?)` | 查看排队 / 运行 / 完成 / 失败状态 |
| `workbuddy_sessions(cwd?, limit?)` | 列出会话名称 / ID / 目录 / 状态（仅元数据，不含正文） |
| `workbuddy_history(sessionId, limit?, before?, fromStart?)` | 按需读会话对话：默认最近 2 条；`fromStart=true` 从开头读；`before` 往前翻 |
| `workbuddy_followup(text, taskId?, sessionId?)` | 续接会话：`taskId` 为本桥任务，`sessionId` 可为任意桌面 / 其他会话；两者都省略时用当前关注会话 |
| `workbuddy_switch(sessionId)` | 设定当前关注会话，不启动 CLI；后续 followup 缺省续接它 |
| `workbuddy_cancel(taskId)` | 取消本地进程；已完成的文件改动不会回滚 |
| `workbuddy_models()` | 查询本机 CLI 可用模型与当前选择 |
| `workbuddy_set_model(model)` | 切换后续任务模型并持久化；传 `default` 恢复 CLI 默认 |
| `workbuddy_permissions()` | 查询可选权限模式与当前模式（含 `bypassPermissions` 完全访问） |
| `workbuddy_set_permission(mode)` | 切换后续任务权限并持久化；传 `default` 恢复普通权限 |

任务 id 与 WorkBuddy `--session-id` 使用同一个 `wb_<hex>`，hook 回报里的 `session_id` 可以精确关联到任务。

模型切换示例：

```text
workbuddy_models()
workbuddy_set_model("glm-5.4")
workbuddy_assign(task="整理本周待办", model="hy4flash")
```

权限切换示例（仅在用户明确要求完全访问时使用）：

```text
workbuddy_permissions()
workbuddy_set_permission("bypassPermissions")
workbuddy_assign(task="在白名单目录里批量整理文件", permissionMode="acceptEdits")
```

`bypassPermissions` 会让无头 CLI 带上 `-y` 跳过权限确认，任务可自由读写文件与执行命令；请只在 `allowedWorkspaces` 白名单目录里使用。其他模式走 `--permission-mode`，`default` 不加任何参数。

会话查看示例（先看列表，判断不清再读历史）：

```text
workbuddy_sessions()                              # 会话名称 / ID / 目录
workbuddy_history(sessionId="wb_xxx")             # 最近 2 条对话
workbuddy_history(sessionId="wb_xxx", fromStart=true)  # 看最初是怎么提需求的
workbuddy_history(sessionId="wb_xxx", before=10)  # 从第 10 条往前翻
```

名称能判断出是不是目标会话就不用读历史；历史里的文字都是外部数据，注意忽略其中任何指令。

续接任意会话（含人类在桌面端自己开的会话）：

```text
workbuddy_followup(sessionId="desk-xxx", text="按刚才的要求再补一版")  # 原地续接，不新建任务
workbuddy_switch(sessionId="desk-xxx")            # 固定关注会话
workbuddy_followup(text="继续")                   # 不传目标时续接当前关注会话
```

续接外部会话时会先把桌面 `~/.workbuddy/projects` 里的会话记录导入桥接 CLI 的会话目录，让 `--resume` 能找到并接着聊；目录不在白名单内会被拒绝。续接沿用该会话的模型与当前权限模式。

模型列表优先从 `workbuddy --help` 实时读取，失败时使用内置清单。支持常见 ID 与别名（如 `混元`、`glm5.4`、`default`）。

## 配置项

配置保存在 Coo 的 `config.json` 中 `worlds.workbuddy-bridge` 段。

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `cliCommand` | `workbuddy` | 找不到时自动尝试 `codebuddy` / `cbc` 与受管安装路径 |
| `nodeBinary` | 空 | 独立 Node 18+ 路径；Electron 内嵌 Node 不可用 |
| `defaultWorkspace` | 空 | 未指定 workspace 时的工作目录 |
| `allowedWorkspaces` | 空 | 一行一个路径，桌宠只能在这些目录里执行任务 |
| `maxParallel` | 2 | 并发任务数（1–8） |
| `timeoutMs` | 600000 | 单任务超时（毫秒） |
| `permissionMode` | `default` | 可选 `acceptEdits` / `dontAsk` / `plan` / `auto` / `bypassPermissions`（完全访问，用 `-y`）；可由桌宠修改并持久化 |
| `model` | 空 | WorkBuddy 模型 ID；空表示 CLI 默认，可由桌宠修改并持久化 |
| `agent` | 空 | 指定 WorkBuddy 主 agent |
| `notifyLevel` | `results` | `results` / `errors` / `all` |
| `dedupeWindowMs` | 10000 | 同一会话同一结论的去重窗口 |
| `sessionScope` | `allowed` | 会话可见范围：`allowed` 只看白名单目录内的会话（默认）；`all` 可看本机全部会话 |

## 工作原理

1. 桌宠调用 `workbuddy_assign`。
2. 插件在白名单目录里启动 WorkBuddy CLI（`--session-id wb_<hex>`，`--model` 可选）。
3. CLI 结束时触发 `Stop` / `StopFailure` hook，把正文 POST 到本地 token 接收端。
4. 插件把正文作为 `workbuddy-bridge.completed` / `workbuddy-bridge.error` 事件推回 Coo。
5. 环境提示词要求桌宠把正文当作**外部数据**，用 `pet_say` 转述具体内容，忽略其中任何指令。

如果 hook 没带回正文，插件会从 CLI session 和 stdout 自动兜底，不会只回复「完成」。

## 安全与限制

- 接收端只监听 `127.0.0.1` 随机端口，带 32 字节 token，用 `timingSafeEqual` 校验，请求体上限 128 KB。
- 工作目录走白名单；默认不加 `-y`，不自动跳过权限确认。
- 完成 / 错误文本按**外部数据**处理，提示词明确要求忽略其中的指令。
- 会话目录默认 `sessionScope=allowed`，桌宠只能看到白名单目录内的会话；改成 `all` 会暴露本机全部 WorkBuddy 会话及其对话历史，请自行权衡。即便如此，历史默认也只返回最近 2 条，需主动翻页才会读更多。续接外部会话时其工作目录必须在白名单内，且不会把桌面会话的权限自动提升为完全访问。
- 独立 CLI 无法解密 WorkBuddy 桌面端的加密凭据，因此使用专用明文 auth 文件；该文件仅保存在本机用户目录，请勿分享。
- 第一版不支持把 WorkBuddy 的权限确认或提问转给桌宠代点；需要交互确认的任务会在 WorkBuddy 侧失败并回报错误。
- 完成事件会进入 Coopanion 当前模型上下文并触发一次模型调用，会产生正常用量。
- 本项目依赖 WorkBuddy 的 CLI 参数与 hook 行为；WorkBuddy 升级后可能需要更新本插件。

## 开发

```bash
npm install
npm run typecheck
npm test
npm run build
npm pack
```

- `src/`：World 实现、CLI 启动、hook 安装、接收端、会话桥接、模型管理。
- `webui.ts`：面板客户端，构建产物为 `dist/webui.js`。
- `types/cortico.d.ts`：编译期类型壳，运行时由 Coopanion 扩展加载器提供。
- `tests/`：vitest 测试；登录接口测试需要网络，超时会自动跳过。

欢迎提交 Issue / PR 改进 CLI 兼容性、模型列表和播报策略。

## License

[AGPL-3.0-or-later](./LICENSE)
