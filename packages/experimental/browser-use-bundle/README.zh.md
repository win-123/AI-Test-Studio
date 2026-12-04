---
description: "为 Web 和 Desktop 配置档提供可选的 AI Chromium 浏览器操作。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-experimental-browser-use-bundle

[English](README.md) | 中文

## 概述

为 Web 和 Desktop 配置档添加 AI 浏览器工具。模型可通过 Playwright MCP 或 Chrome DevTools MCP 检查和操作 Chromium 页面。每个配置档只启用一种提供方；浏览器状态由实时 Session 管理，不会从聊天历史恢复。

## 启用与配置

在“插件 → 更多 → 实验性”中启用“AI 浏览器控制”。默认使用 Playwright MCP，以 headless 模式为每个活动 Session 启动隔离的 Chromium。

通过 Host 环境变量选择提供方和连接模式：

| 变量 | 默认值 | 说明 |
|---|---|---|
| `DSH_BROWSER_USE_PROVIDER` | `playwright` | `playwright` 或 `chrome-devtools`，每个配置档只能选一个 |
| `DSH_BROWSER_USE_MODE` | `launch` | `launch` 启动独立浏览器；`attach` 附加到已有 Chromium |
| `DSH_BROWSER_USE_HEADLESS` | `true` | 启动时是否隐藏浏览器窗口 |
| `DSH_BROWSER_USE_EXECUTABLE_PATH` | 上游自动发现 | 指定 Chromium 可执行文件 |
| `DSH_BROWSER_USE_ENDPOINT` | 无 | `attach` 模式所需的 HTTP(S) 或 WS(S) 调试端点 |

Desktop Host 可通过本机调试端点连接 Chrome DevTools：

```sh
DSH_BROWSER_USE_PROVIDER=chrome-devtools
DSH_BROWSER_USE_MODE=attach
DSH_BROWSER_USE_ENDPOINT=http://127.0.0.1:9222
```

用户必须主动启动带远程调试的浏览器。不要将 CDP 端口暴露到公网，也不要连接不可信的调试端点。

Web Host 只能访问服务器自身可达的端点。远程 Web 部署中的 `127.0.0.1` 指向服务器，不是用户电脑；连接用户本机 Chrome/Edge 需要后续的浏览器扩展 Bridge。Desktop Host 在本机运行，可连接本机配置的 CDP 端点。

每个活动 Session 拥有自己启动的浏览器；附加浏览器仍由外部拥有，清理时只断开连接。仅支持 Chromium。Playwright 和 Chrome DevTools 不能同时启用。内置 Sidebar Browser 仍是独立 UI，本 Bundle 不会控制其标签页。
