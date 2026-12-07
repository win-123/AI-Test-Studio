import { describe, expect, it, vi } from 'vitest';
import type { ExecutionInput } from '@ai-test-studio/domain';
import { PlaywrightExecutor } from '../src/executor.js';
import type { PlaywrightPage, PlaywrightSession } from '../src/types.js';

function createInput(steps: unknown[], scenarioType: 'ui' | 'api' = 'ui'): ExecutionInput {
  return {
    executionId: 'run-ui-1', projectId: 'project-1', workspaceRoot: '/workspace/project',
    environment: {}, options: { uiSteps: steps },
    scenario: {
      id: 'scenario-ui-1', projectId: 'project-1', requirementIds: [], title: 'login smoke',
      description: '', scenarioType, tags: [], preconditions: [], steps: [], inputs: {},
      assertions: [], testDataRefs: [], assetRefs: [], version: 1, reviewStatus: 'approved',
      sourceRefs: [], createdAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString(),
    },
  };
}

function fakeSession(): PlaywrightSession {
  const locator = {
    click: vi.fn(async () => undefined),
    fill: vi.fn(async () => undefined),
    selectOption: vi.fn(async () => undefined),
    textContent: vi.fn(async () => 'Welcome'),
    isVisible: vi.fn(async () => true),
    count: vi.fn(async () => 1),
  };
  const page: PlaywrightPage = {
    goto: vi.fn(async () => undefined),
    locator: vi.fn(() => locator),
    waitForTimeout: vi.fn(async () => undefined),
    screenshot: vi.fn(async () => new Uint8Array([1, 2, 3])),
    url: vi.fn(() => 'https://example.test/dashboard'),
  };
  return { page, close: vi.fn(async () => undefined), startTrace: vi.fn(async () => undefined), stopTrace: vi.fn(async () => new Uint8Array([4, 5])) };
}

describe('PlaywrightExecutor', () => {
  it('validates UI steps and rejects unsupported scenario types', async () => {
    const executor = new PlaywrightExecutor({ launch: vi.fn(), assertNavigationAllowed: vi.fn(async () => undefined), shouldCaptureScreenshot: vi.fn(async () => true), saveArtifact: vi.fn() });
    const valid = await executor.validate(createInput([{ id: 's1', kind: 'navigate', input: 'https://example.test' }]));
    const invalid = await executor.validate(createInput([{ id: 's1', kind: 'navigate', input: 'file:///etc/passwd' }]));
    const wrongType = await executor.validate(createInput([{ id: 's1', kind: 'click', target: '#submit' }], 'api'));
    expect(valid.valid).toBe(true);
    expect(invalid.valid).toBe(false);
    expect(wrongType.valid).toBe(false);
  });

  it('executes steps, captures screenshots and trace, then closes the browser', async () => {
    const session = fakeSession();
    const saveArtifact = vi.fn(async ({ executionId, kind, fileName, mediaType }: { executionId: string; kind: 'screenshot' | 'trace'; fileName: string; mediaType: string; bytes: Uint8Array }) => ({
      id: `${kind}-1`, executionId, kind, relativePath: fileName, mediaType,
    }));
    const assertNavigationAllowed = vi.fn(async () => undefined);
    const executor = new PlaywrightExecutor({ launch: vi.fn(async () => session), assertNavigationAllowed, shouldCaptureScreenshot: vi.fn(async () => true), saveArtifact });
    const input = createInput([
      { id: 's1', kind: 'navigate', input: 'https://example.test' },
      { id: 's2', kind: 'fill', target: '#email', input: 'qa@example.test' },
      { id: 's3', kind: 'assert', target: 'h1', input: 'Welcome', metadata: { operator: 'equals' } },
    ]);
    const prepared = await executor.prepare(input, new AbortController().signal);
    const events = [];
    for await (const event of executor.execute(prepared, new AbortController().signal)) events.push(event);
    expect(events.at(-1)?.status).toBe('passed');
    expect(saveArtifact).toHaveBeenCalledTimes(3);
    expect(assertNavigationAllowed).toHaveBeenCalledWith('https://example.test', { executionId: 'run-ui-1', projectId: 'project-1' });
    expect(await executor.collectArtifacts(input.executionId)).toHaveLength(3);
    expect(session.close).toHaveBeenCalledOnce();
  });

  it('cancels an active execution', async () => {
    let release!: () => void;
    const session = fakeSession();
    session.page.goto = vi.fn(() => new Promise<void>(resolve => { release = resolve; }));
    const executor = new PlaywrightExecutor({ launch: vi.fn(async () => session), assertNavigationAllowed: vi.fn(async () => undefined), shouldCaptureScreenshot: vi.fn(async () => false), saveArtifact: vi.fn() });
    const input = createInput([{ id: 's1', kind: 'navigate', input: 'https://example.test' }]);
    const prepared = await executor.prepare(input, new AbortController().signal);
    const controller = new AbortController();
    const iterator = executor.execute(prepared, controller.signal)[Symbol.asyncIterator]();
    await iterator.next();
    await iterator.next();
    const running = iterator.next();
    await executor.cancel(input.executionId);
    release();
    await running;
    expect(session.close).toHaveBeenCalled();
  });

  it('does not navigate when the Host egress policy rejects the origin', async () => {
    const session = fakeSession();
    const assertNavigationAllowed = vi.fn(async () => { throw new Error('Origin is not approved'); });
    const executor = new PlaywrightExecutor({ launch: vi.fn(async () => session), assertNavigationAllowed, shouldCaptureScreenshot: vi.fn(async () => false), saveArtifact: vi.fn() });
    const input = createInput([{ id: 's1', kind: 'navigate', input: 'https://blocked.example' }]);
    const prepared = await executor.prepare(input, new AbortController().signal);
    const events = [];
    for await (const event of executor.execute(prepared, new AbortController().signal)) events.push(event);
    expect(assertNavigationAllowed).toHaveBeenCalledOnce();
    expect(session.page.goto).not.toHaveBeenCalled();
    expect(events.some(event => event.status === 'failed')).toBe(true);
  });

  it('rejects duplicate step identifiers and dangerous navigation schemes', async () => {
    const executor = new PlaywrightExecutor({ launch: vi.fn(), assertNavigationAllowed: vi.fn(async () => undefined), shouldCaptureScreenshot: vi.fn(async () => false), saveArtifact: vi.fn() });
    const result = await executor.validate(createInput([
      { id: 'same', kind: 'navigate', input: 'https://example.test' },
      { id: 'same', kind: 'navigate', input: 'javascript:alert(1)' },
    ]));
    expect(result.valid).toBe(false);
    expect(result.issues.some(issue => issue.code === 'DUPLICATE_STEP_ID')).toBe(true);
    expect(result.issues.some(issue => issue.code === 'INVALID_NAVIGATION_URL')).toBe(true);
  });
});
