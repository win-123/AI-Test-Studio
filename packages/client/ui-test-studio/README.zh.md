---
description: "在测试工作台中管理本地测试项目、需求、版本化场景、API 环境、安全凭据和由 Host 执行的 API 工作流。"
kind: "package-reference"
---

# AI Test Studio Client Plugin

[English](README.md) | 中文

## 概述

使用测试工作台管理项目，将需求关联到版本化测试场景，配置 API 环境和安全凭据，并通过 Desktop Host 执行 API 工作流。项目资产和执行历史保存在 Session 历史之外。API 流量仍受 Host 管理的网络策略约束。

## 目录

- [使用本包](#use-this-package)
- [Host 路由](#host-routes)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

工作台提供本地项目规划和 API 测试执行界面。测试资产与 Agent Session 历史分开保存，网络请求通过经过认证的 Host 路由发送。

### 何时选择本包

当你需要按项目管理需求、可审核的测试场景、HAR 或 OpenAPI 导入、环境变量、安全凭据、顺序 API 回放和有界执行历史时，选择此工作台。模型对话仍使用现有 Harness UI 和 Agent Runtime；此插件不会添加测试专用 Agent 或提示词。

### 网络授权

Host 从 `AI_TEST_STUDIO_ALLOWED_ORIGINS` 读取精确允许的 Origin。默认使用 HTTPS。只有明确授权的目标确实需要 HTTP 时，才设置 `AI_TEST_STUDIO_ALLOW_HTTP=true`。回放引擎仍会拒绝 loopback、私有、链路本地和特殊用途地址。

## Host 路由

- `GET /api/test-studio/projects` — 列出项目。
- `POST /api/test-studio/projects` — 创建或更新项目。
- `POST /api/test-studio/projects/delete` — 删除没有需求或场景的项目。
- `GET /api/test-studio/assets?projectId=<id>` — 列出一个项目的需求和场景。
- `POST /api/test-studio/requirements` — 创建或更新需求。
- `GET /api/test-studio/analysis/agents` — 列出可用于分析的 Harness 实时模型路由。
- `POST /api/test-studio/requirements/analyze` — 使用选定模型路由创建独立 Agent 并分析需求。
- `GET /api/test-studio/requirement-analyses?requirementId=<id>` — 读取需求分析版本历史。
- `POST /api/test-studio/requirement-analyses/review` — 确认或驳回分析结果。
- `POST /api/test-studio/requirements/delete` — 删除未关联场景的需求。
- `POST /api/test-studio/scenarios` — 创建或更新版本化场景。
- `POST /api/test-studio/scenarios/delete` — 删除场景。
- `POST /api/test-studio/replay` 和 `POST /api/test-studio/workflow` — 执行 API 请求。
- `GET /api/test-studio/state` 和 `GET /api/test-studio/history?id=<id>` — 读取工作区状态和脱敏后的执行历史。

## 理解实现

<details>
<summary>实现细节——点击展开</summary>

Host 端负责持久化领域数据、凭据和网络执行。Client 端呈现项目、需求、场景和 API 工作区。项目资产使用 `ai_test_studio` 域存储，不写入 Session 事件。

域版本 3 在项目、需求和场景表的基础上新增独立版本化的需求分析记录。它兼容版本 1 和 2 数据；旧记录保持可读，旧安装中的新分析表初始为空。域会在打开时校验记录，并在更新内存状态前先提交每次写入。

保存编辑后的场景会递增版本号，并将审核状态重置为草稿。需求被场景引用时不能删除。项目包含需求或场景时不能删除。

</details>

## Java 白盒工作台（Phase 23）

新增「Java 白盒」导航，可选择项目上下文并导入 JaCoCo XML、Java 源码、独立 class 文件和 WAR/JAR。工作台会展示行/分支/方法覆盖率、未覆盖方法、直接 Spring MVC 路由、字节码调用链、下游 Service/Repository，以及当前 API 请求集合到接口与 JaCoCo 方法的保守关联。

原始源码、class 字节和归档内容仍只在页面会话内解析；可将有界的覆盖率与关联摘要保存到项目，并在统一报告中心查看。WAR/JAR 仅做有界 ZIP 清单检查，不会自动解压或执行归档内容。详见 [Phase 23 设计与边界](../../../docs/ai-test-studio/phase23-java-whitebox-workbench.md) 和 [Phase 24 持久化设计](../../../docs/ai-test-studio/phase24-java-whitebox-evidence-persistence.md)。

## JaCoCo 快照对比（Phase 26）

在 Java 白盒工作台中，可选择当前项目下两份已保存快照，对比行、分支、方法等 JaCoCo 计数器的覆盖项变化、总项变化和覆盖率百分点变化。缺失计数器或空覆盖率保持不可比较；未覆盖方法数量仅展示摘要差异，不推断被截断的完整方法集合。报告之间的差异不构成某次 API 执行导致覆盖率变化的因果证明。详见 [Phase 26 设计与边界](../../../docs/ai-test-studio/phase26-java-coverage-delta.md)。

## 进一步探索

- [API Import](../../test-studio/api-import/README.zh.md) — 将 HAR 和 OpenAPI 3 JSON 文档转换为请求资产。
- [API Replay](../../test-studio/api-replay/README.md) — 在 Host 管理的网络策略下执行顺序 API 工作流。
- [Test Studio Domain](../../test-studio/domain/README.md) — 共享项目、需求、场景和执行器类型。
- [Storage Domain](../../storage/storage-domain/README.zh.md) — 持久化且经过 Schema 校验的记录。

## 已知限制与后续工作

- Markdown 和 TXT 需求文件会按二级标题与列表验收标准拆分。AI 分析已复用当前 Harness 模型路由，保存独立版本，校验脱敏需求文本中的原文证据，并支持人工确认/驳回；PDF/Word 解析尚未接入。
- 测试场景以草稿形式编辑；AI 测试用例生成，以及将已确认测试点转换为结构化场景，属于下一阶段。
- Playwright 录制与回放、k6/JMeter 执行能力已在独立工作区持续建设；Java 白盒工作台已支持 JaCoCo XML、单独 class 文件、Java 源码和 WAR/JAR 清单的会话内分析。归档自动解包仍未开放；Phase 24 已支持项目级摘要快照持久化和统一报告中心集成；Phase 25 可在 API 工作流执行时关联同项目的 Java 白盒基线快照，并在执行历史中追踪该引用。该引用不代表本次执行产生了新的 JaCoCo 覆盖率。
- 统一报告中心已接入 UI、API、性能和 Java 白盒摘要报告。没有导入 JaCoCo 运行时报告时，Java 行/分支/方法覆盖率保持为空，不会用静态分析结果替代运行时覆盖率。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>

## JaCoCo 快照数据完整性（Phase 27）

保存的覆盖率快照会校验每类计数器的 `covered + missed = total`，并拒绝重复计数器类型，避免错误汇总进入历史对比。该校验只验证报告内部计数一致性，不替代 JaCoCo 原始报告的真实性校验。


JaCoCo XML 导入后还会在浏览器侧校验规范化结果：计数器类型唯一、计数总和一致、百分比范围及其与覆盖计数的数学一致性。此校验用于阻止异常解析结果进入快照保存流程，不替代对 XML 来源真实性的验证。


## JaCoCo XML 导入安全边界（Phase 28）

JaCoCo XML 导入继续限制为 20 MiB，并增加 XML 元素数量（最多 500,000）与嵌套深度（最多 128 层）限制。解析器要求唯一的 `report` 文档根节点，拒绝 DTD/自定义实体、未知实体、重复属性、重复计数器、缺失的 `missed/covered` 属性以及超出安全整数范围的计数。聚合只读取当前节点的直接子计数器，不会将嵌套节点的计数误算为父级汇总。详见 [Phase 28 设计与边界](../../../docs/ai-test-studio/phase28-jacoco-xml-parser-hardening.md)。
