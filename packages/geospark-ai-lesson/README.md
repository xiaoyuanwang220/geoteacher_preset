# geospark-ai-lesson

GeoSparkAI 课程方案业务 Bundle（T0 原型）。提供教师备课会话、隔离构思子会话与工作台蓝图卡片；
T1 接入本地依据与教师确认持久化，T2 接入取证与渲染交付。

- 业务归属与实施顺序：[地理教师工作台开发实施规格](../../docs/proposals/地理教师工作台开发实施规格.md) §T0、§T1
- 当前验收证据：[T0 真实交互入口验证记录](../../docs/engineering/T0-真实交互入口验证记录.md)
- 宿主运行事实：[DSH 运行基线](../../docs/engineering/DSH-运行基线.md)

## 装配内容

`cordis.patch.yml` 声明两个预设与一个包根行：

| 单位 | 作用 |
| --- | --- |
| `geo-lesson-planner` | 教师会话：`geo_lesson_draft` / `geo_lesson_task` 工具 + `/geo/lesson/*` 工作台路由 + 本地读取与技能目录；**不**装配 web / subagent / present |
| `geo-lesson-drafter-internal` | 内部构思会话：唯一插件行 `plugins/lesson-drafter-isolation`（persona + restrict/guard + 晚注册复查），零工具 |
| `geospark-ai-lesson`（包根） | 让 `dsh-client-modules` 按 Loader entry 名发现本包的 `dsh.client`，把蓝图卡片送入浏览器启动图 |
| 蓝图卡片 `client.js` | 注册在 `conversation.chat.turnTail`：**AI 回复结束时**在对话末尾内联显示 AI 根据对话要求生成的蓝图（按 `sourceTurn` 只在本轮渲染），提供确认/修改/取消；不提供课题/案例/年级/课时表单或提示词输入 |

## 工具与路由

| 入口 | 说明 |
| --- | --- |
| `geo_lesson_draft`（模型工具） | 依据教师简报启动隔离构思子会话，落盘结构化蓝图；成功提交后调用 `exec.concludeTurn()` 硬停本回合，父模型不再输出整课 |
| `geo_lesson_task`（模型工具） | 只读当前会话课程任务（阶段 / 蓝图版本 / 确认状态） |
| `GET /geo/lesson/health` | 控制器与构思预设可用性、任务根、任务数 |
| `GET /geo/lesson/task?sessionId=…`（或 `taskId`） | 工作台卡片数据源 |
| `POST /geo/lesson/start` | 控制器直调入口（程序化/回归测试用途，**不作为教师界面**；教师在对话中提出要求即可） |
| `POST /geo/lesson/action` | 教师事件：confirm / revise / cancel / resume，带 `requestId` 与 `expectedRevision`；过期返回 HTTP 409 |

## 任务落盘

固定根目录 `<DSH_HOME>/geo-teacher/lesson-tasks/<taskId>/`：

- `task.json`：schemaVersion / taskId / sessionId / sourceTurn / revision / phase / brief / blueprintVersion / blueprint / approval / evidenceRefs / currentDelivery / draftRef；
- `requests/<requestId>.json`：教师动作回执，同 requestId 同内容返回首次结果，不同内容返回 `REQUEST_CONFLICT`；
- `sessions/<sessionId>.json`：会话 → 当前任务指针。

写入按 taskId 串行，锁内重读 revision，写同目录临时文件后原子替换。外部课题、文件名与案例方向都不进入内部路径。

## 案例方向是可选输入

教师可以指定案例（“以河西走廊荒漠化治理为主案例”），也可以不指定（“没思路”“深化课本情境”“按教材来”）。不指定时控制器把 `caseDirection` 留空，构思按**教材本节主线情境**生成，并把“教材版本/章节/主案例待确认”放进卡片的待查问题；不强迫教师先选案例，也不虚构地区/年份/数据。

## 桌面端实时测试

`~/.dsh/profiles/desktop` 已增量加入本包（`link` + `dsh.profile.bundles`，原清单备份在 `profiles/desktop/.geo-teacher-setup/`）。**必须完全退出 DSH Desktop（含托盘进程）再重启**，桌面端预设选择器才会出现「地理课程方案（备课）」。重启后在桌面会话里直接说备课要求即可；改本包代码后同理需要重启。

## 本地测试

```powershell
# 1. 独立 DSH_HOME + link 安装（不触碰日常桌面 profile）
node scripts/lesson-t0-profile.mjs

# 2. 启动测试 Web 实例（复制 dsh web 行的完整 URL）
$env:DSH_HOME = "<测试 home>"
$env:ELECTRON_RUN_AS_NODE = "1"
& "<安装目录>/DeepSeek Harness.exe" "<安装目录>/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js" --profile lesson-t0 --no-open --port 3187

# 3. 真实交互入口验收（含 UI 直接调用、模型硬停、构思零工具）
node scripts/lesson-t0-runtime.mjs --url "<带 token 的 URL>" [--with-default-probe]
```

单元测试：`node --test test/lesson-workflow.test.mjs`。源码检查：`npm run verify:geo -- --source`。
