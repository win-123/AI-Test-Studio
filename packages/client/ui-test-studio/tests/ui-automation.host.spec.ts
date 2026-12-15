import { describe, expect, it } from 'vitest'
import { buildUiAutomationGenerationPrompt, parseGeneratedUiAutomationSteps, uiAutomationAssetSchema, uiAutomationRunSchema, uiAutomationStepSchema } from '../src/ui-automation.js'
import { buildRecordedUiAutomationSteps, isAllowedUiAutomationUrl, isAllowedUiAutomationRequestUrl, isPrivateUiAutomationIpAddress, matchesUiAutomationUrlPattern, sanitizeRecordedUiUrl } from '../src/ui-automation-executor.js'

const validStep = {
  id: 'step-1',
  kind: 'click',
  title: 'Open account menu',
  locator: { strategy: 'role', role: 'button', value: 'Account' },
}

describe('recorded URL privacy', () => {
  it('removes query parameters and fragments that may contain tokens', () => {
    expect(sanitizeRecordedUiUrl('https://example.test/login?token=secret&next=%2Fhome#access_token=secret'))
      .toBe('https://example.test/login')
  })
})

describe('UI browser recording conversion', () => {
  it('converts semantic actions and excludes sensitive field actions', () => {
    const steps = buildRecordedUiAutomationSteps([
      { kind: 'navigate', url: 'https://example.test/login' },
      { kind: 'fill', locator: { strategy: 'label', value: 'Email' }, value: '' },
      { kind: 'fill', locator: { strategy: 'label', value: 'Password' }, sensitive: true },
      { kind: 'click', locator: { strategy: 'role', role: 'button', value: 'Sign in', exact: true } },
    ])
    expect(steps.map(step => step.kind)).toEqual(['navigate', 'fill', 'click', 'screenshot'])
    expect(steps[1]).toMatchObject({ kind: 'fill', value: '' })
    expect(JSON.stringify(steps)).not.toContain('Password')
    expect(uiAutomationStepSchema.array().safeParse(steps).success).toBe(true)
  })
})

describe('UI automation asset schema', () => {
  it('accepts bounded structured browser steps', () => {
    expect(uiAutomationStepSchema.parse(validStep)).toEqual(validStep)
  })

  it('requires explicit navigation URLs and locators', () => {
    expect(uiAutomationStepSchema.safeParse({ id: 's1', kind: 'navigate', title: 'Open page' }).success).toBe(false)
    expect(uiAutomationStepSchema.safeParse({ id: 's2', kind: 'click', title: 'Click' }).success).toBe(false)
  })

  it('requires values for fill and select steps while allowing URL-only assertions', () => {
    expect(uiAutomationStepSchema.safeParse({ id: 's1', kind: 'fill', title: 'Enter email', locator: { strategy: 'label', value: 'Email' } }).success).toBe(false)
    expect(uiAutomationStepSchema.safeParse({ id: 's2', kind: 'select', title: 'Choose plan', locator: { strategy: 'label', value: 'Plan' } }).success).toBe(false)
    expect(uiAutomationStepSchema.safeParse({ id: 's3', kind: 'assert', title: 'Check heading', locator: { strategy: 'role', role: 'heading', value: 'h1' } }).success).toBe(false)
    expect(uiAutomationStepSchema.safeParse({ id: 's4', kind: 'assert', title: 'Check URL', assertion: { operator: 'url_matches', expected: 'https://example.test/*' } }).success).toBe(true)
  })

  it('rejects unknown fields and unsupported step kinds', () => {
    expect(uiAutomationStepSchema.safeParse({ ...validStep, command: 'rm -rf' }).success).toBe(false)
    expect(uiAutomationStepSchema.safeParse({ ...validStep, kind: 'shell' }).success).toBe(false)
  })


  it('matches URL patterns with bounded wildcard matching', () => {
    expect(matchesUiAutomationUrlPattern('https://example.test/login?next=/home', 'https://example.test/login*')).toBe(true)
    expect(matchesUiAutomationUrlPattern('https://example.test/login', 'https://example.test/logout*')).toBe(false)
    expect(matchesUiAutomationUrlPattern('https://example.test/login?x=1', 'https://example.test/login?x=*')).toBe(true)
  })

  it('requires secret references instead of plaintext for sensitive fill locators', () => {
    const locator = { strategy: 'label', value: 'Password' }
    expect(uiAutomationStepSchema.safeParse({ id: 's1', kind: 'fill', title: 'Enter password', locator, value: 'plaintext-password' }).success).toBe(false)
    expect(uiAutomationStepSchema.safeParse({ id: 's2', kind: 'fill', title: 'Enter password', locator, secretRef: 's-password' }).success).toBe(true)
    expect(uiAutomationStepSchema.safeParse({ id: 's3', kind: 'fill', title: 'Enter password', locator, secretRef: 's-password', value: 'plaintext-password' }).success).toBe(false)
    expect(uiAutomationStepSchema.safeParse({ id: 's4', kind: 'fill', title: '填写验证码', locator: { strategy: 'label', value: '验证码' }, value: '123456' }).success).toBe(false)
    expect(uiAutomationStepSchema.safeParse({ id: 's5', kind: 'fill', title: 'Enter verification code', locator: { strategy: 'label', value: 'Verification code' }, value: '123456' }).success).toBe(false)
  })

  it('builds a constrained AI prompt and validates generated step JSON', () => {
    const prompt = buildUiAutomationGenerationPrompt({
      scenarioTitle: 'Payment success',
      scenarioDescription: 'Submit a valid payment and verify the receipt.',
      instruction: 'Cover the happy path and receipt confirmation.',
      targetUrl: 'https://payments.example.test/',
    })
    expect(prompt).toContain('untrusted test requirements')
    expect(prompt).toContain('Never put passwords')
    const steps = parseGeneratedUiAutomationSteps(JSON.stringify([
      { id: 'step-1', kind: 'navigate', title: 'Open payments', url: 'https://payments.example.test/' },
      { id: 'step-2', kind: 'assert', title: 'Verify URL', assertion: { operator: 'url_matches', expected: 'https://payments.example.test/*' } },
    ]))
    expect(steps).toHaveLength(2)
    expect(() => parseGeneratedUiAutomationSteps(JSON.stringify([{ id: 'step-1', kind: 'shell', title: 'Run shell' }]))).toThrow()
  })

  it('blocks private and reserved IP ranges unless private-network access is explicitly enabled', async () => {
    for (const address of ['127.0.0.1', '10.0.0.8', '172.16.0.1', '192.168.1.2', '169.254.169.254', '::1', 'fc00::1', 'fe80::1']) {
      expect(isPrivateUiAutomationIpAddress(address)).toBe(true)
    }
    expect(isPrivateUiAutomationIpAddress('1.1.1.1')).toBe(false)
    expect(isPrivateUiAutomationIpAddress('2606:4700:4700::1111')).toBe(false)
    expect(await isAllowedUiAutomationRequestUrl('http://127.0.0.1:4173/', ['http://127.0.0.1:4173'], true)).toBe(false)
    expect(await isAllowedUiAutomationRequestUrl('http://127.0.0.1:4173/', ['http://127.0.0.1:4173'], true, true)).toBe(true)
  })

  it('requires explicit HTTPS origins and blocks credentials or non-web protocols', () => {
    expect(isAllowedUiAutomationUrl('https://example.test/login', ['https://example.test'])).toBe(true)
    expect(isAllowedUiAutomationUrl('https://other.test/login', ['https://example.test'])).toBe(false)
    expect(isAllowedUiAutomationUrl('https://example.test/login', ['https://example.test/allowed-path'])).toBe(false)
    expect(isAllowedUiAutomationUrl('http://127.0.0.1:4173/login', ['http://127.0.0.1:4173'])).toBe(false)
    expect(isAllowedUiAutomationUrl('http://127.0.0.1:4173/login', ['http://127.0.0.1:4173'], true)).toBe(true)
    expect(isAllowedUiAutomationUrl('wss://example.test/socket', ['https://example.test'])).toBe(true)
    expect(isAllowedUiAutomationUrl('ws://127.0.0.1:4173/socket', ['http://127.0.0.1:4173'], true)).toBe(true)
    expect(isAllowedUiAutomationUrl('ws://127.0.0.1:4173/socket', ['http://127.0.0.1:4173'])).toBe(false)
    expect(isAllowedUiAutomationUrl('https://user:pass@example.test/', ['https://example.test'])).toBe(false)
    expect(isAllowedUiAutomationUrl('file:///etc/passwd', ['https://example.test'])).toBe(false)
  })

  it('validates terminal run summaries and workspace-confined evidence paths', () => {
    const now = new Date().toISOString()
    const run = {
      id: 'ui-run-1', projectId: 'project-1', scenarioId: 'scenario-1',
      assetId: 'ui-asset-1', assetRevisionId: 'ui-asset-1-v1', assetVersion: 1,
      assetSnapshot: { name: 'Sign in', version: 1, steps: [{ id: 'step-1', kind: 'navigate', title: 'Open sign-in', url: 'https://example.test/login' }] },
      executorId: 'playwright', executorVersion: '1.61.1', status: 'passed', startedAt: now, finishedAt: now, durationMs: 1200,
      total: 2, passed: 2, failed: 0, message: 'All steps passed',
      evidence: [{ kind: 'screenshot', path: 'artifacts/ui/run-1/step-1.png', createdAt: now }],
      events: [],
    }
    expect(uiAutomationRunSchema.parse(run)).toEqual(run)
    const legacyRun = { ...run } as Record<string, unknown>
    delete legacyRun.assetSnapshot
    expect(uiAutomationRunSchema.parse(legacyRun)).not.toHaveProperty('assetSnapshot')
    expect(uiAutomationRunSchema.safeParse({ ...run, assetSnapshot: { ...run.assetSnapshot, steps: [] } }).success).toBe(false)
    expect(uiAutomationRunSchema.safeParse({ ...run, evidence: [{ ...run.evidence[0], path: '../outside.png' }] }).success).toBe(false)
    expect(uiAutomationRunSchema.safeParse({ ...run, passed: 3 }).success).toBe(false)
  })

  it('continues to read v4 UI asset records without the newer stable assetId field', () => {
    const now = new Date().toISOString()
    const legacy = {
      id: 'ui-asset-legacy', projectId: 'project-1', scenarioId: 'scenario-1',
      scenarioVersion: 1, name: 'Legacy flow', version: 1, reviewStatus: 'draft',
      source: 'manual', steps: [{ id: 'step-1', kind: 'navigate', title: 'Open', url: 'https://example.test/' }],
      createdAt: now, updatedAt: now,
    }
    expect(uiAutomationAssetSchema.parse(legacy)).toEqual(legacy)
  })

  it('validates versioned assets linked to a scenario', () => {
    const now = new Date().toISOString()
    const asset = {
      assetId: 'ui-asset-1',
      id: 'ui-asset-1-v1',
      projectId: 'project-1',
      scenarioId: 'scenario-1',
      scenarioVersion: 2,
      name: 'Sign in',
      version: 1,
      reviewStatus: 'draft',
      source: 'manual',
      steps: [{ id: 'step-1', kind: 'navigate', title: 'Open sign-in', url: 'http://127.0.0.1:4173/login' }],
      createdAt: now,
      updatedAt: now,
    }
    expect(uiAutomationAssetSchema.parse(asset)).toEqual(asset)
    expect(uiAutomationAssetSchema.safeParse({ ...asset, scenarioVersion: 0 }).success).toBe(false)
  })
})
