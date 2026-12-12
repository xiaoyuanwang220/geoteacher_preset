# 多 Bundle 工程底座与业务拆分方案

> 状态：**方案**（2026-12-12 起草，基于 DSH Desktop `0.2.2-rc.5` 运行基线）
> 关联文档：[DSH 运行基线与兼容契约](../engineering/DSH-运行基线.md) · [课程方案质量升级交接文档](课程方案质量升级交接文档.md) · [功能插件与技能归属方案](功能插件与技能归属方案.md) · [术语表](../术语表.md)

---

## 一、问题诊断与立项动因

经过 1209 与 1211 两轮真实课程生成实测与会话轨迹审计，可以明确得出一个工程判断：**单靠持续改写 `SKILL.md` 与 `references/*.md` 已经撞上质量与效率天花板**。根因不在模型能力不足，而在当前架构存在两重结构性失衡：

### 1. 业务揉成单体 Preset，造成“工具＋Persona＋规则”三重上下文税

当前仓库只有一个核心组合包 `geospark-ai-preset` 与一个对外预设 `geo-teacher`（[cordis.patch.yml](../../.agent-presets/geo-teacher/cordis.patch.yml) 内挂 39 行插件），同时混装讲题、真题库、考点树、命题分析、模拟题校验、课程方案和通用编码开发插件（`workflow-ptc`、`tool-ralph`、`plan-mode` 等）。

以 1211 实测（`选必2·2.6 生态脆弱区的综合治理`，同模型 `deepseek-v4.1-flash`，29 步，总计 2.50M tokens）的 153k 峰值上下文构成来看：

| 上下文来源 | 载荷规模 | 占比 | 实测暴露的工程短板 |
|---|---:|---:|---|
| 联网搜索与抓网页（`web_search`/`web_fetch`） | 66,380 字符 | 31.5% | 5 次抓取废掉 3 次（跨域重定向拦截、JS 页截断、PDF 空返），单篇政务长文吐回 39,215 字符并滞留后续 13 步缓存（约占总 Token 的 18%） |
| Skill 与 10 份参考文档 | 58,939 字符 | 28.0% | 同时常驻 11 份规则/规范文档，诱发防御性过度思考（全课思维链 55,667 字符，单步 S22 思考 21,170 字符、耗时 210 秒） |
| 写入产物参数（`依据.md` + `lesson.json`） | 44,251 字符 | 21.0% | 教材原文与网页原文在上下文里双重存储（读一次 + 抄进依据文件一次） |
| `pwsh` 摸目录/检索 | 23,299 字符 | 11.1% | 阶段 1 用 9 步串行命令定位已知目录；阶段 5 交付前又多跑一次列目录 |
| 核心地理原料（`课标.md` + `选必二.md`） | 13,670 字符 | **6.5%** | 真正决定教学深度的地理原料占比极低，首轮还背着 14.3k 无关工具与讲题路由 Persona |

### 2. “讲题重工程、课程方案纯 Prompt”的底座失衡

| 能力层 | 讲题线（已跑稳） | 课程方案线（撞天花板） |
|---|---|---|
| 本地领域知识读取 | `geo-core` + `geo-bank` + `geo-taxonomy` 确定性索引，1 步直出结构化数据 | 无工具，靠模型跑 9 步 `pwsh` 摸目录并手读多份 Markdown |
| 外部实证获取与清洗 | 不依赖联网 | 裸用 DSH 默认纯 HTTP `web_fetch`，极易遇重定向/JS 截断而失败，迫使模型放弃扩展证据、退回把教材正文改表复印成学案 |
| 上下文与工具隔离 | 具备独立内部隔离预设 `geo-solver-internal` + 工具锁死 | 无调研隔离预设，脏网页与失败重试全留在主会话上下文 |
| 校验与执行状态门禁 | 服务端 run 状态机（`question_ready → submitted → verified`）确定性兜底 | 全靠 `SKILL.md` 自然语言约束，仍会出现阶段 2 跳过硬停、图件留白与任务文案打架、阶段 5 反复手敲脚本命令 |

---

## 二、外部工程对标（LobsterAI 与 MiniMax Code）

### 1. 对标 `netease-youdao/LobsterAI`（同为 DSH `0.2.2-rc.5` 运行时）

分析 `netease-youdao/LobsterAI` 的 `dsh-bundles/lobsterai-host/` 源码，其核心工程方法是将 DSH 当作 **Cordis 事件驱动微内核**，把所有确定性控制下沉到 Host 插件层，而非堆进 Skill 文本：

1. **多 Bundle 职责分层**：底座（`lobsterai-host`）与外围渠道（`lobsterai-channels`）拆分为独立 Cordis Bundle，在 profile 级组合挂载。
2. **按角色隔离工具与 Persona**（`tool-disclosure.mjs` + `persona-scope.mjs`）：依托 DSH 原生 `tools.restrict({ deny })` 与 `system-prompt/assemble` 动态控制可见工具与技能白名单，减少首轮无关定义污染并保持 KV 前缀缓存稳定；同时关闭对办公场景无用且拖慢回合的 `workspace-changes`、`mcp-resources`、`session-title-llm` 等内置模块。
3. **联网桥接与正文治理**（`web-search-bridge.mjs`）：不依赖默认薄弱 HTTP 抓取，统一接管联网取证与降级/清洗策略。
4. **可控上下文压缩参数**（`compaction-engine.mjs` + `cordis.patch.yml`）：显式将 `compaction-basic` 的 `headroomTokens` 由默认 `65536` 调为 `8192`（避免中小窗口静默失效或过早触发），配合 `tool-skill` 的 `catalogDescriptionMaxLength: 100` 控制常驻目录体积。
5. **极薄通用运行期护栏**（`edit-progress.mjs`）：约 70 行代码，挂钩 `tools/post-execute` 与 `agent/pre-step`，用文件前后 SHA256 哈希拦截无进展重复编辑或震荡死循环（只管执行态，不碰领域文案）。
6. **专职子代理隔离**（`agent-delegation.mjs`）：不同职责的子代理拥有独立 Persona、独立工具白名单与隔离上下文，脏活不污染主会话。

### 2. 对标 MiniMax Code 上下文控制原则

借鉴 MiniMax《Harness Engineering for Agent Efficiency》及 M2/M2.5 交错思考实践：
- **大块工具输出静音归档**：超大网页/文件读取落盘保存，上下文仅留精炼正文/摘要与路径回执，消灭平方级上下文重读税；
- **短焦交错思考，禁前端憋巨稿**：避免单步思考链预写整篇终稿再双倍输出进工具参数；
- **批处理消碎步**：将“找路径 → 检索 → 提取”合并为确定性工具调用。

### 3. 克制边界（什么不抄）

严守轻量原则，**不重造底座轮子、不做文案正则审查**：
- 不重写 Electron 壳子、不自建 SQLite 调度平台或全套 MCP 网关；
- 不写针对教案文风/句式的正则哨兵，不加叠床架屋的“教案审查 Verifier 子代理”；
- 只在 DSH `0.2.2-rc.5` 既有 Cordis 插件与多 Preset 机制内，补齐**课程方案侧与讲题侧对等的确定性工程底座**。

---

## 三、目标架构：四层多 Bundle 与业务 Preset 拆分

将原单体 `geospark-ai-preset` 拆分为 **公共底座 + 业务专职 Bundle + 前端交互外壳 + 纯数据包** 四层，由 profile 的 `dsh.profile.bundles` 统一装配：

```text
<DSH_HOME>/profiles/desktop/package.json
│
├── 1. 公共工程底座 Bundle：geospark-ai-host
│   ├── 共享运行期调优：compaction(headroomTokens: 8192)、tool-skill(desc ≤ 100)、按需裁冗余编码模块
│   ├── 通用运行期护栏：edit-progress（~70行 SHA256 防无进展重复编辑，不碰文案）
│   ├── 干净网页取证工具：geo_web_fetch（安全重定向跟随 + HTML 正文清洗 + 超长落盘回执）
│   └── 公共配置与健康检查：config/路径解析、/geo/health、/geo-status
│
├── 2. 业务专职 Bundle（彼此独立、互不串扰）
│   ├── 2A. 讲题与真题研析 Bundle：geospark-ai-explainer
│   │   ├── 对外预设：geo-explainer（「地理讲题与真题研析」）
│   │   ├── 内部预设：geo-solver-internal（零工具盲做隔离，现有逻辑原样迁入）
│   │   ├── 插件：bank / taxonomy / analysis（solve → judge → explain 服务端状态机）
│   │   │        （generator / question 归属见第五节待决项）
│   │   └── 技能根：仅挂 geo-solver.md、geo-question-explainer.md
│   │
│   └── 2B. 课程方案生成 Bundle：geospark-ai-lesson
│       ├── 对外预设：geo-lesson-planner（「高中地理课程方案设计」）
│       ├── 内部预设：geo-researcher-internal（专职扩展取证隔离：只挂 web_search + geo_web_fetch）
│       ├── 插件：
│       │   ├── lesson-basis（工具 geo_lesson_basis：一步取齐课标四层 + 教材节段图号 + 逆向解读）
│       │   ├── lesson-research（工具 geo_lesson_research：托管隔离调研子会话 + 自动落盘依据账本）
│       │   └── lesson-build（工具 geo_lesson_build：一步完成 precheck + 结构交叉检查 + 渲染 + 复核）
│       └── 技能根：仅挂瘦身后的 cn-high-school-geography-lesson-planning（纯教学法与表层审美）
│
├── 3. 前端交互外壳 Bundle：geospark-ai-ui（现有 packages/dsh-geo-teacher-ui 升级）
│   └── 按当前选中的 presetId 自动呈现专属参数栏：
│       • geo-explainer      → 仅显示「讲解对象（学生 / 教师 / 命题人）」
│       • geo-lesson-planner → 仅显示「年级（高一 / 高二 / 高三）＋ 课时（45 分钟 / 10 分钟）」
│
└── 4. 纯数据包（非 Bundle，只入 dependencies，严禁列入 dsh.profile.bundles）
    ├── geospark-ai-data（真题库 + 考点库，已有）
    └── geospark-ai-curriculum-data（课标原文 + 教材目录/节段索引 + 逆向解读库）
```

### 拆分的三大直接收益

1. **物理零串扰与首轮瘦身**：`geo-lesson-planner` 中完全不存在讲题 5 件套、考点真题库、出题校验和 `ralph`/`workflow-ptc` 等编码插件，也无需背负讲题路由 Persona，首轮系统＋工具上下文预计由 `14.3k` 降至 `~5–6k`。
2. **保护 KV Prefix Cache**：每个业务使用独立 Preset，会话生命周期内工具清单与系统前缀完全稳定，不会因中途切换功能导致缓存失效。
3. **独立演进与零回归**：讲题与课程方案各自维护独立的插件导出、单测与验收脚本，后续新增第三业务（如“地理命题工作台”或“地理交互模型”）只需平行新增一个 Bundle + Preset。

---

## 四、核心工程模块详细设计

所有插件均须严守 [AGENTS.md](../../AGENTS.md) 与 [DSH 运行基线与兼容契约](../engineering/DSH-运行基线.md) 的刚性不变量：仅用 Node 内置模块及显式声明依赖（不裸 import `@deepseek-ai/*` 宿主包）；本地插件经 `package.json` `exports` 导出子路径（禁相对路径）；`ctx.provide('X')` 必入 `isolate` 白名单；注册工具必声明 `inject: ['tools']`；所有工具返回值满足无损 JSON（严禁 `undefined` 键与 `NaN`/`Infinity`）。

### 1. `geo_lesson_basis`（确定性本地依据一步取数）

- **定位**：归属 `geospark-ai-lesson/plugins/lesson-basis`，只读确定性工具，对标讲题侧的 `geo-bank`。
- **输入**：`{ topic, module?, standardCode?, textbookVersion?, includeTextbookExcerpt? }`
- **输出（无损 JSON）**：
  - `standard`：精确命中的课标四层原文（内容要求、模块教学提示、学业要求、学业质量水平 1–3）及出处页码；
  - `textbook`：原始教材对应章节位置、小标题结构、图号/表号清单、核心知识边界与按需精炼原文片段；
  - `interpretation`：命中的教材逆向解读条目（核心认知台阶、主干权重、与原文口径差异提示）；
  - `sources`：实际读取的本地文件路径与版本状态（缺失时显式返回 `missing`，绝不编造）。
- **价值**：取代阶段 1 的 9 步 `pwsh` 摸目录与反复整本读取，阶段 1 从 `12 步 / 487k tokens` 压至 `1–2 步 / ~25k tokens`，并消除“先抄教材进依据、再从依据抄进学案”的双重存储惯性。

### 2. `geo_web_fetch` + `geo-researcher-internal` + `geo_lesson_research`（干净取证与隔离调研）

- **`geo_web_fetch`（归属 `geospark-ai-host`）**：
  - **安全重定向跟随**：自动处理常见同域/子域及 HTTP→HTTPS 跳转（解决权威学术/政务页面动辄 `WEB_REDIRECT_BLOCKED` 问题），同时设置最大跳数与私网 IP 防护；
  - **HTML 正文抽取与降噪**：剥离 `<script>`/`<style>`/导航栏/页脚/推荐栏，仅提取标题、发布日期与主体正文；
  - **静音归档与长度封顶**：单页清洗后若超过返回阈值（默认 5,000–6,000 字符），全文自动落盘至会话缓存目录，工具返回值只给精炼正文/关键段落与本地文件路径回执，彻底杜绝 39k 长文灌入主上下文；
  - **显式结构化降级码**：遇 PDF（`UNSUPPORTED_PDF`）、空正文/强 JS 渲染页（`EMPTY_OR_JS_ONLY`）、超时/鉴权拒绝（`FETCH_DENIED`）立即返回明确状态码，指导调用方秒换源。
- **`geo-researcher-internal`（内部隔离 Preset，归属 `geospark-ai-lesson`）**：
  - 参照已跑通的 `geo-solver-internal` 隔离模式，在 `cordis.patch.yml` 中声明为内部预设（`order: 998`），仅开放 `web_search` 与 `geo_web_fetch`，搭配极简地理实证调研 Persona（不加载 59k 教案格式与排版文档）。
- **`geo_lesson_research`（托管调用工具，归属 `geospark-ai-lesson`）**：
  - 接收主会话传入的 `{ topic, outputDir, standardCode, gaps: [{ name, targetEvidence, queryHints }] }`；
  - 通过 `subagents.startActivation({ agentPreset: 'geo-researcher-internal', ... })` 在隔离上下文中按缺口分工检索与抓页，将清洗核验后的结构化实证卡片（机构、标题、日期、口径、精炼关键句、直接 URL、禁止外推边界）自动写入 `依据-<课标编号>.md`，仅向主会话返回 1,500–2,000 字精炼证据摘要与落盘路径。
- **价值**：把 66k 网页搜索与抓取噪音完全隔离在子会话之外，同时让气象实测、县域时空对比、生态机理等高质量扩展素材稳定抓得下来，从工程根部打破“被迫抄教材”的上限。

### 3. `geo_lesson_build`（校验＋结构交叉检查＋渲染一体化）

- **定位**：归属 `geospark-ai-lesson/plugins/lesson-build`，取代模型手敲 4 次 `pwsh` 命令。
- **输入**：`{ lessonJsonPath, format: 'html' | 'docx' | 'both', outdir, precheckOnly?: boolean }`
- **内部流水线**：
  1. 自动定位内置 Python 运行时，调用既有 `verify_rendered_outputs.py --precheck`；
  2. 执行两项**确定性结构交叉检查**（纯 JSON 结构核对，零文案正则）：
     - `diagram` 留白一致性：若任务指令或观察表要求补全循环/箭头，检查学生版对应 `diagram` 是否存在 `role: "blank"` 节点或留空边，防止闭环答案提前印死在图上；
     - `meta`/时长/检测隔离检查：核对顶层 `meta`、环节时长求和、当堂检测教师答案要点存在且零泄漏入学生版；
  3. `precheckOnly` 为 `false` 且零阻断错误时，自动调用 `render_documents.py` 与 `verify_rendered_outputs.py` 终检，一次返回无损 JSON（产物文件清单、字节大小、`soft-metrics`、`advisory` 与结构化修复指针）。
- **价值**：阶段 5 从 `7 步 / 1.06M tokens` 压至 `1–2 步 / ~180k tokens`，彻底省去模型手拼命令、忘加文件名后缀与交付前列目录等无效消耗。

### 4. 公共底座运行期调优与通用护栏（`geospark-ai-host`）

- **压缩与目录瘦身**：对齐 LobsterAI 实证配置，设置 `compaction-basic` 的 `headroomTokens: 8192` 与 `tool-skill` 的 `catalogDescriptionMaxLength: 100`；在业务预设中移除与教学无关的 `tool-ralph`、`workflow-ptc`、`tool-workflow`、`plan-mode`，并实测评估关闭 `workspace-changes`。
- **通用 `edit-progress` 护栏**：约 70 行通用插件，通过文件前后 SHA256 哈希监控连续失败或无进展循环编辑，达到阈值时通过运行期提示收敛或暂停，不再依赖在 `SKILL.md` 里反复喊话“禁止多轮 edit”。
- **课程方案 Skill 极薄化**：上述工具与护栏到位后，`cn-high-school-geography-lesson-planning` 的 `SKILL.md` 与 `references/` 将剥离全部路径探索、抓页配额、脚本命令与防呆细则，只聚焦**“课标为纲 × 教材为骨 × 表层多风格示范 × 微提问与四轨分工”**。

---

## 五、实施前待确认的 3 项架构决策

在进入 Phase 0 编码前，需先明确以下 3 项边界：

1. **对外 Preset 形态**：是否直接拆为 **两个独立对外 Preset**（`geo-explainer`「地理讲题与真题研析」与 `geo-lesson-planner`「高中地理课程方案设计」），还是保留一个统一入口？
   - *建议*：拆为两个独立 Preset（物理隔离最彻底、KV 缓存最稳、UI 参数栏随预设自动切换更直观）。
2. **`generator` / `question`（模拟题润色与快测出题）的归属**：暂归入 `geospark-ai-explainer`、单独拆第 3 个小 Bundle，还是暂作可选挂载？
   - *建议*：Phase 0 先平滑归入 `geospark-ai-explainer` 保持现有 156 条单测零破坏，后续视使用频率决定是否独立拆包。
3. **本机 DSH `0.2.2-rc.5` 宿主接口实证摸底（Phase 0 前置检查）**：
   - 核实 `app.asar` 中 `compaction-basic` 的 `headroomTokens` 配置键、`workspace-changes` 禁用在当前桌面端是否无副作用；
   - 核实 `geo-researcher-internal` 通过 `subagents.startActivation` 仅开放 `web_search` + `geo_web_fetch` 的 `tools.restrict` 精确白名单行为；
   - 核实 `geospark-ai-ui` 同时感知多个 Preset ID（`geo-explainer` / `geo-lesson-planner`）时的会话状态同步与隔离边界。

---

## 六、分期实施路线图与量化验收指标

| 期次 | 目标与交付物 | 主要改造范围 | 验收门槛 |
|---|---|---|---|
| **Phase 0：多 Bundle 物理拆分与安装器升级** | 拆出 `geospark-ai-host` / `geospark-ai-explainer` / `geospark-ai-lesson` / `geospark-ai-ui` 四个 Bundle；讲题与课程方案物理分离为独立 Preset；升级 `geospark-ai-ui`、`scripts/setup.mjs`、`packages/geospark-ai` CLI 与 `scripts/geo-verify.mjs` | Bundle 目录、exports、`cordis.patch.yml`、UI、CLI、校验脚本 | `npm run verify:geo -- --source` 0 失败；现有 156 条单测全绿；重启 DSH 后双 Preset 独立挂载且讲题流水线 100% 零回归 |
| **Phase 1：底座调优 + 两大确定性工具** | 落地 `geo_lesson_basis` 与 `geo_lesson_build`；接入 `headroomTokens: 8192`、裁剪编码冗余插件与通用 `edit-progress` 护栏 | `geospark-ai-host`、`geospark-ai-lesson`、`test/` | 新增无损 JSON 与错误分支单测全绿；重启 DSH 实测阶段 1 与阶段 5 均压至 ≤ 2 步 |
| **Phase 2：干净取证引擎 + 隔离调研 Preset** | 落地 `geo_web_fetch`、`geo-researcher-internal` 内部隔离预设与 `geo_lesson_research`；对课程方案 `SKILL.md` 及 `references/` 做工程杂念瘦身 | `geospark-ai-host`、`geospark-ai-lesson`、课程方案技能目录 | 实测政府网/学术页抓取成功率显著提升、单页上下文返回受控；主会话上下文不再出现数万字原始长网页 |
| **Phase 3：双维度 A/B 验收与收口** | 重启 DSH 跑回归课题（`选必2·2.6`）＋ 2 节留出新课题（1 节 45 分钟整课 + 1 节 10 分钟片段课），按 `evals/lesson-planning/standards/rubric-standard.md` 盲评并审轨迹 | `outputs/`、`evals/`、同步更新 `docs/engineering/验收待办.md` 与 `决策记录.md` | **效率目标**：单课从 1211 的 `2.50M / 29 步 / 9.2 min` 降至 **`0.7M–1.1M / 10–14 步 / 3–4 min`**；**质量目标**：学案以扩展实证为主体告别“抄教材”，`G1/G2` 零硬伤 |
