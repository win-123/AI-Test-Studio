import { describe, expect, it } from 'vitest';
import { evaluateApiResponse, interpolateTemplate, isValidApiResponseAssertion, isValidApiVariableExtraction, readJsonPath, validateApiWorkflowDependencies } from '../src/workflow.js';
import type { ReplayResponse } from '../src/types.js';

const response: ReplayResponse = {
  requestId: 'login', url: 'https://api.example.test/login', status: 200, statusText: 'OK',
  headers: { 'content-type': 'application/json' }, bodyText: '{"data":{"token":"abc-123","user":{"id":42}},"count":3}',
  durationMs: 12, passed: true,
};

describe('API workflow utilities', () => {
  it('interpolates scalar variables and rejects missing or object values', () => {
    expect(interpolateTemplate('https://x.test/users/${userId}', { userId: 42 })).toBe('https://x.test/users/42');
    expect(() => interpolateTemplate('${missing}', {})).toThrow('Unresolved API variable');
    expect(() => interpolateTemplate('${obj}', { obj: { nested: true } })).toThrow('must be a scalar');
  });

  it('reads only the supported JSON path grammar', () => {
    const data = { data: { users: [{ id: 9 }] } };
    expect(readJsonPath(data, '$.data.users[0].id')).toBe(9);
    expect(readJsonPath(data, '$.missing')).toBeUndefined();
    expect(readJsonPath(data, '$.data.constructor.constructor')).toBeUndefined();
  });

  it('evaluates response assertions and extracts values for later requests', () => {
    const result = evaluateApiResponse(response, [
      { id: 'status', source: 'status', operator: 'equals', expected: 200 },
      { id: 'token', source: 'json', path: '$.data.token', operator: 'exists' },
      { id: 'count', source: 'json', path: '$.count', operator: 'greater_than', expected: 2 },
    ], [{ name: 'accessToken', path: '$.data.token' }, { name: 'userId', path: '$.data.user.id' }]);
    expect(result.assertions.every((item) => item.passed)).toBe(true);
    expect(result.extracted).toEqual({ accessToken: 'abc-123', userId: 42 });
  });

  it('validates response assertions and variable extraction before Host execution', () => {
    expect(isValidApiResponseAssertion({ id: 'status-200', source: 'status', operator: 'equals', expected: 200 })).toBe(true)
    expect(isValidApiResponseAssertion({ id: 'body-id', source: 'json', path: '$.data.id', operator: 'exists' })).toBe(true)
    expect(isValidApiResponseAssertion({ id: 'bad-path', source: 'json', path: '$.data.constructor', operator: 'exists' })).toBe(false)
    expect(isValidApiResponseAssertion({ id: 'bad-source', source: 'script', operator: 'exists' })).toBe(false)
    expect(isValidApiResponseAssertion({ id: 'bad-regex-op', source: 'status', operator: 'execute' })).toBe(false)
    expect(isValidApiResponseAssertion({ id: 'huge', source: 'json', path: '$.data', operator: 'equals', expected: 'x'.repeat(5000) })).toBe(false)
    expect(isValidApiVariableExtraction({ name: 'accessToken', path: '$.data.token' })).toBe(true)
    expect(isValidApiVariableExtraction({ name: '__proto__', path: '$.data.token' })).toBe(false)
    expect(isValidApiVariableExtraction({ name: 'token', path: '$.data.constructor' })).toBe(false)
  })

  it('keeps extracted special property names on a null-prototype map', () => {
    const result = evaluateApiResponse(response, [], [{ name: '__proto__', path: '$.data.token' }])
    expect(Object.getPrototypeOf(result.extracted)).toBe(null)
    expect(result.extracted['__proto__']).toBe('abc-123')
  })

  it('fails extraction when the response is not JSON or path is missing', () => {
    expect(() => evaluateApiResponse({ ...response, bodyText: 'not-json' }, [], [{ name: 'x', path: '$.x' }])).toThrow('not valid JSON');
    expect(() => evaluateApiResponse(response, [], [{ name: 'x', path: '$.missing' }])).toThrow('did not match');
  });

  it('validates workflow variable references in execution order before replay', () => {
    const steps = [
      { id: 'login', method: 'POST', url: 'https://api.example.test/login', extract: [{ name: 'token', path: '$.data.token' }] },
      { id: 'profile', method: 'GET', url: 'https://api.example.test/profile', headers: { authorization: 'Bearer ${token}' } },
    ];
    expect(validateApiWorkflowDependencies(steps)).toEqual([]);
    expect(validateApiWorkflowDependencies([
      { id: 'profile', method: 'GET', url: 'https://api.example.test/${token}' },
      steps[0]!,
    ])).toEqual(expect.arrayContaining([
      expect.objectContaining({ stepIndex: 0, code: 'VARIABLE_NOT_YET_EXTRACTED', variable: 'token' }),
    ]));
  });

  it('reports unresolved, duplicate, and preconfigured workflow variables with step indexes', () => {
    const issues = validateApiWorkflowDependencies([
      { id: 'one', method: 'GET', url: 'https://api.example.test/${missing}/${baseUrl}', body: '${missing}', headers: { 'x-token': '${token}' }, extract: [{ name: 'token', path: '$.token' }] },
      { id: 'two', method: 'GET', url: 'https://api.example.test/${token}', extract: [{ name: 'token', path: '$.token' }] },
    ], { baseUrl: 'https://api.example.test' });
    expect(issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ stepIndex: 0, code: 'UNRESOLVED_VARIABLE', variable: 'missing' }),
      expect.objectContaining({ stepIndex: 0, code: 'VARIABLE_NOT_YET_EXTRACTED', variable: 'token' }),
      expect.objectContaining({ stepIndex: 1, code: 'DUPLICATE_VARIABLE', variable: 'token' }),
    ]));
  });

  it('allows one request asset to appear in multiple uniquely identified workflow steps', () => {
    const issues = validateApiWorkflowDependencies([
      { id: 'shared-request', stepId: 'login-attempt', method: 'GET', url: 'https://api.example.test/login' },
      { id: 'shared-request', stepId: 'retry-login', method: 'GET', url: 'https://api.example.test/login' },
    ]);
    expect(issues).toEqual([]);
    expect(validateApiWorkflowDependencies([
      { id: 'shared-request', stepId: 'same-step', method: 'GET', url: 'https://api.example.test/login' },
      { id: 'shared-request', stepId: 'same-step', method: 'GET', url: 'https://api.example.test/login' },
    ])).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'DUPLICATE_STEP_ID', stepIndex: 1 })]));
  });

  it('rejects duplicate step ids and invalid extraction paths', () => {
    const issues = validateApiWorkflowDependencies([
      { id: 'same', method: 'GET', url: 'https://api.example.test', extract: [{ name: 'bad', path: '$.constructor' }] },
      { id: 'same', method: 'GET', url: 'https://api.example.test' },
    ]);
    expect(issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ stepIndex: 0, code: 'INVALID_EXTRACTION' }),
      expect.objectContaining({ stepIndex: 1, code: 'DUPLICATE_STEP_ID' }),
    ]));
  });

});
