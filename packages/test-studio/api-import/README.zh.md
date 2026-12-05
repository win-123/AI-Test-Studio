---
description: "将 HAR 1.2 捕获记录和 OpenAPI 3.x JSON 文档导入为经过脱敏、可审核的 API 请求资产，供测试工作台使用。"
kind: "package-library"
---

# @ai-test-studio/api-import

[English](README.md) | 中文

## 概述

将捕获的 HTTP 流量和 OpenAPI 3.x JSON 文档导入为可审核的 API 请求资产。导入器会归一化请求方法、URL、请求头、查询参数、请求体和预期响应状态。它不会发起网络请求，也不会解析凭据或执行导入的请求。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

当 API 测试工作区需要将 HAR 捕获记录或 OpenAPI 3.x JSON 契约转换为可编辑请求资产时，使用此库。HAR 导入会保留捕获的请求详情。OpenAPI 导入会根据操作、参数、示例和 Schema 样例创建请求草稿。

```ts
import { importHar, importOpenApi } from '@ai-test-studio/api-import'

const captured = importHar(harDocument)
const contract = importOpenApi(openApiDocument)
```

两个函数都会返回归一化请求、结构化问题，以及已导入条目、已跳过条目和脱敏值的数量。存在脱敏或警告的导入请求必须先经人工审核，才能回放。

## 理解实现

<details>
<summary>实现细节——点击展开</summary>

该包将不同格式的解析与共享的 `ApiRequestCase` 资产类型分离。HAR 解析会保留捕获位置和可选的响应预期。OpenAPI 解析会展开受支持的操作和本地 JSON Pointer 引用，然后根据显式示例或受限的 Schema 样例创建请求草稿。

默认会脱敏敏感请求头、查询参数和 JSON 请求体属性。HAR 捕获中的 URL userinfo 会被移除。OpenAPI 安全声明和不支持的 Cookie 参数会产生审核警告；认证信息必须单独配置在 Host 凭据库中。

API Replay 包负责网络策略、请求执行和密钥解析。Desktop Host 负责授权和凭据访问。

</details>

## 进一步探索

- [API Replay](../api-replay/README.zh.md)——在 Host 管理的网络策略下执行导入请求。
- [AI Test Studio Client Plugin](../../client/ui-test-studio/README.zh.md)——导入请求、配置环境并运行 API 工作流。

## 已知限制与后续工作

- 不解析 OpenAPI YAML 输入；导入前请先转换为 JSON。
- 不展开 Swagger 2.0、外部引用、回调、Webhook、链接、多部分文件上传、Cookie 注入和高级参数序列化。
- 导入器会选择第一个适用的 Server URL。服务器选择和变量编辑由工作区负责。
- 根据 Schema 生成的请求体只是草稿，不保证是有效测试数据。回放前请审核。
- 导入器不会根据安全方案推断凭据，也不会存储密钥。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
