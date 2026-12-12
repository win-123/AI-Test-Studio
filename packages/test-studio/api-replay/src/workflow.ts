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

/** Runtime schema guard shared by the Host route and unit tests. */
export function isValidApiResponseAssertion(value: unknown): value is ApiResponseAssertion {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const item = value as Record<string, unknown>
  if (typeof item.id !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(item.id)
    || !['status', 'header', 'json'].includes(String(item.source))
    || !ASSERTION_OPERATORS.has(item.operator as ApiResponseAssertion['operator'])) return false
  if (item.source === 'status' && item.path !== undefined) return false
  if (item.source === 'header' && (typeof item.path !== 'string' || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/.test(item.path))) return false
  if (item.source === 'json' && (typeof item.path !== 'string' || !JSON_PATH.test(item.path))) return false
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
    && typeof item.path === 'string' && JSON_PATH.test(item.path)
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
  if (!/^\$(?:\.[A-Za-z_$][A-Za-z0-9_$-]*|\[\d+\])*$/.test(path)) throw new Error(`Unsupported JSON path: ${path}`);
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
