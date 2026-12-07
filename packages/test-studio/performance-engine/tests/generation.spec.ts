import { describe, expect, it } from 'vitest';
import { generateJMeterPlan, generateK6Script, validatePerformanceScenario } from '../src/index.js';
import type { PerformanceScenario } from '../src/types.js';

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
    expect(result.content).toContain('<ThreadGroup');
    expect(result.content).toContain('<stringProp name="ThreadGroup.duration">120</stringProp>');
  });

  it('rejects duplicate request identifiers and unsafe headers', () => {
    const duplicate = { ...scenario, requests: [scenario.requests[0]!, scenario.requests[0]!] };
    expect(validatePerformanceScenario(duplicate).some(x => x.code === 'DUPLICATE_REQUEST_ID')).toBe(true);
    const unsafe = { ...scenario, requests: [{ ...scenario.requests[0]!, headers: { Host: 'attacker.test' } }] };
    expect(validatePerformanceScenario(unsafe).some(x => x.code === 'FORBIDDEN_HEADER')).toBe(true);
  });
});


describe('performance report analysis', () => {
  it('normalizes k6 summary metrics', async () => {
    const { parseK6Summary } = await import('../src/report.js');
    const metrics = parseK6Summary({ metrics: {
      http_req_duration: { values: { avg: 120, min: 10, max: 500, med: 90, 'p(90)': 220, 'p(95)': 300, 'p(99)': 450 } },
      http_reqs: { values: { count: 100, rate: 5 } },
      http_req_failed: { values: { rate: 0.02 } },
      data_received: { values: { count: 4096 } },
      data_sent: { values: { count: 2048 } },
    } });
    expect(metrics).toMatchObject({ sampleCount: 100, successfulRequests: 98, failedRequests: 2, errorRate: 0.02, avgResponseTimeMs: 120, p95ResponseTimeMs: 300, throughputPerSecond: 5, receivedBytes: 4096 });
  });

  it('parses JMeter CSV including quoted commas and computes percentiles', async () => {
    const { parseJMeterJtl } = await import('../src/report.js');
    const metrics = parseJMeterJtl('timeStamp,elapsed,label,responseCode,responseMessage,threadName,dataType,success,failureMessage,bytes,sentBytes\n1000,100,"GET /, home",200,OK,t1,text,true,,1000,100\n1100,300,POST /order,500,Error,t1,text,false,failed,2000,200\n');
    expect(metrics).toMatchObject({ sampleCount: 2, successfulRequests: 1, failedRequests: 1, errorRate: 0.5, minResponseTimeMs: 100, maxResponseTimeMs: 300, receivedBytes: 3000, sentBytes: 300 });
    expect(metrics.p95ResponseTimeMs).toBeGreaterThan(100);
    expect(() => parseJMeterJtl('<testResults/>')).toThrow(/XML JTL is not supported/);
  });

  it('compares latency and throughput with direction-aware regression labels', async () => {
    const { comparePerformanceMetrics } = await import('../src/report.js');
    const before = { sampleCount: 10, successfulRequests: 9, failedRequests: 1, errorRate: .1, avgResponseTimeMs: 200, minResponseTimeMs: 10, maxResponseTimeMs: 400, p50ResponseTimeMs: 150, p90ResponseTimeMs: 300, p95ResponseTimeMs: 350, p99ResponseTimeMs: 390, throughputPerSecond: 5, receivedBytes: 100, sentBytes: 20 };
    const after = { ...before, avgResponseTimeMs: 250, p95ResponseTimeMs: 420, throughputPerSecond: 7 };
    const delta = comparePerformanceMetrics(before, after);
    expect(delta.find(item => item.metric === 'avgResponseTimeMs')?.direction).toBe('regressed');
    expect(delta.find(item => item.metric === 'throughputPerSecond')?.direction).toBe('improved');
  });
});


describe('performance quality gates', () => {
  it('passes when all configured quality limits are satisfied', async () => {
    const { evaluatePerformanceQualityGate } = await import('../src/report.js');
    const metrics = { sampleCount: 100, successfulRequests: 99, failedRequests: 1, errorRate: .01, avgResponseTimeMs: 100, minResponseTimeMs: 10, maxResponseTimeMs: 300, p50ResponseTimeMs: 80, p90ResponseTimeMs: 150, p95ResponseTimeMs: 200, p99ResponseTimeMs: 280, throughputPerSecond: 12, receivedBytes: 1000, sentBytes: 500 };
    const result = evaluatePerformanceQualityGate({ maxP95ResponseTimeMs: 250, maxErrorRate: .02, minThroughputPerSecond: 10, minSuccessfulRequests: 90 }, metrics);
    expect(result.status).toBe('passed');
    expect(result.checks).toHaveLength(4);
  });

  it('fails the gate when latency, error rate or throughput violates limits', async () => {
    const { evaluatePerformanceQualityGate } = await import('../src/report.js');
    const metrics = { sampleCount: 100, successfulRequests: 90, failedRequests: 10, errorRate: .1, avgResponseTimeMs: 300, minResponseTimeMs: 10, maxResponseTimeMs: 600, p50ResponseTimeMs: 250, p90ResponseTimeMs: 400, p95ResponseTimeMs: 550, p99ResponseTimeMs: 590, throughputPerSecond: 4, receivedBytes: 1000, sentBytes: 500 };
    const result = evaluatePerformanceQualityGate({ maxP95ResponseTimeMs: 500, maxErrorRate: .01, minThroughputPerSecond: 5 }, metrics);
    expect(result.status).toBe('failed');
    expect(result.failures).toHaveLength(3);
  });

  it('does not pass a configured gate when metrics are unavailable and validates limits', async () => {
    const { evaluatePerformanceQualityGate } = await import('../src/report.js');
    expect(evaluatePerformanceQualityGate({ maxP95ResponseTimeMs: 100 }, null).status).toBe('not_evaluated');
    expect(() => evaluatePerformanceQualityGate({ maxErrorRate: 1.1 }, null)).toThrow(/Invalid performance quality gate/);
    expect(evaluatePerformanceQualityGate(undefined, null).status).toBe('not_evaluated');
  });
});
