import { describe, expect, it } from 'vitest';
import { importHar } from '../src/index.js';

const har = {
  log: {
    version: '1.2',
    entries: [
      {
        startedDateTime: '2026-11-30T10:00:00.000Z',
        request: {
          method: 'post',
          url: 'https://example.test/login?access_token=abc&next=%2Fhome',
          headers: [{ name: 'Content-Type', value: 'application/json' }, { name: 'Authorization', value: 'Bearer abc' }],
          queryString: [{ name: 'access_token', value: 'abc' }, { name: 'next', value: '/home' }],
          postData: { mimeType: 'application/json', text: '{"username":"alice","password":"p@ss","nested":{"client_secret":"x"}}' },
        },
        response: { status: 200, content: { mimeType: 'application/json' } },
      },
      { request: { method: 'GET' }, response: { status: 200 } },
    ],
  },
};

describe('HAR importer', () => {
  it('imports requests and redacts credentials by default', () => {
    const result = importHar(har);
    expect(result.summary).toEqual({ totalEntries: 2, imported: 1, skipped: 1, redactedValues: 5 });
    const request = result.requests[0]!;
    expect(request.headers.find((header) => header.name === 'Authorization')?.value).toBe('[REDACTED]');
    expect(request.url).toContain('access_token=%5BREDACTED%5D');
    expect(request.body?.text).toContain('"password":"[REDACTED]"');
    expect(request.body?.text).toContain('"client_secret":"[REDACTED]"');
    expect(request.expectedResponse?.status).toBe(200);
    expect(request.reviewRequired).toBe(true);
  });

  it('reports malformed HAR structures without throwing', () => {
    const result = importHar({ log: {} });
    expect(result.requests).toHaveLength(0);
    expect(result.issues[0]?.code).toBe('har.structure.invalid');
  });

  it('can disable redaction explicitly for controlled offline imports', () => {
    const result = importHar(har, { redactSensitive: false });
    expect(result.requests[0]?.headers.find((header) => header.name === 'Authorization')?.value).toBe('Bearer abc');
  });
});
