---
description: "Optional AI Chromium browser control for Web and Desktop profiles."
kind: "package-bundle"
---

# @deepseek-ai/dsh-experimental-browser-use-bundle

[English](README.md) | [中文](README.zh.md)

Adds AI browser tools to Web and Desktop profiles. The model can inspect and operate Chromium pages through Playwright MCP or Chrome DevTools MCP. Select exactly one provider per profile. Browser state belongs to live Sessions and is not restored from chat history.

## Enable and configure

Enable AI browser control under Plugins → More → Experimental. Playwright MCP is the default provider and launches an isolated headless Chromium for each live Session. Configure the Host with DSH_BROWSER_USE_PROVIDER=playwright or chrome-devtools, DSH_BROWSER_USE_MODE=launch or attach, DSH_BROWSER_USE_HEADLESS=true or false, DSH_BROWSER_USE_EXECUTABLE_PATH, and DSH_BROWSER_USE_ENDPOINT. Attach mode requires a reachable HTTP(S) or WS(S) debugging endpoint.

## Security and platform limits

The user must explicitly launch the browser with remote debugging enabled. Never expose a CDP port publicly or attach to an untrusted debugging endpoint. A Web Host can only reach endpoints accessible from its server; 127.0.0.1 on a remote Web Host is not the user's computer. Connecting Web to local Chrome/Edge requires the browser-extension Bridge planned separately. Desktop runs locally and can attach to a locally configured CDP endpoint. Each live Session owns its launched browser; attached browsers remain externally owned. Chromium only. Playwright and Chrome DevTools providers must not be enabled together. The built-in Sidebar Browser remains a separate UI and is not controlled by this bundle.
