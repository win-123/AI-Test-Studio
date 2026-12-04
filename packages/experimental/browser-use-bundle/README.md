---
description: "Optional AI Chromium browser control for Web and Desktop profiles."
kind: "package-bundle"
---

# @deepseek-ai/dsh-experimental-browser-use-bundle

English | [中文](README.zh.md)

Adds AI browser tools to Web and Desktop profiles. The model can inspect and operate Chromium pages through Playwright MCP or Chrome DevTools MCP. The profile config editor chooses exactly one provider and stores its launch or attach configuration.

## Enable and configure

Enable AI browser control under Plugins → More → Experimental, then open its configuration. Choose Playwright or Chrome DevTools. Launch mode starts an isolated headless Chromium for each live Session. Attach mode connects to an existing Chromium debugging endpoint and requires a loopback URL such as http://127.0.0.1:9222 or ws://127.0.0.1:9222/devtools/browser/.... You can also set the Chromium executable path and tool-call timeout in launch mode.

## Security and platform limits

Attaching grants the agent control over the connected browser, including its open tabs and signed-in websites. Only attach to a browser you own and intend to delegate to the agent. CDP endpoints are restricted to localhost, 127.0.0.1, or ::1 and cannot include credentials. The user must explicitly launch Chrome or Edge with remote debugging enabled. Never expose a CDP port publicly.

A Web Host can only reach endpoints accessible from its server; 127.0.0.1 on a remote Web Host is the server, not the user's computer. Connecting Web to local Chrome/Edge requires the browser-extension Bridge planned separately. Desktop runs locally and can attach to a locally configured CDP endpoint. Each live Session owns its launched browser; attached browsers remain externally owned. Chromium only. The built-in Sidebar Browser remains a separate UI and is not controlled by this bundle.
