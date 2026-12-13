# 地理教师工作台 Bundle 底座开发任务书

交给实现 Agent 的任务：在 `codex/teacher-workbench` 分支为 DSH Desktop `0.2.2-rc.5` 建立可安装、可检查、可升级、可回退的多 Bundle 装配。以分支已有的讲题、课程 T0 和 UI 作为接入方。完成条件是同一套装配从源码检出和 npm 打包产物都能运行。课程 T1–T4、蓝图设计、提示词、网页取证策略和界面优化另行立项。

## 起点与参照

先读 [AGENTS.md](../../AGENTS.md)、[DSH 运行基线](../engineering/DSH-运行基线.md)和[已有 T0 记录](../engineering/T0-真实交互入口验证记录.md)。检查当前分支与工作区差异，保留其他 Agent 的在途修改。LobsterAI 的参考点是由 profile 组合多个 Cordis Bundle，各包拥有自己的 patch 和生命周期；地理项目按自身已有能力划界。[LobsterAI 的 Bundle 目录](https://github.com/netease-youdao/LobsterAI/tree/129c2f0e83e9bdc46fb06c1f61e492a113a9c9d8/dsh-bundles) · [宿主装配示例](https://github.com/netease-youdao/LobsterAI/blob/129c2f0e83e9bdc46fb06c1f61e492a113a9c9d8/dsh-bundles/lobsterai-host/cordis.patch.yml)

当前差距可从三个入口核实。正式 CLI 的 MANAGED_PACKAGES 包含旧预设、UI 和数据；课程测试 profile 另外手列课程包；发布演练又维护一份包清单。因此，课程在测试 profile 可用，不能证明用户通过正式安装器也能装到它。[CLI](../../packages/geospark-ai/bin/cli.mjs) · [课程测试 profile](../../scripts/lesson-t0-profile.mjs) · [发布演练](../../scripts/release-dry-run.mjs)

## 目标边界

| 装配单位 | 本轮职责与兼容决策 |
| --- | --- |
| 新增 geospark-ai-host | 挂在 profile 层，提供工作台宿主诊断。首个可观测契约为 GET /geo/health 返回 status、宿主包名和版本；在未激活业务会话时也可访问。路由随插件卸载回收。 |
| geospark-ai-preset | 继续承载已有讲题、题库、考点、命题插件和旧会话兼容。沿用包名与 geo-teacher、geo-solver-internal ID，以及 /geo/core/health。geoKernel 和消费者维持同一隔离组。 |
| geospark-ai-lesson | 将已有 T0 包纳入正式安装、升级、卸载和发布流程。保留现有预设 ID、客户端入口、隔离关系及显式 peerDependencies。其技能资源当前借用旧包，单独部署测试应按真实依赖闭包安装。 |
| geospark-ai-ui | 负责已有工作台输入区。保留旧客户端入口与按会话隔离的状态；T0 已归课程包所有的客户端挂载点保持唯一。 |
| geospark-ai-data 与 geospark-ai CLI | 数据包只进 dependencies，继续支持 --no-data。CLI 负责装配和发行，属于开发与安装入口。 |

## 执行顺序

1. **固定基线。** 记录提交、宿主版本、原四包发布演练及已有测试结果。在临时 DSH_HOME 中保存一份旧 profile 及可恢复会话样本。对已知的本机依赖解析问题保留原始失败信息。
2. **建立统一组件清单。** 每项记录包名、相对目录、是否 Bundle、是否可选数据。复用 CLI 的清单生成正式和测试 profile，并供打包脚本枚举发布单位。共享模块须能随 CLI tarball 交付。保留宿主自带 Bundle、第三方依赖及相对顺序；连续执行两次不能增加重复项。link、tarball 和 registry 安装使用同一组包名。
3. **接入宿主和现有业务包。** 每个 Bundle 的 package.json 声明 dsh.bundle.patch，插件经 exports 加载。profile 依赖安装完成后检查解析出的包及 patch。宿主健康与题库健康分别探测。跨包只用声明过的依赖和导出；工具、Persona 和领域服务按预设作用域挂载。重挂载时验证全局路由和命令只有一个所有者。
4. **完成迁移与发行演练。** 从只有旧预设、UI 和可选数据的 profile 升级。安装失败时恢复原 manifest 和锁文件并验证旧 profile 可解析。卸载只清理本项目托管项。打包检查覆盖 CLI、四个 Bundle 和数据包，核对每个 patch、导出、客户端资源和许可证确实在 tarball 中；从实际 tarball 安装一次，防止本地 link 掩盖缺文件。同步开始开发入口和安装说明。
5. **真实宿主验收。** 使用独立测试 profile 完整退出并重启 DSH。检查宿主健康、已有讲题链路、盲做能力边界、T0 入口、旧会话恢复。额外以仅宿主 Bundle 和必需的 DSH 内置包启动，验证宿主层可单独加载。保存实际解析的 Bundle 清单、启动诊断和探测结果。

## 交付判据

| 场景 | 必须观察到 |
| --- | --- |
| 全新安装 / 重复安装 / 无数据安装 | 全新装配含四个业务相关 Bundle；纯数据包不在 bundles。重复安装结果稳定。--no-data 时去掉可选数据，其他装配与用户已有第三方包保留。 |
| 旧版升级 / 故障回退 / 卸载 | 已有会话能续用；构造安装失败后旧配置能启动；卸载后个人配置、课程产物及第三方组件可用。 |
| npm 发行 | 六个发布单位均通过演练；从 tarball 安装后可启动，业务资源、导出和许可可达。公网发布由仓库所有者决定。 |
| 运行时隔离 | 无业务会话时宿主健康可读；原健康地址继续工作；盲做仅收到题面和题面图，子会话无法调用禁用工具；已有课程 T0 行为通过回归。 |

在分支根运行以下仓库命令，并补齐上述迁移和安装用例。运行时验证使用本次独立桌面的 DSH_WEB_URL。

```powershell
npm.cmd run verify:geo -- --source
node --test "test/*.test.mjs"
npm.cmd run release:dry-run
npm.cmd run verify:geo -- --runtime
```

向用户交接时列明各包实际职责、安装/卸载入口、兼容的 preset ID、验证环境、通过与失败项以及尚未验证的场景。只有宿主重启与真实探测通过，才可声称运行时生效。
