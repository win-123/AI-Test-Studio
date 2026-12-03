# AI-Test-Studio

**面向 AI 开发、软件测试与智能 Agent 工作流的一体化工作台。**

AI-Test-Studio 是一个独立的 AI 应用，旨在将 AI 辅助开发、智能 Agent、开发工具和可扩展能力整合到统一的工作空间中。

项目提供 Web 和 Desktop 两种应用形态，支持多种 AI 模型服务，并拥有独立的应用账号体系。

**自选模型，自主配置，让 AI 成为你的开发伙伴。**

[English](README.md)

---

## 产品功能

### AI 智能开发工作台

- 提供 AI 辅助开发和 Agent 工作流。
- 通过插件和模块化组件扩展应用能力。
- 支持项目、文件、终端及开发任务相关工具。
- 提供 Web 和 Desktop 两种使用方式。

### 多模型服务接入

AI-Test-Studio 采用 BYOK（Bring Your Own Key，自带 API Key）模式。

- 用户可以自行配置 DeepSeek API Key。
- 用户可以自行配置 OpenAI API 凭据。
- 根据集成能力支持其他兼容模型服务。
- 模型配置与 AI-Test-Studio 应用账号独立管理。

AI-Test-Studio 不会因为用户注册了应用账号就自动提供模型额度，也不会将模型 API 使用费用包含在应用账号中。模型调用、费用、速率限制和访问权限由用户所配置的模型服务商决定。

### AI-Test-Studio 独立账号体系

AI-Test-Studio 拥有自己的应用账号系统。

- 支持使用邮箱和密码注册、登录。
- 支持游客模式，无需注册即可使用应用。
- 独立管理 AI-Test-Studio 应用登录状态。
- 应用账号凭据与模型 API Key 分开保存。

AI-Test-Studio 账号用于标识应用用户，不是模型服务商账号，不提供模型额度，也不代理模型 API 请求。

用户登录或退出 AI-Test-Studio 账号时，设计上不会清除用户本地配置的模型 API Key。

### 可扩展架构

项目采用模块化架构，支持扩展 Agent 能力、开发工具、插件和工作流。

---

## 应用版本

### Web 版本

启动 Web 开发环境：

```bash
pnpm dev:web
```

### Desktop 桌面版本

启动桌面端开发环境：

```bash
pnpm dev:desktop
```

桌面端更多开发说明请查看：

[apps/desktop](apps/desktop/README.zh.md)

---

## 快速开始

### 环境要求

- Node.js（如果项目配置指定了版本，请使用指定版本）。
- pnpm。
- Git。

### 克隆项目

```bash
git clone https://github.com/win-123/AI-Test-Studio.git
cd AI-Test-Studio
```

### 安装依赖

```bash
pnpm install
```

### 启动 Web 版本

```bash
pnpm dev:web
```

### 启动 Desktop 版本

```bash
pnpm dev:desktop
```

---

## 模型配置

AI-Test-Studio 不要求用户使用某一家特定模型服务商。

使用 AI 功能时：

1. 打开应用中的模型或服务商设置。
2. 选择支持的模型服务商。
3. 按要求填写自己的 API 地址和 API Key。
4. 选择需要使用的模型。
5. 保存配置并开始使用。

API Key、模型权限、调用费用及速率限制均由对应模型服务商管理。

**重要说明：AI-Test-Studio 应用账号与模型服务商凭据是两套独立身份。**

---

## AI-Test-Studio 独立账号服务

独立账号服务位于：

`services/account-service/`

该服务负责 AI-Test-Studio 应用级账号和会话管理，包括：

- 用户注册。
- 邮箱和密码登录。
- 登录会话刷新。
- 当前用户信息查询。
- 用户退出登录。

该服务仅负责 AI-Test-Studio 应用身份管理。

它不负责：

- 发放 AI 模型使用额度。
- 代理用户向模型服务商发送请求。
- 保存用户的模型 API Key。
- 替换上游组件原有的身份认证机制。

本地配置、API 接口和部署说明请查看：

[账号服务文档](services/account-service/README.zh.md)

---

## 项目目录

| 目录 | 说明 |
|---|---|
| `apps/desktop/` | Desktop 桌面应用 |
| `apps/` | 应用程序相关模块 |
| `packages/` | 共享库和模块化能力 |
| `services/account-service/` | AI-Test-Studio 独立账号服务 |
| `docs/` | 开发文档与架构文档 |
| `native/` | 原生集成及相关组件 |
| `python/` | Python 相关组件 |

---

## 开发文档

更多开发资料：

- [开发指南](docs/development.md)
- [架构文档](docs/architecture.md)
- [桌面端开发文档](apps/desktop/README.zh.md)
- [Agent 开发说明](AGENTS.md)

开发时请同时遵循对应应用和模块目录中的开发说明。

---

## 上游项目与致谢

AI-Test-Studio 基于开源项目 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的代码基础独立开发。

感谢上游项目在架构设计、工程实现和开源社区方面所作出的贡献。

DeepSeek Harness 是 AI-Test-Studio 的上游技术基础，而不是 AI-Test-Studio 的产品名称。

源自上游项目的组件及第三方依赖仍遵循各自适用的许可证和声明。

---

## 参与贡献

欢迎提交代码贡献、问题反馈和功能建议。

提交代码前，请：

1. 阅读相关开发文档。
2. 遵循项目现有代码规范。
3. 对修改内容执行相应测试。
4. 清晰说明修改内容和目的。

---

## 开源许可

本仓库包含 [MIT License](LICENSE)。

第三方依赖及其许可证信息请查看：

[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)

---

**AI-Test-Studio —— 你的 AI 工作台，你的模型，你的工作流。**
