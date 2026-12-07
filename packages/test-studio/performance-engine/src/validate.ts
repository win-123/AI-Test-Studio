import type { PerformanceScenario, PerformanceValidationIssue } from './types.js';

const DURATION = /^\\d+(?:\\.\\d+)?(?:ms|s|m|h)$/;
const METRICS = new Set(['http_req_duration', 'http_req_failed', 'http_reqs']);

export function validatePerformanceScenario(input: PerformanceScenario): PerformanceValidationIssue[] {
  const issues: PerformanceValidationIssue[] = [];
  if (!input.id.trim()) issues.push({ code: 'SCENARIO_ID_REQUIRED', message: 'Scenario id is required', path: 'id', severity: 'error' });
  if (!input.name.trim()) issues.push({ code: 'SCENARIO_NAME_REQUIRED', message: 'Scenario name is required', path: 'name', severity: 'error' });
  if (!Number.isInteger(input.load.virtualUsers) || input.load.virtualUsers < 1 || input.load.virtualUsers > 10000) {
    issues.push({ code: 'INVALID_VUS', message: 'Virtual users must be an integer between 1 and 10000', path: 'load.virtualUsers', severity: 'error' });
  }
  if (!DURATION.test(input.load.duration)) issues.push({ code: 'INVALID_DURATION', message: 'Duration must use ms, s, m or h units', path: 'load.duration', severity: 'error' });
  if (input.load.rampUp !== undefined && !DURATION.test(input.load.rampUp)) issues.push({ code: 'INVALID_RAMP_UP', message: 'Ramp-up must use ms, s, m or h units', path: 'load.rampUp', severity: 'error' });
  if (!Array.isArray(input.requests) || input.requests.length === 0) issues.push({ code: 'REQUESTS_REQUIRED', message: 'At least one HTTP request is required', path: 'requests', severity: 'error' });
  const ids = new Set<string>();
  for (const [index, request] of (input.requests ?? []).entries()) {
    if (!request || !request.id || !request.name) issues.push({ code: 'INVALID_REQUEST', message: 'Request id and name are required', path: `requests[${index}]`, severity: 'error' });
    if (request && ids.has(request.id)) issues.push({ code: 'DUPLICATE_REQUEST_ID', message: 'Request ids must be unique', path: `requests[${index}].id`, severity: 'error' });
    if (request) ids.add(request.id);
    if (request && !/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/i.test(request.method)) issues.push({ code: 'INVALID_METHOD', message: 'Unsupported HTTP method', path: `requests[${index}].method`, severity: 'error' });
    if (request) {
      try {
        const url = new URL(request.url, input.baseUrl);
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('unsafe URL');
      } catch {
        issues.push({ code: 'INVALID_URL', message: 'Request URL must be a valid HTTP(S) URL without embedded credentials', path: `requests[${index}].url`, severity: 'error' });
      }
      if (request.timeoutMs !== undefined && (!Number.isInteger(request.timeoutMs) || request.timeoutMs < 1 || request.timeoutMs > 300000)) {
        issues.push({ code: 'INVALID_TIMEOUT', message: 'Request timeout must be between 1 and 300000 ms', path: `requests[${index}].timeoutMs`, severity: 'error' });
      }
      for (const [name, value] of Object.entries(request.headers ?? {})) {
        if (/^(host|content-length|connection|transfer-encoding)$/i.test(name)) issues.push({ code: 'FORBIDDEN_HEADER', message: `Header ${name} is managed by the HTTP runtime`, path: `requests[${index}].headers.${name}`, severity: 'error' });
        if (typeof value === 'string' && /\\$\\{[^}]+\\}/.test(value)) issues.push({ code: 'UNRESOLVED_SECRET_LITERAL', message: 'Use secret references rather than unresolved template literals', path: `requests[${index}].headers.${name}`, severity: 'warning' });
      }
    }
  }
  for (const [index, stage] of (input.load.stages ?? []).entries()) {
    if (!DURATION.test(stage.duration) || !Number.isInteger(stage.target) || stage.target < 0 || stage.target > 10000) {
      issues.push({ code: 'INVALID_STAGE', message: 'Stage duration or target is invalid', path: `load.stages[${index}]`, severity: 'error' });
    }
  }
  for (const [index, threshold] of (input.thresholds ?? []).entries()) {
    if (!METRICS.has(threshold.metric) || !/^(?:p\\((?:50|90|95|99)\\)|avg|max|min|med|rate|count)\\s*(?:<|<=|>|>=|==)\\s*\\d+(?:\\.\\d+)?$/.test(threshold.expression)) {
      issues.push({ code: 'INVALID_THRESHOLD', message: 'Threshold must use a supported metric and bounded numeric expression', path: `thresholds[${index}]`, severity: 'error' });
    }
  }
  return issues;
}
