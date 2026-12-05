# 高中地理 AI 教案生成与 RSI 评价标准重构说明

> **文档状态**：前期理论与大厂实践调研简报（核心共识已吸收至 v2 标准）。当前现行评测标准统一以 [rubric-standard.md](file:///e:/geo_edu_agent/evals/lesson-planning/standards/rubric-standard.md) 为唯一权威。
> **核心结论**：面向“常规高中课堂可用教案”与“师范生人机协同改教案”的短期目标，建议不以偏向信息技术整合的 TPACK 作为主骨架，而是对齐教育界与 AI 大厂的共同底座——**UbD 逆向教学设计（教-学-评一致性）+ ICAP（真伪探究分界）+ EQuIP / 学习科学原则**；在工程上，将**生成侧（Skill）与判卷侧（Rubric）物理隔离**，按课型分轨硬化行为锚点，并用**“异构好教案 + 伪探究陷阱”双向压测**校准标准，最终以师范生修订反馈驱动 RSI 自进化闭环。（整理时间：2026 年 12 月）

## 一、项目边界与核心闭环

* **产物定位**：常规高中地理课堂可直接使用的**高质量教案初稿**（不强行堆砌炫技式 AI 互动，技术与图件按需服务于地理推理）。
* **短期用户与价值闭环**：面向地理师范生与新教师，通过**“AI 生成高起点初稿 → 师范生对照标准挑刺、纠偏并改造成符合自身偏好的教案”**，同步训练教学设计与**AI 教学判断力（AI Pedagogical Judgement）**——即在专业判断下决定接受、改编还是拒绝 AI 产物的能力（[Abrahams, 2026](https://ijlter.org/index.php/ijlter/article/download/17085/pdf)；[ResearchGate, 2026](https://www.researchgate.net/publication/418012726_Examining_Pre-service_Teachers'_AI-Integrated_Lesson_Planning_Through_the_TPACK_Framework)）。
* **标准的双重身份**：
  * **对机器（RSI 底座）**：提供可跨样本聚合的诊断与归因信号，防迭代退化；
  * **对人（教研支架）**：充当师范生给 AI 教案“体检”的可操作清单，避免“一键生成、直接照抄”。

## 二、学科思想与认知梯度的关联机制

前期直接蒸馏优质教案效果不佳，根源在于模型只学到了表层的环节模板，没有学到环节背后的认知跃迁逻辑。结合教材逆向拆解与 [《地理教学》2026 年第 18 期](https://dljx.ecnu.edu.cn/CN/Y2026/V0/I18) 引入的地理学三阶范式（**知识描述 → 格局过程耦合 → 人地系统模拟预测**），两者的机制可明确为三层：

1. **不变的底核（学科思想 / 学科本底性）**：决定了这节课的终点与**必须跨越的关键认知坎**（例如从单一要素识别跃迁至多要素时空耦合与人地权衡）。因此无论人教版还是湘教版，核心认知坎高度一致。
2. **可变的路径（认知梯度）**：本质上是**“学生生活前概念 → 必经认知坎 → 学科思想”**之间认知落差的阶梯化拆解。不同教材选用的锚点案例、演绎或归纳顺序不同，因此台阶外形“大同小异”。
3. **工程转译原则**：借鉴 [UbD 逆向教学设计](https://emstudio.pro/blog/lesson-planning/backward-design)（预期结果 → 评估证据 → 学习活动），在评测前将本课**“2–3 个不可跨越的地理认知坎”**写入《冻结课题判据》守住学科底线，而把具体案例选择与教学环节组织权留给生成模型和后续修订的师范生。

## 三、为什么不用 TPACK 当主骨架：教育界与 AI 大厂的真实共识

TPACK 的核心是“信息技术整合能力”，而本项目聚焦“常规课堂高质量教案”。检索教育实证与 Google、Anthropic、OpenAI 公开方案可见，**三家大厂均未以 TPACK 为主标准**，而是高度收敛于**学习科学原则、学科认知进阶（Learning Progressions）与失效模式导向的 Rubric**。TPACK 中对常态地理课最有价值的 **TCK**（地理图件与数字资源是否承载证据推理与学习产出，而非表面展示，见 [吴铃铃、王民，2026](https://dljx.ecnu.edu.cn/CN/Y2026/V0/I18)）可直接吸收进 D3 维度，无需拆成七维打分。

| 理论框架 / 大厂实践 | 核心评价抓手 | 实证与工程特征 | 映射到本项目标准 |
| :--- | :--- | :--- | :--- |
| **UbD 逆向设计 & 教-学-评一致** | 预期结果（学科思想）→ 评估证据 → 学习活动三者咬合 | 多个 LLM 教案框架以其为骨架，保留教师自主权且显著优于裸模型（[ResearchGate](https://www.researchgate.net/figure/The-overview-of-our-LLM-based-lesson-plan-generation-framework-LPdenotes-lesson-plan_fig2_397770019)，[Primer, arXiv:2611.16986](https://arxiv.org/html/2611.16986)，[《教育进展》2026](https://pdf.hanspub.org/ae_1884532.pdf)） | **总骨架**：统领 D1、D2、D5 闭环，解释“思想 → 梯度”机制 |
| **EQuIP 科学课程评价量表** | 0–3 分量表，聚焦三维素养落地、现象与证据驱动、连贯性 | Multi-LLM 评含地球科学在内的优质单元，诊断推理（86.1%）与改进建议（82.5%）高度对齐人类专家（[arXiv:2602.13243](https://arxiv.org/pdf/2602.13243)） | **国际原型**：直接对标现有 0–3 分锚点与“先诊断后打分”结构 |
| **ICAP 认知投入框架** | 被动（P）→ 主动（A）→ 建构（C）→ 交互（I）四级判定 | 学习科学公认的活动深度标准（[Chi & Wylie，引于 arXiv:2611.16986](https://arxiv.org/html/2611.16986)），清晰区分浅层参与与深层推理 | **抓伪探究**：照抄材料属 A（不达标），推导出新因果或方案才跨入 C |
| **Google DeepMind LearnLM** | 主动学习（有意义的挣扎）、管理认知负荷、适应起点、元认知 | 提出“教学法指令遵循”，刻意不将模型锁死在单一教学流派（[Google Blog](https://blog.google/products-and-platforms/products/education/google-learnlm-gemini-generative-ai/)，[LearnLM 报告](https://services.google.com/fh/files/misc/improving-gemini-for-education_v7.pdf)） | 支撑 D4 负荷控制，并验证“标准不限教学模板”的正确性 |
| **Anthropic Claude for Teachers** | 课标与认知进阶图谱 + 支架不替代思考 + 专抓 Failure Modes | 通用四桶（Pedagogy/Rigor/Formatting/Scaffolding）+ 分学科细则，定位为防 Skill 改版静默回归的基础设施（[Anthropic](https://www.anthropic.com/news/claude-for-teachers)，[Learning Commons](https://learningcommons.org/blog/claude-for-teachers-agent-skills/)） | **架构同构**：教材逆向库 + 两层门禁 + 根因标签防回归 |
| **OpenAI Study Mode** | 苏格拉底式提问、管理认知负荷、理解度检测、判断权归教师 | 先以系统指令上线收集真实师生反馈，再沉淀为模型训练信号（[OpenAI Blog](https://openai.com/ja-JP/index/chatgpt-study-mode/)） | 支撑“师范生批改反馈反哺 RSI”的渐进迭代节奏 |

## 四、如何破解“不够具体 vs 模板化”，并建成 RSI 底座

> **核心判断**：好标准不是给模型写死教学步骤的模板，而是与生成侧物理隔离、经得起“异构好教案不误杀、伪探究陷阱挡得住”双向压测的验收程序。

现有 `rubric-standard.md` 的工程外壳（硬门槛、冻结判据、双向盲测、根因 JSON）已与 [Rubrics as Rewards (arXiv:2507.17746)](https://arxiv.org/html/2507.17746v2)、[Judging the Judges (arXiv:2610.21179)](https://arxiv.org/html/2610.21179v1) 和 [L2-Bench (OpenReview)](https://openreview.net/pdf/8392c0d8b90407a9d0050c8a4b679fe8e7c6660f.pdf) 的三层标准结构高度一致。针对“标准不够具体”的真实缺口，可借鉴 [MiniMax M4 技术报告](https://www.minimax.io/blog/m4)（[XiaoHu.AI 解读](https://xiaohu.ai/article/minimax-m4-tech-report/)，[AI 科技评论](https://c.m.163.com/news/a/LDAFHL1N0511DPVD.html)）的三大机制落地：

1. **生成侧与判卷侧物理隔离（MSynth 机制）**：生成侧（Skill）只输入课标、教材逆向库与学情，**不暗示教学模板，生成时看不到判卷细则**；判卷侧（Rubric）则写实分维度行为锚点与反面陷阱（[SCRIBE, EMNLP 2026](https://aclanthology.org/2026.emnlp-main.797.pdf)），彻底消除“标准越细越模板化”的顾虑。
2. **顶层统一 + 按课型分轨细化（Scale-Out 机制）**：保留统一的 G1/G2 硬门槛与 D1–D5 骨架，在底层拆出**自然地理机理型、人文区位权衡型、区域综合诊断型**等子细则插件，解决“大一统标准偏泛”的问题。
3. **双向压测校准标准本身（Mill 机制）**：用同一课题的**2 份不同风格优质教案**检验标准是否“过死（误杀好解法）”，用**1 份高仿陷阱教案**（堆砌核心素养术语但含思维断层或伪探究）检验标准是否“过松（漏判伪优）”。

```text
┌─────────────────────────────┐        物理隔离（生成时不可见判卷细则）        ┌──────────────────────────────────────┐
│ 1. 生成侧（Skill·开放路径） │                                               │ 2. 判卷侧（Verifier·三层硬标准）     │
│ 输入：课标 + 教材逆向库     │                                               │ · 通用底线：代码闸门 + G1/G2 硬门槛  │
│ 不写死环节模板，保留创意    │                                               │ · 课型分轨：自然 / 人文 / 区域细则   │
└──────────────┬──────────────┘                                               │ · 单课冻结：2–3 个必经地理认知坎     │
               ▼                                                              │ 校准：Mill 双向压测（防误杀/防漏判） │
┌─────────────────────────────┐         送入独立评审与盲测                    └──────────────────┬───────────────────┘
│    常规课堂地理教案初稿     │ ───────────────────────────────────────────────────────────────► │
│  （含图件与学生证据包）     │                                                                  │
└──────────────┬──────────────┘                                                                  ▼
               ▼                                                              ┌──────────────────────────────────────┐
┌─────────────────────────────┐         脱敏挑刺记录沉淀为新陷阱/回归题       │ 4. RSI 根因归因与定向进化            │
│ 3. 师范生人机协同修订       │ ────────────────────────────────────────────► │ 聚合 failure_modes → 定位进化层      │
│ 体检挑刺、适配个人偏好      │                                               │ 驱动 Skill / 检索 / 图件 / 流程迭代  │
└─────────────────────────────┘                                               └──────────────────────────────────────┘
```

## 五、分阶段落地路线（基于现有文档平滑升级）

| 落地阶段 | 现有基础 | 核心升级动作 | 验收标尺 |
| :--- | :--- | :--- | :--- |
| **第一步：硬化锚点** | D1–D5 通用 0–3 分描述偏抽象 | 逐维补写基于 UbD、ICAP 与学习科学的分维度行为锚点，明确“常见陷阱”扣分项 | 不规定教法模板，但不同评委对 1/2/3 分边界无歧义 |
| **第二步：课型分轨** | 单一通用文本覆盖全高中地理 | 保持顶层骨架统一，拆出自然机理、人文权衡、区域诊断三套子细则；冻结判据必填“2–3 个地理认知坎” | 教研老师能直观看到不同课型的硬核地理抓手 |
| **第三步：Mill 压测** | 已规划 4 份校准集与独立留出集 | 每类课型配“2 份异构优质教案 + 1 份高仿陷阱教案”，反向校准裁判提示词与锚点 | 异构优质教案均获高分（无误杀），陷阱教案稳定扣分（无漏判） |
| **第四步：师范生回流** | 已有双视图输出与 `failure_modes` 协议 | 将人类评课视图转化为“师范生 AI 教案体检卡”；脱敏收集师范生与导师的批改挑刺，作为 RSI 定向补短板语料（必要时引入轻量模拟试答，参考 [PMC11799216](https://pmc.ncbi.nlm.nih.gov/articles/PMC11799216/)） | 形成“教案提质 → 教学判断力训练 → 真实失败回流”飞轮 |

## 参考依据

1. 吴铃铃, 王民. TPACK视域下中学地理数字资源应用深度研究——以2025年中图版45节优质课为例; 何永德. 从“知识描述”到“决策模拟”——地理学研究范式变迁对高中地理教学的启示与实践路径. [《地理教学》2026年第18期](https://dljx.ecnu.edu.cn/CN/Y2026/V0/I18).
2. He et al. Human Validation of Multi-LLM Evaluation for High-Quality K–12 Science Instructional Materials (EQuIP Rubric 0–3 Evaluation). [arXiv:2602.13243](https://arxiv.org/pdf/2602.13243) (2026).
3. Google DeepMind & Google Research. LearnLM: Improving Gemini for Learning & Learning Science Principles. [Google Blog](https://blog.google/products-and-platforms/products/education/google-learnlm-gemini-generative-ai/) / [Technical Report](https://services.google.com/fh/files/misc/improving-gemini-for-education_v7.pdf) (2024).
4. Anthropic & Learning Commons. Introducing Claude for Teachers and Open-Source Agent Skills. [Anthropic News](https://www.anthropic.com/news/claude-for-teachers) / [Learning Commons Technical Blog](https://learningcommons.org/blog/claude-for-teachers-agent-skills/) (2026).
5. OpenAI. ChatGPT Study Mode & Learning Science Design. [OpenAI Official Blog](https://openai.com/ja-JP/index/chatgpt-study-mode/) (2025).
6. MiniMax. MiniMax M4: Scaling Model Intelligence Under Compute Constraints (MSynth, Mill, Scale-Out/Scale-In). [MiniMax Research](https://www.minimax.io/blog/m4) / [XiaoHu.AI 技术报告解读](https://xiaohu.ai/article/minimax-m4-tech-report/) / [AI 科技评论](https://c.m.163.com/news/a/LDAFHL1N0511DPVD.html) (2026).
7. Gunjal et al. Rubrics as Rewards: Reinforcement Learning Beyond Verifiable Domains. [arXiv:2507.17746](https://arxiv.org/html/2507.17746v2) (2025); SCRIBE: Learning Reusable Skill Rubrics for Process Reward Models. [EMNLP 2026](https://aclanthology.org/2026.emnlp-main.797.pdf); Judging the Judges. [arXiv:2610.21179](https://arxiv.org/html/2610.21179v1) (2026).
8. Abrahams, W. Exploring Pre-Service Teachers' AI Pedagogical Judgement in Assessment Design. [IJLTER](https://ijlter.org/index.php/ijlter/article/download/17085/pdf) (2026); Examining Pre-service Teachers' AI-Integrated Lesson Planning. [ResearchGate](https://www.researchgate.net/publication/418012726_Examining_Pre-service_Teachers'_AI-Integrated_Lesson_Planning_Through_the_TPACK_Framework) (2026).
