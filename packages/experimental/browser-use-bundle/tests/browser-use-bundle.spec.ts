import { describe, expect, it } from 'vitest'
import { Config, validateBrowserUseConfig } from '../src/index.ts'

describe('Browser Use profile configuration', () => {
  it('defaults to one Playwright provider with an isolated headless launch', () => {
    expect(Config({ mode: 'launch' })).toMatchObject({
      provider: 'playwright',
      mode: 'launch',
      headless: true,
    })
  })

  it('accepts a loopback Chrome DevTools attachment', () => {
    const config = Config({
      provider: 'chrome-devtools',
      mode: 'attach',
      endpoint: 'http://127.0.0.1:9222',
    })
    expect(config.provider).toBe('chrome-devtools')
    expect(() => validateBrowserUseConfig(config)).not.toThrow()
  })

  it('rejects remote CDP endpoints before connecting', () => {
    const config = Config({
      provider: 'chrome-devtools',
      mode: 'attach',
      endpoint: 'http://192.168.1.25:9222',
    })
    expect(() => validateBrowserUseConfig(config)).toThrow(/loopback/u)
  })
})
