---
description: "为 Web 和 Desktop 配置档提供可选的 AI Chromium 浏览器操作。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-experimental-browser-use-bundle

[English](README.md) | 中文

为 Web 和 Desktop 配置档添加 AI 浏览器工具。模型可通过 Playwright MCP 或 Chrome DevTools MCP 检查和操作 Chromium 页面。可在配置档的插件配置界面中选择唯一的提供方，并保存启动或附加连接配置。

## 启用与配置

在“插件 → 更多 → 实验性”中启用“AI 浏览器控制”，然后打开该插件的配置。选择 Playwright 或 Chrome DevTools。启动模式会为每个活动 Session 启动独立的无头 Chromium。附加模式连接到现有 Chromium 的调试端点，必须使用本机回环地址，例如 http://127.0.0.1:9222 或 ws://127.0.0.1:9222/devtools/browser/...。启动模式还可以设置 Chromium 可执行文件路径和工具调用超时。

## 安全与平台限制

附加浏览器意味着智能体可以控制该浏览器中的标签页和已登录网站。只连接自己拥有、并明确愿意交由智能体操作的浏览器。CDP 端点限制为 localhost、127.0.0.1 或 ::1，不能包含认证信息。用户必须主动启动带远程调试功能的 Chrome 或 Edge。不要将 CDP 端口暴露到公网。

Web Host 只能访问服务器自身可达的端点；远程 Web Host 中的 127.0.0.1 指向服务器，不是用户电脑。连接 Web 用户本机 Chrome/Edge 需要后续的浏览器扩展 Bridge。Desktop 在本机运行，可连接本机配置的 CDP 端点。每个活动 Session 拥有自己启动的浏览器；附加浏览器仍由外部拥有。仅支持 Chromium。内置 Sidebar Browser 仍是独立 UI，本 Bundle 不会控制其标签页。
