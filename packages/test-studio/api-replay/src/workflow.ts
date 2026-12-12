import type { ApiResponseAssertion, ApiVariableExtraction, ReplayResponse } from './types.js';

export interface EvaluatedAssertion {
  id: string;
  passed: boolean;
  actual: unknown;
  expected?: unknown;
  message: string;
}

export interface WorkflowEvaluation {
  assertions: EvaluatedAssertion[];
  extracted: Record<string, unknown>;
  responseJson?: unknown;
}

const ASSERTION_OPERATORS = new Set<ApiResponseAssertion['operator']>([
  'equals', 'not_equals', 'contains', 'exists', 'greater_than', 'less_than', 'matches',
])
const JSON_PATH = /^\$(?:\.[A-Za-z_$][A-Za-z0-9_$-]*|\[\d+\])*$/;
const FORBIDDEN_JSON_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
function isSafeJsonPath(path: string): boolean {
  if (!JSON_PATH.test(path)) return false;
  const properties = path.match(/\.[A-Za-z_$][A-Za-z0-9_$-]*/g) ?? [];
  return properties.every(token => !FORBIDDEN_JSON_KEYS.has(token.slice(1)));
}

/** Runtime schema guard shared by the Host route and unit tests. */
export function isValidApiResponseAssertion(value: unknown): value is ApiResponseAssertion {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const item = value as Record<string, unknown>
  if (typeof item.id !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(item.id)
    || !['status', 'header', 'json'].includes(String(item.source))
    || !ASSERTION_OPERATORS.has(item.operator as ApiResponseAssertion['operator'])) return false
  if (item.source === 'status' && item.path !== undefined) return false
  if (item.source === 'header' && (typeof item.path !== 'string' || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/.test(item.path))) return false
  if (item.source === 'json' && (typeof item.path !== 'string' || !isSafeJsonPath(item.path))) return false
  if (item.message !== undefined && (typeof item.message !== 'string' || item.message.length > 2000)) return false
  if (item.expected !== undefined) {
    try { if (JSON.stringify(item.expected).length > 4096) return false } catch { return false }
  }
  return true
}

/** Only simple variable names and the non-evaluating JSON path grammar are accepted. */
export function isValidApiVariableExtraction(value: unknown): value is ApiVariableExtraction {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const item = value as Record<string, unknown>
  return typeof item.name === 'string' && /^[A-Za-z_][A-Za-z0-9_.-]{0,80}$/.test(item.name)
    && !['__proto__', 'prototype', 'constructor'].includes(item.name)
    && typeof item.path === 'string' && isSafeJsonPath(item.path)
}

const TEMPLATE = /\$\{([A-Za-z_][A-Za-z0-9_.-]*)\}/g;

/** Expand named variables only; unresolved variables fail closed. */
export function interpolateTemplate(input: string, variables: Record<string, unknown>): string {
  return input.replace(TEMPLATE, (_match, name: string) => {
    if (!Object.prototype.hasOwnProperty.call(variables, name)) throw new Error(`Unresolved API variable: ${name}`);
    const value = variables[name];
    if (value === null || value === undefined || typeof value === 'object') throw new Error(`API variable ${name} must be a scalar value`);
    return String(value);
  });
}

/** Restricted, non-evaluating JSON path reader: $.a.b and $.items[0].id. */
export function readJsonPath(value: unknown, path: string): unknown {
  if (!isSafeJsonPath(path)) throw new Error(`Unsupported JSON path: ${path}`);
  const tokens = path.slice(1).match(/\.[A-Za-z_$][A-Za-z0-9_$-]*|\[\d+\]/g) ?? [];
  let current = value;
  for (const token of tokens) {
    const key = token.startsWith('[') ? Number(token.slice(1, -1)) : token.slice(1);
    if (current === null || typeof current !== 'object' || !Object.prototype.hasOwnProperty.call(current, key)) return undefined;
    current = (current as Record<string | number, unknown>)[key];
  }
  return current;
}

function compare(actual: unknown, operator: ApiResponseAssertion['operator'], expected: unknown): boolean {
  switch (operator) {
    case 'exists': return actual !== undefined && actual !== null;
    case 'equals': return Object.is(actual, expected);
    case 'not_equals': return !Object.is(actual, expected);
    case 'contains': return typeof actual === 'string' ? actual.includes(String(expected)) : Array.isArray(actual) ? actual.includes(expected) : false;
    case 'greater_than': return typeof actual === 'number' && typeof expected === 'number' && actual > expected;
    case 'less_than': return typeof actual === 'number' && typeof expected === 'number' && actual < expected;
    case 'matches': {
      if (typeof actual !== 'string' || typeof expected !== 'string' || expected.length > 128) return false;
      // Keep the accepted regular-expression subset small to avoid common catastrophic-backtracking forms.
      if (/\\[1-9]|\(\?/.test(expected) || /\([^)]*[+*{][^)]*\)[+*{]/.test(expected) || /[+*{][+*{]/.test(expected)) return false;
      try { return new RegExp(expected).test(actual); } catch { return false; }
    }
  }
}

function actualFor(assertion: ApiResponseAssertion, response: ReplayResponse, json: unknown): unknown {
  if (assertion.source === 'status') return response.status;
  if (assertion.source === 'header') return assertion.path ? response.headers[assertion.path.toLowerCase()] : undefined;
  return assertion.path ? readJsonPath(json, assertion.path) : undefined;
}

export function evaluateApiResponse(response: ReplayResponse, assertions: ApiResponseAssertion[] = [], extractions: ApiVariableExtraction[] = []): WorkflowEvaluation {
  let json: unknown;
  let hasJson = false;
  try { json = JSON.parse(response.bodyText) as unknown; hasJson = true; } catch { /* non-JSON response */ }
  const evaluated = assertions.map((assertion) => {
    const actual = actualFor(assertion, response, json);
    const passed = compare(actual, assertion.operator, assertion.expected);
    return { id: assertion.id, source: assertion.source, path: assertion.path, passed, actual, ...(assertion.expected !== undefined ? { expected: assertion.expected } : {}), message: assertion.message ?? `${assertion.source}${assertion.path ? ` ${assertion.path}` : ''} ${assertion.operator}` };
  });
  const extracted: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const extraction of extractions) {
    if (!hasJson) throw new Error(`Cannot extract ${extraction.name}: response is not valid JSON`);
    const value = readJsonPath(json, extraction.path);
    if (value === undefined) throw new Error(`JSON path ${extraction.path} did not match for ${extraction.name}`);
    extracted[extraction.name] = value;
  }
  return { assertions: evaluated, extracted, ...(hasJson ? { responseJson: json } : {}) };
}


export interface ApiWorkflowDependencyIssue {
  stepIndex: number;
  code: 'DUPLICATE_STEP_ID' | 'DUPLICATE_VARIABLE' | 'UNRESOLVED_VARIABLE' | 'VARIABLE_NOT_YET_EXTRACTED' | 'INVALID_EXTRACTION';
  variable?: string;
  message: string;
}

/** Validate sequential variable availability before any network request is made. */
export function validateApiWorkflowDependencies(
  steps: import('./types.js').ApiReplayStep[],
  initialVariables: Record<string, unknown> = {},
): ApiWorkflowDependencyIssue[] {
  const issues: ApiWorkflowDependencyIssue[] = [];
  const available = new Set(Object.keys(initialVariables));
  const allExtractedAt = new Map<string, number>();
  const stepIds = new Set<string>();
  for (let index = 0; index < steps.length; index += 1) {
    for (const extraction of steps[index]?.extract ?? []) {
      if (!isValidApiVariableExtraction(extraction)) continue;
      if (!allExtractedAt.has(extraction.name)) allExtractedAt.set(extraction.name, index);
    }
  }
  const templateReferences = (value: string): string[] => [...value.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_.-]*)\}/g)].map(match => match[1]!);
  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index]!;
    const stepIdentity = step.stepId ?? step.id;
    if (stepIds.has(stepIdentity)) issues.push({ stepIndex: index, code: 'DUPLICATE_STEP_ID', message: `步骤 ${index + 1}：步骤 ID “${stepIdentity}”重复。` });
    stepIds.add(stepIdentity);
    const references = [
      ...templateReferences(step.url),
      ...(step.body === undefined ? [] : templateReferences(step.body)),
      ...Object.values(step.headers ?? {}).flatMap(value => typeof value === 'string' ? templateReferences(value) : []),
    ];
    for (const name of references) {
      if (available.has(name)) continue;
      const extractionIndex = allExtractedAt.get(name);
      if (extractionIndex !== undefined && extractionIndex >= index) {
        issues.push({ stepIndex: index, code: 'VARIABLE_NOT_YET_EXTRACTED', variable: name, message: `步骤 ${index + 1}：变量 “${name}”在当前步骤或后续步骤才提取，不能提前引用。` });
      } else {
        issues.push({ stepIndex: index, code: 'UNRESOLVED_VARIABLE', variable: name, message: `步骤 ${index + 1}：变量 “${name}”未在环境、工作流输入或前序步骤中定义。` });
      }
    }
    for (const extraction of step.extract ?? []) {
      if (!isValidApiVariableExtraction(extraction)) {
        issues.push({ stepIndex: index, code: 'INVALID_EXTRACTION', message: `步骤 ${index + 1}：变量提取配置无效（变量名或 JSONPath 不合法）。` });
        continue;
      }
      if (available.has(extraction.name)) {
        issues.push({ stepIndex: index, code: 'DUPLICATE_VARIABLE', variable: extraction.name, message: `步骤 ${index + 1}：变量 “${extraction.name}”已在环境、工作流输入或前序步骤中定义，不能重复提取。` });
        continue;
      }
      available.add(extraction.name);
    }
  }
  return issues;
}
