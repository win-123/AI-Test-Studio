---
description: "Optional AI Chromium browser control for Web and Desktop profiles."
kind: "package-bundle"
---

# @deepseek-ai/dsh-experimental-browser-use-bundle

[English](README.md) | [中文](README.zh.md)

Adds AI browser tools to Web and Desktop profiles. The model can inspect and operate Chromium pages through Playwright MCP or Chrome DevTools MCP. Select exactly one provider per profile. Browser state belongs to live Sessions and is not restored from chat history.

Enable **AI browser control** under **Plugins → More → Experimental**. Playwright MCP is the default provider and launches an isolated headless Chromium for each live Session.

Configure the Host with these environment variables:

| Variable | Default | Description |
|---|---|---|
| `DSH_BROWSER_USE_PROVIDER` | `playwright` | `playwright` or `chrome-devtools`; choose one per profile |
| `DSH_BROWSER_USE_MODE` | `launch` | `launch` a new browser or `attach` to an existing Chromium |
| `DSH_BROWSER_USE_HEADLESS` | `true` | Hide the browser window when launching |
| `DSH_BROWSER_USE_EXECUTABLE_PATH` | upstream discovery | Chromium executable path |
| `DSH_BROWSER_USE_ENDPOINT` | unset | HTTP(S) or WS(S) debugging endpoint required by `attach` |

For a Desktop Host, Chrome DevTools can attach to a locally launched debugging endpoint:

```sh
DSH_BROWSER_USE_PROVIDER=chrome-devtools
DSH_BROWSER_USE_MODE=attach
DSH_BROWSER_USE_ENDPOINT=http://127.0.0.1:9222
```

The user must explicitly launch the browser with remote debugging enabled. Never expose a CDP port publicly or attach to an untrusted debugging endpoint.

A Web Host can only reach endpoints accessible from its server. When Web runs remotely, `127.0.0.1` means the server, not the user's computer. Connecting Web to local Chrome/Edge requires the browser-extension Bridge planned separately. Desktop runs locally and can attach to a locally configured CDP endpoint.

Each live Session owns its launched browser; attached browsers remain externally owned. Cleanup disconnects without closing an attached browser. Chromium only. Playwright and Chrome DevTools providers must not be enabled together. The built-in Sidebar Browser remains a separate UI and is not controlled by this bundle.
