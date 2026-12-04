import { describe, expect, it } from 'vitest'
import { Config, validateBrowserUseConfig } from '../src/index.ts'

describe('Browser Use profile configuration', () => {
  it('defaults to one Playwright provider with an isolated headless launch', () => {
    expect(Config({ mode: 'launch' })).toMatchObject({
      provider: 'playwright',
      mode: 'launch',
      headless: true,
      confirmControlOfSignedInBrowser: false,
    })
  })

  it('accepts a loopback Chrome DevTools attachment', () => {
    const config = Config({
      provider: 'chrome-devtools',
      mode: 'attach',
      endpoint: 'http://127.0.0.1:9222',
      confirmControlOfSignedInBrowser: true,
    })
    expect(config.provider).toBe('chrome-devtools')
    expect(() => validateBrowserUseConfig(config, true)).not.toThrow()
  })

  it('requires explicit consent before controlling an existing signed-in browser', () => {
    const config = Config({ provider: 'chrome-devtools', mode: 'attach', endpoint: 'http://127.0.0.1:9222' })
    expect(() => validateBrowserUseConfig(config, true)).toThrow(/confirmControlOfSignedInBrowser/u)
  })

  it('does not let a Web Host attach to its own loopback browser endpoint', () => {
    const config = Config({
      provider: 'chrome-devtools', mode: 'attach', endpoint: 'http://127.0.0.1:9222',
      confirmControlOfSignedInBrowser: true,
    })
    expect(() => validateBrowserUseConfig(config, false)).toThrow(/only available in Desktop/u)
  })

  it('rejects remote CDP endpoints before connecting', () => {
    const config = Config({
      provider: 'chrome-devtools',
      mode: 'attach',
      endpoint: 'http://192.168.1.25:9222',
      confirmControlOfSignedInBrowser: true,
    })
    expect(() => validateBrowserUseConfig(config)).toThrow(/loopback/u)
  })
})
