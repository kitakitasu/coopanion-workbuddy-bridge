# 桌宠会话可见性方案

> 状态：第一层（会话目录）、第二层（续接外部会话）已实现于 0.5.0；第三层（TaskRegistry 落盘）未实现。
> 整理日期 2026-12-14。
> 目标：让 Coo 桌宠能看到 WorkBuddy 的会话名称、会话 ID、对话历史，并能切到任意会话接着聊。

## 实现进度（0.5.0）

- 第一层：`src/sessionCatalog.ts` 提供 `listSessions` / `readHistory`；工具 `workbuddy_sessions` / `workbuddy_history`；渐进式披露（默认最近 2 条 + `before` / `fromStart`）。
- 第二层：`src/sessionImport.ts` 的 `importDesktopSession()` 把桌面 `<sessionId>.jsonl` 反向导入 `CLI_HOME/projects/<slug>/`，使 CLI `--resume <sessionId>` 能找到外部会话；`workbuddy_followup` 放宽为 taskId / sessionId / 焦点三种解析；新增 `workbuddy_switch(sessionId)` 设定当前关注会话；续接沿用会话 cwd/model、保持桥接当前权限，完成结果由既有 `linkSession()` 同步回桌面。
- 尚未实现：`workbuddy_switch` 的"焦点"仅在 World 进程内保存，重启后清空（第三层持久化的一部分）。

## 一、现状确认（已逐条核实）

以下结论全部来自源码与本机数据，不是推测：

1. **没有任何列会话工具**。`src/world.ts` 的 `tools()` 只有 8 个工具：`assign / status / followup / cancel / models / set_model / permissions / set_permission`，没有一个是列会话或读历史的。
2. **`workbuddy_status()` 只看自己创建的**。它不带参数时返回 `registry.list(20)`，而 `TaskRegistry` 只在 `runner.assign()` 里 `create()`。WorkBuddy 桌面端手动开的会话、历史会话完全不在其中。
3. **重启即失忆**。`TaskRegistry` 内部是 `new Map<string, TaskRecord>()` 纯内存（`src/tasks.ts`），World 重启后清空；没有落盘逻辑。
4. **`followup` 只认 taskId**。`runner.followup()` 用 `registry.get(taskId)`，找不到直接返回 `找不到任务 …`，无法指向外部会话。
5. **同步是单向的**。`src/sessions.ts` 的 `linkSession()` 只把桥接 CLI 的会话**写进** `~/.workbuddy/projects` 并登记到 `workbuddy.db`，让 WorkBuddy 桌面能看到；插件从不反向读取。桌面会话无法回流给桌宠。
6. **`status()` 的按 ID 查询有伪装**：`status(taskId)` 会同时匹配 `record.id` 和 `record.sessionId`，看起来支持会话 ID，但候选集仍只是内存 registry，查不到外部会话。

结论：桌宠确实"只知道自己这次进程里派过的任务 ID"，看不到名称、历史和外部会话。判断成立。

## 二、现成的数据源（无需新建会话体系）

好消息是这个能力不需要 WorkBuddy 提供新接口，数据都在本机磁盘上，且已验证可读：

### 2.1 会话列表：`~/.workbuddy/workbuddy.db` 的 `sessions` 表

本机实测 18 行。关键字段：

| 字段 | 用途 |
| --- | --- |
| `id` | 会话 ID。桥接产生的是 `wb_<hex>`，桌面原生的是 UUID |
| `title` | 会话标题，但常常是首条用户消息（多行长文本），需要清洗 |
| `custom_title` | 用户改过的标题，优先级应高于 `title` |
| `cwd` | 会话工作目录，用于白名单过滤和定位 jsonl |
| `status` | `working` / `completed` / `active` 等 |
| `created_at` / `updated_at` / `last_activity_at` | 毫秒时间戳，用于排序 |
| `model` / `permission_mode` | 该会话使用的模型和权限 |
| `deleted_at` | 非空表示已删除，必须过滤掉 |

读取方式：`node:sqlite` 的 `DatabaseSync` 以只读方式打开（`src/sessions.ts` 的 `registerDesktopSession` 已经在用这个模块，本机可用）。注意它是 Node 实验特性，旧版本 Node 上要降级处理。

### 2.2 对话历史：`~/.workbuddy/projects/<slug>/<sessionId>.jsonl`

- 每行一条 JSON 记录。
- 正文行形如 `{"type":"message","role":"assistant","content":[{"type":"output_text","text":"…"}]}`，用户行是 `content:[{type:"input_text",text:"…"}]`。
- 另有 `file-history-snapshot`、`session-meta` 等非正文行，解析时要跳过。
- `src/result.ts` 的 `readSessionAnswer()` 已有解析 assistant 正文的现成代码，可复用。
- 目录名 `<slug>` 是 cwd 把 `\/:` 替换成 `-`（`sessionFile()` 已有此逻辑），但磁盘上存在大小写不同的历史目录，定位时应扫描 `projects/*/<sessionId>.jsonl` 而不是只按 cwd 拼一个路径。

### 2.3 续接能力：CLI 已有参数

`codebuddy --help` 实测支持：

- `-r, --resume [sessionId]`：续接指定会话（正是需要的）。
- `-c, --continue`：续接最近一次会话。
- `--session-id <uuid>`：新建/指定会话 ID。
- `--resume-create-missing`：目标会话不存在时新建同 ID 空会话（防止续接失败）。
- `--fork-session`：续接时另起新 ID。

`buildTaskArgs()` 现在已经在 followup 时用 `--resume`，所以续接参数本身不是障碍。

## 三、实施设计（三层）

### 第一层：看得到（只读，建议先做）

新增 `src/sessionCatalog.ts`：

- `listSessions(opts)`：只读打开 `workbuddy.db`，查 `sessions` 表，`deleted_at IS NULL`，按 `last_activity_at` 倒序；清洗标题（优先 `custom_title`，去掉换行、截断到 80 字）；按 `allowedWorkspaces` 过滤 `cwd`；返回 `{ id, title, cwd, status, updatedAt, source }`，其中 `source` 区分 `wb_` 桥接会话与桌面原生会话。
- `readHistory(sessionId, limit)`：在 `~/.workbuddy/projects/*/` 下找 `<sessionId>.jsonl`，逐行解析 `type === 'message'` 且 `role` 为 `user`/`assistant`，提取 `content[].text`，返回最近 N 轮（默认 10，可配上限）。

新增 / 修改工具：

- `workbuddy_sessions(cwd?, limit?)` → 列出会话名称、ID、目录、状态、更新时间。
- `workbuddy_history(sessionId, limit?)` → 返回指定会话最近对话。
- `workbuddy_status()` → 顺带附一行"当前可见 N 个 WorkBuddy 会话，可用 workbuddy_sessions 查看"。
- `ENV_PROMPT.md` 加 `{{workbuddy.sessions}}` 变量，告诉桌宠可以查会话列表和历史。

配套：`describe.json` 与 `definition.ts` 的 DESCRIBE 同步加工具声明（市场只读 describe.json，必须与代码一致）；`src/index.ts` 导出新模块；补充单测（用临时 db + 临时 jsonl fixture，不依赖真实用户数据）。

验收：桌宠说"我之前那个整理待办的会话叫什么"时能调 `workbuddy_sessions` 报出名称和 ID；说"那个会话聊到哪了"时能调 `workbuddy_history` 复述最近对话。

### 第二层：切得过去（续接外部会话）

根因：桥接 CLI 指向专用 `CODEBUDDY_CONFIG_DIR = CLI_HOME`，所以 `--resume` 只会在 `cli-home/projects` 里找会话，找不到桌面会话。

方案：

- 续接前把桌面 `~/.workbuddy/projects/<slug>/<sessionId>.jsonl` 复制一份到 `cli-home/projects/<slug>/`（`linkSession` 的反向操作），再用 `--resume <sessionId>` 启动 CLI。可复用/改造 `sessionFile()` 与 `linkSession()`。
- `workbuddy_followup` 放宽为：先按 taskId 查 registry；查不到时把入参当 sessionId，用 `listSessions()` 校验它存在且 cwd 在白名单内，再建一个内部任务记录（沿用该会话的 cwd、model、permissionMode）排入队列，走 `followup: true`。
- 可选新增 `workbuddy_switch(sessionId)`：只切换"桌宠当前关注的会话"，不改变 CLI 进程，纯逻辑状态。
- 续接完成后，会话文件会被 CLI 更新，仍由现有 `linkSession()` 同步回桌面，保持双向一致。

风险：`--resume` 依赖 CLI 对 jsonl 格式的兼容；不同 WorkBuddy 版本可能改字段。需在运行前用真实 CLI 做一次小会话续接验证。

### 第三层：记得住（持久化）

- `TaskRegistry` 启动从 `cli-home/tasks.json` 读回，每次 `create/patch/delete` 后原子写入（临时文件 + rename）。
- `prune()` 的淘汰规则同样落盘。
- 注意 `reported` 状态：恢复后不要重复推送已通知的结果。

验收：重启 Coopanion 后，`workbuddy_status()` 仍能列出上次会话的任务和会话 ID。

## 四、必须注意的两点

1. **隐私边界**：一旦开放全量会话历史，桌宠及其背后的模型就能看到用户所有 WorkBuddy 对话。建议默认只列 `allowedWorkspaces` 内会话、历史默认最近 10 轮，并加配置开关（如 `historyScope: workspace | all`），由用户显式开启全量。README 要明确说明。
2. **标题很脏**：`sessions.title` 经常是首条用户消息（多行长文本，实测有的上百字）。必须优先取 `custom_title`，否则截断、去换行，避免污染桌宠上下文。

## 五、建议的推进顺序

1. 先做第一层并单独打包验证（改动集中在 1 个新模块 + 3 个工具声明 + 测试）。
2. 用真实 CLI 验证 `--resume` 续接桌面会话可行，再决定第二层要不要上。
3. 第二、三层按用户实际需求再加，不必一次全做。

改代码前按惯例先备份当前已安装版本（现有 0.3.0），升级后覆盖安装并重启 Coopanion 才生效。
