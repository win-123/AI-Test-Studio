# AI-Test-Studio 双账号体系（第二阶段）

## 已接入桌面端欢迎页

- **DeepSeek Harness 登录**：保留原有 OAuth / 浏览器登录流程，不更换、不迁移 Harness 账号。
- **AI-Test-Studio 登录 / 注册**：新增独立邮箱密码入口，调用 `services/account-service` 的 `/v1/auth/login` 和 `/v1/auth/register`。
- **游客模式**：可以直接进入工作区，不要求登录 AI-Test-Studio 或 DeepSeek Harness。
- **模型 API Key**：仍由项目原有凭据机制管理。AI-Test-Studio 账号服务不接收、不存储、不代理模型 API Key。

## 桌面端会话安全

AI-Test-Studio 登录请求只由 Electron 主进程发出。Access Token 和 Refresh Token 不暴露给 renderer；令牌使用 Electron `safeStorage` 加密后保存在应用 userData 目录的 `ai-test-studio-account.bin`。如果系统没有可用的安全存储，登录会失败并提示，不会降级为明文保存。

非 localhost 的账号服务地址必须使用 HTTPS。默认服务地址为 `http://127.0.0.1:8787`，仅用于本机开发。

## 本地启动账号服务

需要 Docker 和 Docker Compose：

```sh
cd services/account-service
cat > .env <<'ENV'
POSTGRES_PASSWORD=请替换为足够长的随机密码
CORS_ORIGINS=http://localhost:5173
ENV
docker compose up -d --build
curl http://127.0.0.1:8787/health
```

健康检查返回 `{"ok":true,"service":"ai-test-studio-account"}` 后，另开终端启动桌面端：

```sh
cd 项目根目录
export DSH_ACCOUNT_SERVICE_URL=http://127.0.0.1:8787
pnpm dev:desktop
```

注册密码至少 12 位。部署到 VPS 后，应配置 HTTPS 域名，并将 `DSH_ACCOUNT_SERVICE_URL` 指向 HTTPS 地址；不要将公网服务配置为 HTTP。

## 当前阶段边界

本阶段完成双入口和独立登录请求接入，但尚未完成应用内个人中心、账号资料编辑、从主界面主动注销/切换 AI-Test-Studio 账号、邮箱验证和密码找回。`studioCurrentUser` 与 `studioSignOut` 已通过受限 IPC 暴露给桌面主进程/欢迎页 API，后续可接入个人中心。

## 验证记录

- `services/account-service/src/server.mjs`：Node 语法检查通过。
- 修改的 TypeScript / TSX 文件：TypeScript parser 语法检查通过。
- 完整 TypeScript 类型检查和 Vitest：本次工作容器没有项目 `node_modules`（源码 ZIP 不包含依赖），因此未执行；不能将其描述为已通过。


## 第三阶段补充：工作区账号管理

第三阶段已将 AI-Test-Studio 独立账号管理接入桌面工作区设置，用户无需返回欢迎页即可查看账号、登录、注册、切换账号或退出登录。新增的 `dshStudioAccount` preload API 仅返回安全用户资料，IPC 在主进程校验主应用主 frame；账号 token 仍只保存在主进程通过 `safeStorage` 加密的本地文件中。普通 Web 客户端不显示该设置入口，DeepSeek Harness 原账号页面不变。

第三阶段代码和验证限制见 [`AI_TEST_STUDIO_DUAL_AUTH_PHASE3.md`](AI_TEST_STUDIO_DUAL_AUTH_PHASE3.md)。
