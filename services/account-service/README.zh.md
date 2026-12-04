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

### CORS 跨域配置

账号服务使用 `CORS_ORIGINS` 精确控制允许访问 API 的前端来源。该值配置在 `services/account-service/.env`，由 Docker Compose 注入账号服务容器；修改后需要重新创建账号服务容器才能生效。

`CORS_ORIGINS` 支持多个来源，使用英文逗号分隔。来源必须包含协议和端口（如有），不要添加路径或末尾斜杠。特别注意：`localhost` 与 `127.0.0.1` 是两个不同的来源，必须按实际打开前端页面的地址分别配置。

本地 Web 开发示例（Vite 默认端口 5173，以及本项目 Web 开发端口 3080）：

```dotenv
CORS_ORIGINS=http://localhost:5173,http://127.0.0.1:5173,http://localhost:3080,http://127.0.0.1:3080
```

如果只使用其中一个地址，可以只保留实际使用的来源。例如浏览器地址栏为 `http://127.0.0.1:3080`，就必须包含完整的 `http://127.0.0.1:3080`。

修改配置后，在项目根目录执行：

```sh
docker compose -f services/account-service/compose.yaml up -d --force-recreate account-service
```

可使用下面的预检请求验证 CORS。将 `Origin` 替换为浏览器地址栏中的实际前端来源：

```sh
curl -i -X OPTIONS http://127.0.0.1:8787/v1/auth/login \
  -H "Origin: http://127.0.0.1:3080" \
  -H "Access-Control-Request-Method: POST" \
  -H "Access-Control-Request-Headers: content-type,authorization"
```

配置正确时，预检请求应返回成功状态（通常为 `204`），响应头中应包含与请求来源完全一致的 `Access-Control-Allow-Origin`。如果返回 `500 Origin not allowed`，请检查容器实际加载的 `CORS_ORIGINS` 是否包含该来源，并确认已重新创建账号服务容器。

生产环境示例只应填写实际部署的 HTTPS 前端域名：

```dotenv
CORS_ORIGINS=https://你的应用域名
```

生产环境应由 Caddy/Nginx 提供 HTTPS，并将公网 443 反向代理到 `127.0.0.1:8787`。不要把 8787 端口直接暴露到公网。不要为了绕过跨域问题而关闭 CORS 来源校验。

## 身份边界

| 能力 | DeepSeek Harness 账号 | AI-Test-Studio 账号 | 模型 API Key |
|---|---|---|---|
| 登录/注销 | 保留原有流程 | 独立邮箱密码流程 | 不适用 |
| 账号资料 | DeepSeek 平台 | AI-Test-Studio 用户表 | 不适用 |
| 模型调用 | 取决于 Harness 原有授权/凭据 | 不提供模型授权 | 用户配置的 Provider Key |
| 游客使用 | 原有行为不变 | 不登录也可使用 | 仍可配置自己的 Key |

**桌面端接入状态：** 欢迎页和工作区设置均提供独立的 AI-Test-Studio 邮箱登录/注册入口；工作区设置支持查看当前账号、切换账号和退出登录。DeepSeek Harness 原登录入口与账号设置保留，游客可以直接进入。AI-Test-Studio 会话令牌只在 Electron 主进程处理，并通过 Electron `safeStorage` 加密后写入应用用户目录；Renderer 仅收到安全用户资料，不会接触令牌。模型 API Key 继续走原有凭据机制，不会发往本服务。桌面端默认连接 `http://127.0.0.1:8787`，本地开发可用；部署到 VPS 后，启动桌面应用时需将 `DSH_ACCOUNT_SERVICE_URL` 设置为 HTTPS 服务地址。邮箱验证、密码找回和管理员管理仍需后续实现。
