# AI-Test-Studio 双账号体系 — 第三阶段

## 本阶段目标

在桌面工作区内提供 AI-Test-Studio 独立账号管理入口。用户进入工作区后仍可查看应用账号、注册、登录、切换账号和退出登录；DeepSeek Harness 原账号管理保持独立。

## 实现内容

- 将第二阶段的独立账号客户端与账号服务合并到当前桌面源码。
- 在 Electron 主进程增加 AI-Test-Studio 账号 IPC：读取当前用户、邮箱密码注册/登录、退出登录。
- IPC 只允许主应用主 frame 调用；Renderer 只能获得安全用户资料，不会获得 access token 或 refresh token。
- 在 `ui-settings-account` 增加独立 `AI-Test-Studio 账号` 设置页，桌面端显示，普通 Web 不显示。
- 支持登录/注册模式切换、邮箱、密码和可选显示名称；注册密码至少 12 个字符。
- 登录成功后显示邮箱、显示名称和邮箱验证状态；可切换账号或退出登录。
- 账号会话仍由 Electron `safeStorage` 加密保存；模型 API Key 继续使用 Harness 原凭据存储，不随应用账号退出而清除。
- 欢迎页保留 DeepSeek Harness 登录、AI-Test-Studio 登录/注册、模型 API Key 和游客入口。

## 当前限制

- 邮箱验证和密码找回尚未实现；当前服务端 `emailVerified` 状态仅作显示。
- 正式部署的账号服务地址尚未接入图形化设置；当前桌面主进程通过 `DSH_ACCOUNT_SERVICE_URL` 环境变量配置，默认仅指向 localhost 开发服务。正式发布时必须提供 HTTPS 地址和可靠配置方式。
- 本阶段尚未在用户的 macOS 环境执行完整 workspace typecheck、Vitest、Desktop build 或真实账号服务集成测试。
