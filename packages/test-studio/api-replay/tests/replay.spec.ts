import { describe, expect, it } from 'vitest';
import { replayHttpRequest } from '../src/replay.js';
import { ReplayPolicyError } from '../src/types.js';

const controller = () => new AbortController().signal;

describe('replay policy', () => {
  it('requires an exact approved origin', async () => {
    await expect(replayHttpRequest(
      { id: 'r1', method: 'GET', url: 'https://example.com/api' },
      { allowedOrigins: ['https://api.example.com'] }, controller(),
    )).rejects.toBeInstanceOf(ReplayPolicyError);
  });

  it('rejects HTTP unless explicitly enabled', async () => {
    await expect(replayHttpRequest(
      { id: 'r1', method: 'GET', url: 'http://example.com/api' },
      { allowedOrigins: ['http://example.com'] }, controller(),
    )).rejects.toThrow('Only HTTPS is allowed');
  });

  it('rejects credentials embedded in URLs', async () => {
    await expect(replayHttpRequest(
      { id: 'r1', method: 'GET', url: 'https://user:pass@example.com/api' },
      { allowedOrigins: ['https://example.com'] }, controller(),
    )).rejects.toThrow('userinfo');
  });

  it('rejects localhost even if someone adds it to the allowlist', async () => {
    await expect(replayHttpRequest(
      { id: 'r1', method: 'GET', url: 'https://localhost/api' },
      { allowedOrigins: ['https://localhost'] }, controller(),
    )).rejects.toThrow('Local and internal');
  });

  it('rejects private IP literals', async () => {
    await expect(replayHttpRequest(
      { id: 'r1', method: 'GET', url: 'https://127.0.0.1/api' },
      { allowedOrigins: ['https://127.0.0.1'] }, controller(),
    )).rejects.toThrow('Private or special-use');
  });
});
