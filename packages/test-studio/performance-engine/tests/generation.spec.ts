import { describe, expect, it } from 'vitest';
import { generateJMeterPlan, generateK6Script, validatePerformanceScenario } from '../src/index.js';
import type { PerformanceScenario } from '../src/index.js';

const scenario: PerformanceScenario = {
  id: 'perf-1',
  name: 'Checkout & payment',
  baseUrl: 'https://example.test',
  requests: [{ id: 'r1', name: 'Create order', method: 'POST', url: '/api/orders', headers: { 'content-type': 'application/json', authorization: { $secret: 'secret://token' } }, body: '{"item":"A&B"}', expectedStatus: 201 }],
  load: { virtualUsers: 20, duration: '2m', rampUp: '30s' },
  thresholds: [{ metric: 'http_req_duration', expression: 'p(95)<500' }],
};

describe('performance script generation', () => {
  it('validates load profiles and request safety', () => {
    expect(validatePerformanceScenario(scenario).filter(x => x.severity === 'error')).toEqual([]);
    expect(validatePerformanceScenario({ ...scenario, load: { virtualUsers: 0, duration: 'tomorrow' } }).length).toBeGreaterThan(0);
    expect(validatePerformanceScenario({ ...scenario, requests: [{ ...scenario.requests[0]!, url: 'file:///etc/passwd' }] }).some(x => x.code === 'INVALID_URL')).toBe(true);
  });

  it('generates k6 code without embedding secret references', () => {
    const result = generateK6Script(scenario);
    expect(result.content).toContain('http.request("POST", "https://example.test/api/orders"');
    expect(result.content).toContain('"p(95)<500"');
    expect(result.content).not.toContain('secret://token');
    expect(result.warnings.length).toBeGreaterThan(0);
  });

  it('generates escaped JMeter XML and keeps secret references out', () => {
    const result = generateJMeterPlan(scenario);
    expect(result.content).toContain('Checkout &amp; payment');
    expect(result.content).toContain('A&amp;B');
    expect(result.content).toContain('Create order');
    expect(result.content).not.toContain('secret://token');
    expect(result.content).toContain('<ThreadGroup');\n    expect(result.content).toContain('<stringProp name="ThreadGroup.duration">120</stringProp>');
  });

  it('rejects duplicate request identifiers and unsafe headers', () => {
    const duplicate = { ...scenario, requests: [scenario.requests[0]!, scenario.requests[0]!] };
    expect(validatePerformanceScenario(duplicate).some(x => x.code === 'DUPLICATE_REQUEST_ID')).toBe(true);
    const unsafe = { ...scenario, requests: [{ ...scenario.requests[0]!, headers: { Host: 'attacker.test' } }] };
    expect(validatePerformanceScenario(unsafe).some(x => x.code === 'FORBIDDEN_HEADER')).toBe(true);
  });
});
