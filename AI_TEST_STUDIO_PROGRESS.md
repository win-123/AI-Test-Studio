# AI Test Studio — 源码审查与第一阶段进展

> 当前交付是基于 DeepSeek Harness 源码快照的独立工作副本，不会修改原来的 `test-agent` 项目。此阶段完成了底座审查、产品架构边界和第一个 UI 插件骨架；尚不是可验收的完整测试产品。

## 1. 源码审查结论

### 1.1 仓库形态

- 上游项目：DeepSeek Harness，版本清单为 `0.2.3-alpha.2`。
- 根目录是 pnpm workspace monorepo，工作区覆盖 `apps/*`、`packages/*/*`、`native/*`、`vendor/*` 等。
- 主要应用入口包括 `apps/desktop`、`apps/web`、`apps/cli`。
- `apps/desktop` 是 Electron 桌面壳；它加载打包的 Web 前端，并由私有 Desktop Host 提供本地运行时能力。
- 实际 Web UI 不是集中在 `apps/web/src` 的单体 React 页面中，而是拆分在 `packages/client/*` 的多个 Cordis Client 插件里，再由 bundle/profile 组合加载。

### 1.2 架构优势

DeepSeek Harness 的关键价值是 Cordis 插件组合机制：模型适配器、工具注册、会话日志、Agent Loop、文件系统、沙箱、审批、MCP、UI 模块等都可以通过插件挂载、替换和卸载。

本项目应保留 Harness 的 Agent Runtime 与 Electron Host，不应该把 Harness 改造成一个硬编码的测试脚本执行器。AI Test Studio 的测试业务能力应作为独立领域模块和插件接入。

### 1.3 可直接复用的能力

| Harness 模块 | AI Test Studio 用途 | 处理策略 |
|---|---|---|
| `packages/core/agent`、`agent-loop` | Agent 生命周期、模型调用、工具循环、取消和事件 | 保留，不重写 |
| `packages/core/session` | Agent 会话事件日志和上下文恢复 | 保留；测试业务数据另建领域存储 |
| `packages/core/tools`、`system-prompt` | 注册测试领域工具、装配测试 Agent 指令 | 保留并扩展 |
| `packages/llm/*` | 模型适配和流式响应 | 保留 |
| `packages/credentials/*` | API Token、Cookie 等敏感凭据引用 | 复用安全边界，不把明文交给 Renderer |
| `packages/fs/*`、`sandbox/*`、`subprocess/*` | 本地项目文件访问、隔离执行、进程生命周期 | 复用接口，新增测试执行策略 |
| `packages/boot/plugin-manager` | Agent、Skill、MCP、插件安装与启停 | 复用扩展管理底座 |
| `packages/skill/*`、`packages/mcp/*` | 测试领域 Skill 与 MCP 扩展 | 复用机制，补充测试 Skills |
| `packages/api/job-controller` | 长任务状态和流式进度的参考实现 | 复用/适配执行任务状态模型 |
| `packages/client/ui-slots`、`ui-renderer` | 插件式 UI 装配 | 复用，产品页面独立开发 |
| `apps/desktop` | Mac/Windows 桌面壳、Host、打包和更新 | 保留并改产品标识/入口 |

### 1.4 浏览器能力

仓库包含 `packages/browser-use/browser-use` 浏览器提供方注册 seam，以及实验性 Playwright MCP、Chrome DevTools MCP、Stagehand 等提供方。它们是 UI 自动化 Agent 的可用基础，但当前源码不能等同于完整的 UI 测试产品：录制资产、可重复回放、测试断言、测试数据、稳定性校验、报告和用例版本管理仍需产品层建设。

### 1.5 本次源码检索没有发现的测试产品能力

在本次 ZIP 的源码与文档中检索 `k6`、`JMeter`、`Locust`、`Schemathesis`、`OpenAPI/Swagger`、HAR 导入和 API Replay 等关键词，没有发现可直接作为完整测试执行产品使用的模块。

注意：Harness 中存在名为 `packages/api/*` 的 API 包，但其职责主要是 Harness Host/Client 之间的 Remote API、Session、Settings、Workspace、Job 等通信，不代表已经具备 HTTP 接口测试平台。

因此以下能力需要在 AI Test Studio 中新增：

- 需求文档导入、解析、原文定位和需求追踪。
- 统一测试场景/测试用例领域模型。
- HAR、OpenAPI、cURL 导入与 API 请求回放。
- Playwright 测试资产生成、验证、录制、回放和 Trace 管理。
- k6、JMeter 等性能执行器和脚本生成。
- 执行任务编排、产物归档、测试报告和趋势分析。
- 测试领域 Agent、Skills、Executor 插件契约。

## 2. 目标产品分层

```text
AI Test Studio Desktop (Electron)
  └─ Product UI (独立 Client 插件 / 新导航 / 新工作台)
       ├─ 工作台与项目
       ├─ 需求分析与追踪
       ├─ 测试场景 / 测试用例
       ├─ UI 自动化
       ├─ API 自动化
       ├─ 性能测试
       ├─ 执行中心
       ├─ 测试报告
       └─ 扩展中心

Test Studio Domain
  ├─ Project / Requirement / TestScenario
  ├─ TestAsset / Environment / SecretReference
  ├─ ExecutionPlan / Execution / ExecutionEvent
  └─ Artifact / ReportSnapshot

Agent & Extension Layer (DeepSeek Harness)
  ├─ Requirement Analyst Agent
  ├─ Test Designer Agent
  ├─ UI/API/Performance Script Agent
  ├─ Reviewer / Failure Analyst Agent
  ├─ Skills / MCP / Plugins
  └─ Harness Agent Loop / LLM / Tools / Session

Execution Layer (new TestExecutor plugins)
  ├─ Playwright Executor
  ├─ HTTP/API Executor
  ├─ k6 Executor
  ├─ JMeter Executor
  └─ Future: Appium / Selenium / Locust / Java White-box Analyzer

Local Host & Persistence
  ├─ Project workspace and file authorization
  ├─ SQLite or other local domain-store adapter (decision pending spike)
  ├─ Credential references / encrypted secret storage
  ├─ Child-process supervision / cancellation / bounded logs
  └─ Artifact store and report snapshots
```

## 3. 统一领域模型原则

测试资产不应按 UI/API/性能三套互不相干的格式分别存储。核心 `TestScenario` 至少需要包含：

- `id`、`projectId`、`requirementIds`、`title`、`description`、`tags`。
- `scenarioType`：`ui | api | performance | mixed`。
- `preconditions`、`steps`、`inputs`、`assertions`、`testDataRefs`。
- `environmentRef`、`executorRef`、`assetRefs`、`version`。
- `createdAt`、`updatedAt`、`reviewStatus`、`sourceRefs`。

执行结果另行记录 `executionId`、场景版本、执行器版本、环境快照、状态、开始/结束时间、日志、截图/Trace/报告等 Artifact 引用。

覆盖率必须由真实可追踪数据计算；没有运行时覆盖数据时，覆盖率字段应为空值，而不是用 Agent 推测值填充。

## 4. Executor 插件契约方向

所有执行器遵循统一生命周期，不让 UI 直接调用 shell：

```ts
interface TestExecutor {
  id: string
  name: string
  version: string
  capabilities: string[]
  validate(config: unknown): Promise<ValidationResult>
  prepare(input: ExecutionInput): Promise<PreparedExecution>
  execute(input: PreparedExecution, signal: AbortSignal): AsyncIterable<ExecutionEvent>
  cancel(executionId: string): Promise<void>
  collectArtifacts(executionId: string): Promise<ArtifactRef[]>
}
```

执行器运行时需要统一实现工作目录限制、参数数组传递（避免拼接 shell 命令）、超时、取消、日志大小限制、网络目标白名单、凭据句柄注入和产物路径校验。

## 5. 本次代码变更

新增：

- `packages/client/ui-test-studio/`：AI Test Studio 的首个 Harness Client 插件。
- `TestStudioPage.tsx`：新的测试工作台页面，包含工作台、需求、用例、UI、API、性能、执行、报告、扩展等导航入口。
- `TestStudioPage.module.css`：独立的工作台视觉样式；指标没有真实数据时显示 `—`，不伪造通过率或覆盖率。

集成：

- `packages/bundle/web-app/package.json`：将新 UI 插件加入 Web bundle 依赖。
- `packages/bundle/web-app/cordis.patch.yml`：加载 `ui-test-studio` 插件。
- `apps/web/package.json`：加入构建依赖。
- `pnpm-lock.yaml`：补充 workspace importer 和引用。
- `tsconfig.client.json`、`tsconfig.host.json`：加入新插件项目引用。

当前 UI 插件沿用 Harness 现有 Sidebar panel list 和 `main` keyed slot 注册方式，作为第一阶段入口；它尚未完全替换 Harness 的整个外层导航/侧栏，也尚未连接真实项目存储、需求解析或执行器。

## 6. 验证状态与限制

已完成静态检查：

- 新增/修改的 package JSON 均可解析。
- `pnpm-lock.yaml` 可解析为 YAML。
- 新增的 4 个 TypeScript/TSX 源文件通过 TypeScript 编译器语法解析。
- 新插件已在 Web bundle patch、依赖和 TypeScript 项目引用中登记。

尚未完成：

- TypeScript 完整类型检查、Lint、单元测试、Web 构建、Desktop 打包和实际启动验收。
- 原因是当前执行环境只有 Node `v22.16.0`，没有 pnpm；而该源码根 `package.json` 要求 Node `^24.22.3 || >=26.13.1`，包管理器声明为 pnpm `11.28.5`。当前环境的 TypeScript 为 `5.8.3`，也不是仓库声明的 `^6.0.3`。
- 因缺少正确 Node/pnpm 与依赖安装，本次直接运行的 `tsc` 报告了 React 和项目引用产物缺失；这不能作为新插件已经通过类型检查的证据。

下一轮应在 Node 24.22.3+ / pnpm 11.28.5 环境完成锁文件重生成、依赖安装、`pnpm typecheck`、相关测试、`pnpm build:web` 和 `pnpm dev:desktop` 启动验证，再进入测试领域数据层与 API Executor 开发。

## 7. 上游约束

上游 README 将 DeepSeek Harness 标记为 Developer Preview，并明确提醒未来可能有破坏兼容性的变更。根项目许可证为 MIT；第三方依赖许可证以 `THIRD_PARTY_NOTICES.md` 为准。AI Test Studio 应保留上游 LICENSE 和第三方声明，不应把上游代码误标为自研。

## 8. 第二阶段：统一领域模型与执行器契约（已实现基础代码）

新增独立 workspace 包 `packages/test-studio/domain/`（`@ai-test-studio/domain`），不依赖 Electron、React 或具体测试引擎。

### 8.1 领域对象

- `TestProject`、`Requirement`、`TestScenario`、`ScenarioStep`、`TestAssertion`。
- `TestEnvironment`、`SecretReference`、`TestAsset`。
- `TestExecution`、`ExecutionSummary`、`ArtifactRef`、`RequirementCoverage`。
- 覆盖率 `coverageRatio` 明确允许 `null`，没有可追踪证据时不推断覆盖率。
- 环境变量允许普通值或 `$secret` 引用；领域对象不存储明文凭据。

### 8.2 Executor 扩展契约

统一 `TestExecutor` 生命周期：

1. `validate`：校验场景、配置和环境。
2. `prepare`：准备隔离工作目录和执行元数据。
3. `execute`：通过 `AsyncIterable<ExecutionEvent>` 流式返回状态、日志、进度、断言、指标和产物事件。
4. `cancel`：取消指定执行任务。
5. `collectArtifacts`：收集经 Host 校验的产物引用。

新增 `InMemoryExecutorRegistry`，支持按 ID 注册、查找、列出和注销执行器，并拒绝重复 ID。

### 8.3 校验能力

新增 `validateRequirement`、`validateScenario`、`validateExecutionTransition`，包括必填字段、版本、时间、步骤 ID 唯一性以及执行状态单向流转检查。

### 8.4 本阶段验证

- 使用当前环境 TypeScript 5.8.3 对领域包源码执行 `tsc -p packages/test-studio/domain/tsconfig.json`：通过。
- 对编译产物执行 Node.js smoke test：场景有效性及终态不可回退检查通过。
- Vitest 测试文件已添加，但当前环境缺少 pnpm、workspace 依赖和 Vitest 安装，尚未实际运行单测。
- 尚未实现具体 HTTP/Playwright/k6/JMeter 执行器；该包只提供领域模型、生命周期和注册表。

## 9. 第三阶段：HAR 导入器（已实现纯解析模块）

新增独立包 `packages/test-studio/api-import/`（`@ai-test-studio/api-import`）。

### 9.1 当前能力

- 解析 HAR 1.2 的 `log.entries`，将请求转换为统一的 `ApiRequestCase`。
- 提取 method、URL、headers、query、request body、响应状态码/MIME type 和 HAR 原始条目位置。
- 对 Authorization、Cookie、API Key、Token、Password、Secret 等敏感 Header、Query 和 JSON Body 字段默认脱敏。
- 清理 URL 中的 userinfo 凭据。
- 对无法安全自动识别的非结构化 Body 添加人工审核警告。
- 对损坏条目记录导入问题并跳过，不因单条异常导致整个 HAR 导入失败。
- 默认标记脱敏或存在警告的请求需要人工审核；可在明确受控的离线场景显式关闭脱敏。

### 9.2 当前边界

这是 HAR 解析和资产归一化模块，不是 HTTP Replay。尚未实现请求发送、DNS/重定向防护、凭据安全注入、断言执行、环境管理和执行产物采集。真实网络请求必须在后续 Desktop Host 执行器中实现，不能由 Renderer 直接发起。

### 9.3 验证

- 当前环境 TypeScript 5.8.3 编译 `api-import` 包：通过。
- Node.js 运行时 smoke test：HAR 请求导入、URL Query 脱敏、Authorization Header 脱敏通过。
- Vitest 用例已编写，覆盖默认脱敏、错误 HAR 结构和显式关闭脱敏；因当前环境没有 pnpm/依赖安装，尚未实际运行 Vitest。


## 10. 第四阶段：HTTP API Replay 执行器（已实现基础代码）

新增独立 workspace 包 `packages/test-studio/api-replay/`（`@ai-test-studio/api-replay`），提供 Host 侧 HTTP 请求回放能力与统一 `TestExecutor` 适配器。

### 10.1 已实现能力

- `replayHttpRequest`：Node Host 侧 HTTP/HTTPS 请求执行，不依赖 Renderer 的浏览器网络能力。
- 默认仅允许 HTTPS；HTTP 必须通过 Host 策略显式启用。
- 必须匹配用户批准的精确 Origin allowlist。
- 拒绝 URL userinfo、localhost、`.local`、`.internal`、私有/特殊用途 IP。
- DNS 解析后检查地址，并将连接 lookup 固定到已校验地址，降低 DNS rebinding 风险。
- 手动处理重定向，只允许同源跳转，限制最大跳转次数；303 和 POST 的 301/302 按常见语义转为 GET。
- 请求超时、AbortSignal 取消、响应体大小上限。
- 返回响应状态、耗时、响应头（敏感响应头脱敏）、响应文本和可选状态码断言。
- `ApiReplayExecutor` 实现统一 `TestExecutor` 生命周期，输出状态、日志、断言、进度和结束事件。
- Secret header 支持 `$secret` 引用，并通过 Host 注入的 `resolveSecret` 回调解析；Renderer 不接触凭据明文。
- Origin allowlist 通过 Host 注入的 `getPolicy` 提供，不接受 Renderer 自行扩大网络权限。

### 10.2 安全边界与当前限制

- 当前默认拒绝私有/内网地址。用户的内网测试环境需要后续单独设计显式授权策略，不能直接放开私网访问。
- 这是 Host 可调用的执行包，还没有接入 Electron IPC 命令、执行中心 UI、环境配置持久化或真实凭据库。当前阶段不能称为完整桌面端 API 自动化闭环。
- Secret 引用目前应用于 Header；请求 Body 的动态密钥变量替换尚未实现。
- 响应 Body 按文本返回，未实现 JSONPath 提取、数据关联、Schema 校验和断言 DSL。
- 未执行真实外部网络请求；验证仅覆盖策略拒绝路径。

### 10.3 本阶段验证

- 新增包源码使用当前全局 TypeScript 5.8.3、严格模式和临时 Node API 类型声明进行编译检查：通过。该检查不是仓库指定 TypeScript 6.0.3 的正式 workspace build。
- Node.js 运行时策略 smoke test：HTTP 默认拒绝、私有 IP 拒绝、URL userinfo 拒绝、非 allowlist Origin 拒绝，4 项通过。
- `pnpm-lock.yaml` YAML 解析：通过。
- Vitest、完整 workspace typecheck、Desktop IPC 集成和 Electron 启动：尚未运行。


## 11. 第五阶段：API 工作流、断言与数据关联（已实现模块级代码）

新增/扩展 `packages/test-studio/api-replay/`：

- 支持 URL、Header、Body 中 `${variable}` 标量变量插值；未定义变量和对象变量直接失败，不静默替换。
- 支持顺序请求之间的数据关联：从前序响应 JSON 提取变量，供后续请求使用。
- 增加受限 JSON path 读取，支持 `$.data.token`、`$.items[0].id`；不执行 JavaScript、不支持任意表达式。
- 增加状态码、响应 Header、JSON 字段断言；支持 equals、not_equals、contains、exists、greater_than、less_than、matches。
- `matches` 对正则长度和常见高风险结构做限制；复杂正则仍建议后续换用 RE2 类实现。
- 执行事件增加每个请求的断言明细和提取变量名称，不把提取到的敏感变量值写入事件。
- 执行器版本更新至 `0.1.0-alpha.4`，能力描述增加 JSON assertion、variable extraction 和 request chaining。

### 验证

- 使用当前 TypeScript 5.8.3 对 `types.ts` 与 `workflow.ts` 独立严格编译：通过。
- Node 运行时 smoke test：变量插值、JSON path、断言评估、变量提取、未定义变量拒绝共 6 项检查通过（含未定义变量拒绝及原型链属性不可读取）。
- Vitest、完整 api-replay workspace typecheck、Electron IPC 集成、真实网络请求及桌面端联调尚未运行。原因仍是当前容器没有仓库要求的 pnpm/依赖安装，且 TypeScript 版本低于仓库要求的 6.0.3。

### 本阶段边界

本阶段实现的是 API 工作流核心逻辑，不等于 API 编辑器和桌面执行闭环已完成。Electron Host IPC、API 编辑器和单请求回放已在第六阶段接入；环境管理 UI、凭据库接线、执行记录持久化、多请求工作流 UI 仍待后续阶段。


## 12. 第六阶段：API 桌面工作区与 Host 回放路由（已实现代码，待完整构建）

### UI

- API 自动化导航进入专用工作区，不再展示通用“模块建设中”占位页。
- 支持从本地选择 HAR 文件，使用既有 `importHar()` 解析并默认脱敏敏感字段。
- 展示请求列表、HTTP Method、URL、Headers、Body、预期状态码。
- 支持新增请求草稿、选择请求、编辑请求字段。
- 支持点击执行并展示 Host 返回的响应摘要/JSON。
- 对 HAR 导入警告和需人工复核请求显示提示。

### Host 接线

- Harness Host face 注册 `POST /api/test-studio/replay`，使用 `ctx.connection.fetch` 的认证路由机制。
- 请求体限制 1 MiB；校验 Content-Type、JSON 结构、HTTP Method、URL 长度、Header 数量/长度和状态码范围。
- Host 侧执行 `replayHttpRequest()`，Renderer 不直接请求目标业务 API。
- 目标 Origin 白名单只从 Host 进程环境读取：`AI_TEST_STUDIO_ALLOWED_ORIGINS`；Renderer 不能提交或扩大白名单。
- HTTP 默认关闭；只有 Host 环境显式设置 `AI_TEST_STUDIO_ALLOW_HTTP=true` 才允许。
- 无白名单时默认拒绝执行。响应 JSON 中常见 token/password/secret 字段和文本中的 token 类字段在返回 Renderer 前脱敏。
- 更新包依赖、TypeScript project references、根路径别名和 pnpm lockfile importer。

### 验证与限制

- Host Route 和 React 页面 TypeScript 语法 transpilation：通过。
- HAR importer smoke：敏感 Header 和 URL query 值脱敏通过。
- Replay policy smoke：HTTP 默认拒绝、loopback IP 拒绝通过。
- pnpm lockfile YAML 解析及 package.json importer 依赖一致性：通过。
- 完整 TypeScript build / Vitest / Electron 启动 / Host route integration test / 真实网络请求：未运行。当前容器没有 workspace `node_modules` 和 pnpm，Node 22.16.0 低于仓库要求。

### 当前尚未完成

- 环境变量/环境配置管理 UI。
- 与 Harness 安全凭据库集成；当前 HAR 凭据脱敏，Renderer 手工输入的请求 Header 仍为临时编辑态，未持久化。
- 私有/内网 API 的显式授权策略；当前 Replay 仍拒绝私有、loopback、link-local 和特殊用途地址，即使 Origin 在 allowlist。
- 多请求工作流 UI：Phase 5 的变量提取/请求串联/断言尚未通过此 Host route 暴露。
- 执行历史、持久化报告和取消按钮。
