import type { PerformanceEngine } from './types.js';

export interface PerformanceMetrics {
  sampleCount: number;
  successfulRequests: number;
  failedRequests: number;
  errorRate: number;
  avgResponseTimeMs: number;
  minResponseTimeMs: number;
  maxResponseTimeMs: number;
  p50ResponseTimeMs: number;
  p90ResponseTimeMs: number;
  p95ResponseTimeMs: number;
  p99ResponseTimeMs: number;
  throughputPerSecond: number;
  receivedBytes: number;
  sentBytes: number;
}

export interface PerformanceMetricDelta {
  metric: keyof PerformanceMetrics;
  baseline: number;
  current: number;
  absoluteChange: number;
  percentChange: number | null;
  direction: 'improved' | 'regressed' | 'unchanged';
}

export interface PerformanceAnalysis {
  engine: PerformanceEngine;
  metrics: PerformanceMetrics;
  warnings: string[];
}

function finite(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function percentile(values: number[], fraction: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const position = (sorted.length - 1) * fraction;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  return sorted[lower]! + (sorted[upper]! - sorted[lower]!) * (position - lower);
}

function emptyMetrics(): PerformanceMetrics {
  return {
    sampleCount: 0, successfulRequests: 0, failedRequests: 0, errorRate: 0,
    avgResponseTimeMs: 0, minResponseTimeMs: 0, maxResponseTimeMs: 0,
    p50ResponseTimeMs: 0, p90ResponseTimeMs: 0, p95ResponseTimeMs: 0, p99ResponseTimeMs: 0,
    throughputPerSecond: 0, receivedBytes: 0, sentBytes: 0,
  };
}

function parseCsv(source: string): string[][] {
  source = source.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]!;
    if (quoted) {
      if (char === '"' && source[index + 1] === '"') { cell += '"'; index += 1; }
      else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"' && cell.length === 0) quoted = true;
    else if (char === ',') { row.push(cell); cell = ''; }
    else if (char === '\n') {
      row.push(cell.replace(/\r$/, '')); cell = '';
      if (row.some(value => value.length > 0)) rows.push(row);
      row = [];
    } else cell += char;
  }
  row.push(cell.replace(/\r$/, ''));
  if (row.some(value => value.length > 0)) rows.push(row);
  if (quoted) throw new Error('JMeter JTL contains an unterminated quoted CSV field.');
  return rows;
}

/** Parse the JSON object written by k6 --summary-export. */
export function parseK6Summary(input: unknown): PerformanceMetrics {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('k6 summary must be a JSON object.');
  const root = input as { metrics?: Record<string, { values?: Record<string, unknown> }> };
  const metrics = root.metrics;
  if (!metrics || typeof metrics !== 'object') throw new Error('k6 summary does not contain a metrics object.');
  const duration = metrics.http_req_duration?.values ?? {};
  const requests = metrics.http_reqs?.values ?? {};
  const failures = metrics.http_req_failed?.values ?? {};
  const received = metrics.data_received?.values ?? {};
  const sent = metrics.data_sent?.values ?? {};
  const sampleCount = Math.max(0, Math.round(finite(requests.count) ?? 0));
  const errorRate = Math.min(1, Math.max(0, finite(failures.rate) ?? 0));
  return {
    sampleCount,
    successfulRequests: Math.max(0, sampleCount - Math.round(sampleCount * errorRate)),
    failedRequests: Math.round(sampleCount * errorRate),
    errorRate,
    avgResponseTimeMs: finite(duration.avg) ?? 0,
    minResponseTimeMs: finite(duration.min) ?? 0,
    maxResponseTimeMs: finite(duration.max) ?? 0,
    p50ResponseTimeMs: finite(duration.med) ?? 0,
    p90ResponseTimeMs: finite(duration['p(90)']) ?? 0,
    p95ResponseTimeMs: finite(duration['p(95)']) ?? 0,
    p99ResponseTimeMs: finite(duration['p(99)']) ?? 0,
    throughputPerSecond: finite(requests.rate) ?? 0,
    receivedBytes: finite(received.count) ?? 0,
    sentBytes: finite(sent.count) ?? 0,
  };
}

/** Parse the default CSV JTL output produced by JMeter (-l results.jtl). */
export function parseJMeterJtl(source: string): PerformanceMetrics {
  if (source.trimStart().startsWith('<')) throw new Error('XML JTL is not supported yet; configure JMeter to write CSV results.');
  const rows = parseCsv(source.trim());
  if (rows.length < 2) throw new Error('JMeter JTL has no sample rows.');
  const header = rows[0]!.map(value => value.trim());
  const column = (name: string): number => header.indexOf(name);
  const required = ['elapsed', 'success', 'timeStamp'];
  for (const name of required) if (column(name) < 0) throw new Error(`JMeter JTL is missing required column: ${name}`);
  const samples = rows.slice(1).map(row => ({
    elapsed: Number(row[column('elapsed')]),
    success: row[column('success')]?.toLowerCase() === 'true',
    timestamp: Number(row[column('timeStamp')]),
    received: column('bytes') < 0 ? 0 : Number(row[column('bytes')]),
    sent: column('sentBytes') < 0 ? 0 : Number(row[column('sentBytes')]),
  })).filter(row => Number.isFinite(row.elapsed) && row.elapsed >= 0 && Number.isFinite(row.timestamp));
  if (!samples.length) throw new Error('JMeter JTL contains no valid sample rows.');
  const durations = samples.map(row => row.elapsed);
  const sampleCount = samples.length;
  const failedRequests = samples.filter(row => !row.success).length;
  const bounds = samples.reduce((value, row) => ({ start: Math.min(value.start, row.timestamp), end: Math.max(value.end, row.timestamp + row.elapsed) }), { start: Number.POSITIVE_INFINITY, end: Number.NEGATIVE_INFINITY });
  const start = bounds.start;
  const end = bounds.end;
  const durationSeconds = Math.max((end - start) / 1000, 0.001);
  return {
    sampleCount,
    successfulRequests: sampleCount - failedRequests,
    failedRequests,
    errorRate: failedRequests / sampleCount,
    avgResponseTimeMs: durations.reduce((sum, value) => sum + value, 0) / sampleCount,
    minResponseTimeMs: Math.min(...durations),
    maxResponseTimeMs: Math.max(...durations),
    p50ResponseTimeMs: percentile(durations, 0.5),
    p90ResponseTimeMs: percentile(durations, 0.9),
    p95ResponseTimeMs: percentile(durations, 0.95),
    p99ResponseTimeMs: percentile(durations, 0.99),
    throughputPerSecond: sampleCount / durationSeconds,
    receivedBytes: samples.reduce((sum, row) => sum + (Number.isFinite(row.received) ? row.received : 0), 0),
    sentBytes: samples.reduce((sum, row) => sum + (Number.isFinite(row.sent) ? row.sent : 0), 0),
  };
}

export function analyzePerformanceOutput(engine: PerformanceEngine, output: string): PerformanceAnalysis {
  if (engine === 'k6') {
    let summary: unknown;
    try { summary = JSON.parse(output); } catch { throw new Error('k6 summary artifact is not valid JSON.'); }
    return { engine, metrics: parseK6Summary(summary), warnings: [] };
  }
  return { engine, metrics: parseJMeterJtl(output), warnings: [] };
}

/** Positive percent change means the current value is higher than the baseline. */
export function comparePerformanceMetrics(
  baseline: PerformanceMetrics,
  current: PerformanceMetrics,
): PerformanceMetricDelta[] {
  const lowerIsBetter: Array<keyof PerformanceMetrics> = [
    'errorRate', 'failedRequests', 'avgResponseTimeMs', 'minResponseTimeMs', 'maxResponseTimeMs',
    'p50ResponseTimeMs', 'p90ResponseTimeMs', 'p95ResponseTimeMs', 'p99ResponseTimeMs',
  ];
  const higherIsBetter: Array<keyof PerformanceMetrics> = ['throughputPerSecond', 'successfulRequests'];
  const keys: Array<keyof PerformanceMetrics> = [
    'sampleCount', 'successfulRequests', 'failedRequests', 'errorRate',
    'avgResponseTimeMs', 'minResponseTimeMs', 'maxResponseTimeMs',
    'p50ResponseTimeMs', 'p90ResponseTimeMs', 'p95ResponseTimeMs', 'p99ResponseTimeMs',
    'throughputPerSecond', 'receivedBytes', 'sentBytes',
  ];
  return keys.map(metric => {
    const before = baseline[metric];
    const after = current[metric];
    const absoluteChange = after - before;
    const percentChange = before === 0 ? null : absoluteChange / Math.abs(before) * 100;
    const direction = absoluteChange === 0 ? 'unchanged'
      : lowerIsBetter.includes(metric) ? (absoluteChange < 0 ? 'improved' : 'regressed')
      : higherIsBetter.includes(metric) ? (absoluteChange > 0 ? 'improved' : 'regressed')
      : 'unchanged';
    return { metric, baseline: before, current: after, absoluteChange, percentChange, direction };
  });
}


export interface PerformanceQualityGateResult {
  status: 'passed' | 'failed' | 'not_evaluated';
  evaluatedAt: string;
  checks: Array<{
    metric: keyof PerformanceMetrics;
    operator: 'less_than_or_equal' | 'greater_than_or_equal';
    expected: number;
    actual: number;
    passed: boolean;
  }>;
  failures: string[];
}

/** Evaluate user-defined quality limits against normalized engine metrics. */
export function evaluatePerformanceQualityGate(
  gate: import('./types.js').PerformanceQualityGate | undefined,
  metrics: PerformanceMetrics | null | undefined,
): PerformanceQualityGateResult {
  const evaluatedAt = new Date().toISOString();
  if (!gate || Object.keys(gate).length === 0) {
    return { status: 'not_evaluated', evaluatedAt, checks: [], failures: [] };
  }
  const definitions: Array<{
    key: keyof import('./types.js').PerformanceQualityGate;
    metric: keyof PerformanceMetrics;
    operator: 'less_than_or_equal' | 'greater_than_or_equal';
    label: string;
  }> = [
    { key: 'maxP95ResponseTimeMs', metric: 'p95ResponseTimeMs', operator: 'less_than_or_equal', label: 'P95 response time' },
    { key: 'maxErrorRate', metric: 'errorRate', operator: 'less_than_or_equal', label: 'Error rate' },
    { key: 'minThroughputPerSecond', metric: 'throughputPerSecond', operator: 'greater_than_or_equal', label: 'Throughput' },
    { key: 'minSuccessfulRequests', metric: 'successfulRequests', operator: 'greater_than_or_equal', label: 'Successful requests' },
  ];
  const configured = definitions.filter(item => gate[item.key] !== undefined);
  for (const item of configured) {
    const expected = gate[item.key] as number;
    if (typeof expected !== 'number' || !Number.isFinite(expected) || expected < 0
      || item.key === 'maxErrorRate' && expected > 1) {
      throw new Error(`Invalid performance quality gate value: ${item.key}`);
    }
  }
  if (!configured.length || !metrics) {
    return { status: 'not_evaluated', evaluatedAt, checks: [], failures: [] };
  }
  const checks = configured.map(item => {
    const expected = gate[item.key] as number;
    const actual = metrics[item.metric];
    const passed = item.operator === 'less_than_or_equal' ? actual <= expected : actual >= expected;
    return { metric: item.metric, operator: item.operator, expected, actual, passed };
  });
  const failures = checks.filter(item => !item.passed).map(item => {
    const definition = definitions.find(value => value.metric === item.metric)!;
    return `${definition.label}: expected ${item.operator === 'less_than_or_equal' ? '≤' : '≥'} ${item.expected}, got ${item.actual}`;
  });
  return { status: failures.length ? 'failed' : 'passed', evaluatedAt, checks, failures };
}
