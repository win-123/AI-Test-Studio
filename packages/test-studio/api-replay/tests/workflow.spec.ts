import { describe, expect, it } from 'vitest';
import { evaluateApiResponse, interpolateTemplate, readJsonPath } from '../src/workflow.js';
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

  it('keeps extracted special property names on a null-prototype map', () => {
    const result = evaluateApiResponse(response, [], [{ name: '__proto__', path: '$.data.token' }])
    expect(Object.getPrototypeOf(result.extracted)).toBe(null)
    expect(result.extracted['__proto__']).toBe('abc-123')
  })

  it('fails extraction when the response is not JSON or path is missing', () => {
    expect(() => evaluateApiResponse({ ...response, bodyText: 'not-json' }, [], [{ name: 'x', path: '$.x' }])).toThrow('not valid JSON');
    expect(() => evaluateApiResponse(response, [], [{ name: 'x', path: '$.missing' }])).toThrow('did not match');
  });
});
