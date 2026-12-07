import type { PerformanceScenario, ScriptGenerationResult } from './types.js';
import { validatePerformanceScenario } from './validate.js';

function quote(value: string): string { return JSON.stringify(value); }

export function generateK6Script(scenario: PerformanceScenario): ScriptGenerationResult {
  const issues = validatePerformanceScenario(scenario);
  const errors = issues.filter(issue => issue.severity === 'error');
  if (errors.length) throw new Error(errors.map(issue => `${issue.path ?? 'scenario'}: ${issue.message}`).join('; '));
  const warnings = issues.filter(issue => issue.severity === 'warning').map(issue => issue.message);
  const baseUrl = scenario.baseUrl ? new URL(scenario.baseUrl).origin : '';
  const requests = scenario.requests.map((request, index) => {
    const url = new URL(request.url, scenario.baseUrl).toString();
    const headers = Object.fromEntries(Object.entries(request.headers ?? {}).filter(([, value]) => typeof value === 'string'));
    if (Object.values(request.headers ?? {}).some(value => typeof value !== 'string')) warnings.push(`Request ${request.name}: secret references are not embedded; inject them through a reviewed k6 setup adapter.`);
    return `  const response${index + 1} = http.request(${quote(request.method.toUpperCase())}, ${quote(url)}, ${request.body === undefined ? 'null' : quote(request.body)}, { headers: ${JSON.stringify(headers)}, tags: { request: ${quote(request.name)} } });
  check(response${index + 1}, { 'status is expected': (r) => r.status === ${request.expectedStatus ?? 200} });`;
  });
  const thresholds = Object.fromEntries((scenario.thresholds ?? []).map(item => [item.metric, [item.expression]]));
  const stages = scenario.load.stages?.length
    ? JSON.stringify(scenario.load.stages)
    : JSON.stringify([{ duration: scenario.load.rampUp ?? '0s', target: scenario.load.virtualUsers }, { duration: scenario.load.duration, target: scenario.load.virtualUsers }]);
  const content = `import http from 'k6/http';
import { check, sleep } from 'k6';

export const options = {
  stages: ${stages},
  thresholds: ${JSON.stringify(thresholds, null, 2)},
};

export default function () {
${requests.join('\n')}
  sleep(1);
}
`;
  return { engine: 'k6', fileName: 'performance-test.js', mediaType: 'text/javascript', content, warnings };
}
