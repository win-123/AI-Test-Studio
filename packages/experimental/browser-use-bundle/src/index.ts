/** One profile-level Browser Use plugin that selects exactly one MCP provider. */

import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import * as ChromeDevTools from '@deepseek-ai/dsh-experimental-browser-use-chrome-devtools-mcp'
import * as Playwright from '@deepseek-ai/dsh-experimental-browser-use-playwright-mcp'
import {
  BrowserMcpConfig, validateBrowserMcpConfig,
} from '@deepseek-ai/dsh-experimental-browser-use-runtime/mcp'
import type { BrowserMcpConfig as BrowserMcpConfigValue } from '@deepseek-ai/dsh-experimental-browser-use-runtime/mcp'

/** Cordis identity for the profile-level Browser Use plugin. */
export const name = 'experimental-browser-use-bundle'

/** Services required by either provider for Session-scoped MCP startup. */
export const inject = ['browserUse', 'agents', 'tools', 'systemPrompt', 'workingDirectory']

/** Exactly one provider and one launch/attach configuration per profile. */
export type Config = { provider: 'playwright' | 'chrome-devtools'; confirmControlOfSignedInBrowser: boolean } & BrowserMcpConfigValue

/** Config editor schema; provider selection is persisted with the profile. */
export const Config = Schema.intersect([
  Schema.object({
    provider: Schema.union([Schema.const('playwright'), Schema.const('chrome-devtools')]).default('playwright'),
    confirmControlOfSignedInBrowser: Schema.boolean().default(false),
  }),
  BrowserMcpConfig,
])

/**
 * Validate a browser attachment before handing it to the selected provider.
 * CDP is intentionally restricted to loopback; a remote Web Host must not be
 * able to use this setting to reach arbitrary network debugging endpoints.
 * @param config - Profile configuration.
 */
export function validateBrowserUseConfig(config: Config, desktopHost = process.versions.electron !== undefined): void {
  validateBrowserMcpConfig(config)
  if (config.mode !== 'attach') return
  if (!desktopHost) throw new Error('attaching to a local Chrome or Edge browser is only available in Desktop')
  if (!config.confirmControlOfSignedInBrowser) {
    throw new Error('confirmControlOfSignedInBrowser must be enabled before the agent can control an existing browser')
  }
  const endpoint = new URL(config.endpoint)
  if (!['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname)
    || endpoint.username !== '' || endpoint.password !== '') {
    throw new Error('browser attach endpoint must use a loopback host without credentials')
  }
}

/**
 * Activate exactly one MCP browser provider for each live Session.
 * @param ctx - Profile context.
 * @param config - Validated provider selection and browser mode.
 */
export function apply(ctx: Context, config: Config): void {
  validateBrowserUseConfig(config)
  if (config.provider === 'playwright') Playwright.apply(ctx, config)
  else ChromeDevTools.apply(ctx, config)
}
