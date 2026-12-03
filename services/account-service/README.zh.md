# AI-Test-Studio 自有账号服务

这是 AI-Test-Studio 独立身份系统的服务端，与 DeepSeek Harness 的账号/OAuth、模型供应商 API Key 和 Harness 凭据存储完全分离。此服务只负责应用用户身份，不代理模型请求、不保存任何模型 API Key，也不提供模型额度。

## 已实现的 API

- `POST /v1/auth/register`：邮箱和密码注册（密码至少 12 位）。
- `POST /v1/auth/login`：邮箱密码登录。
- `POST /v1/auth/refresh`：刷新会话，旧 refresh token 立即失效。
- `GET /v1/auth/me`：读取当前 AI-Test-Studio 用户。
- `POST /v1/auth/logout`：撤销当前会话。
- `GET /health`：健康检查。

Access token 默认 15 分钟，refresh token 默认 30 天。令牌为高熵随机值，数据库只保存 SHA-256 摘要；密码使用 Argon2id。注册、登录、刷新均有独立速率限制。服务启动时创建所需表。

## 本地启动

```sh
cd services/account-service
cp .env.example .env
# 修改 DATABASE_URL 指向 PostgreSQL
npm install
npm run dev
```

也可用 Docker Compose 启动 PostgreSQL 和服务：

```sh
cd services/account-service
cat > .env <<'ENV'
POSTGRES_PASSWORD=替换为足够长的随机密码
CORS_ORIGINS=https://你的应用域名
ENV
docker compose up -d --build
```

生产环境应由 Caddy/Nginx 提供 HTTPS，并将公网 443 反向代理到 `127.0.0.1:8787`。不要把 8787 端口直接暴露到公网。生产环境必须设置精确的 `CORS_ORIGINS`。

## 身份边界

| 能力 | DeepSeek Harness 账号 | AI-Test-Studio 账号 | 模型 API Key |
|---|---|---|---|
| 登录/注销 | 保留原有流程 | 独立邮箱密码流程 | 不适用 |
| 账号资料 | DeepSeek 平台 | AI-Test-Studio 用户表 | 不适用 |
| 模型调用 | 取决于 Harness 原有授权/凭据 | 不提供模型授权 | 用户配置的 Provider Key |
| 游客使用 | 原有行为不变 | 不登录也可使用 | 仍可配置自己的 Key |

**桌面端接入状态：** 欢迎页和工作区设置均提供独立的 AI-Test-Studio 邮箱登录/注册入口；工作区设置支持查看当前账号、切换账号和退出登录。DeepSeek Harness 原登录入口与账号设置保留，游客可以直接进入。AI-Test-Studio 会话令牌只在 Electron 主进程处理，并通过 Electron `safeStorage` 加密后写入应用用户目录；Renderer 仅收到安全用户资料，不会接触令牌。模型 API Key 继续走原有凭据机制，不会发往本服务。桌面端默认连接 `http://127.0.0.1:8787`，本地开发可用；部署到 VPS 后，启动桌面应用时需将 `DSH_ACCOUNT_SERVICE_URL` 设置为 HTTPS 服务地址。邮箱验证、密码找回和管理员管理仍需后续实现。
