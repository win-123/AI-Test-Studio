import { describe, expect, it } from 'vitest';
import { validateExecutionTransition, validateScenario } from '../src/index.js';
import type { TestScenario } from '../src/index.js';

const scenario: TestScenario = {
  id: 'scn-1', projectId: 'prj-1', requirementIds: ['req-1'], title: 'Login works', description: '',
  scenarioType: 'ui', tags: [], preconditions: [], steps: [{ id: 'step-1', kind: 'navigate', title: 'Open login page' }],
  inputs: {}, assertions: [], testDataRefs: [], assetRefs: [], version: 1, reviewStatus: 'draft', sourceRefs: [],
  createdAt: '2026-11-30T00:00:00.000Z', updatedAt: '2026-11-30T00:00:00.000Z',
};

describe('AI Test Studio domain contracts', () => {
  it('accepts a well-formed scenario', () => expect(validateScenario(scenario).valid).toBe(true));
  it('rejects duplicate step identifiers', () => {
    const result = validateScenario({ ...scenario, steps: [scenario.steps[0]!, { ...scenario.steps[0]!, title: 'Duplicate' }] });
    expect(result.valid).toBe(false);
    expect(result.issues.some((issue) => issue.code === 'scenario.step.id.duplicate')).toBe(true);
  });
  it('allows only forward execution lifecycle transitions', () => {
    expect(validateExecutionTransition('queued', 'preparing').valid).toBe(true);
    expect(validateExecutionTransition('passed', 'running').valid).toBe(false);
  });
});

import { InMemoryExecutorRegistry } from '../src/index.js';
import type { TestExecutor } from '../src/index.js';

const executor = (id: string): TestExecutor => ({
  descriptor: { id, name: id, version: '1.0.0', capability: { scenarioTypes: ['api'], features: ['http'] } },
  async validate() { return { valid: true, issues: [] }; },
  async prepare(input) { return { executionId: input.executionId, executorId: id, executorVersion: '1.0.0', workingDirectory: input.workspaceRoot, opaque: null }; },
  async *execute() { return; },
  async cancel() {},
  async collectArtifacts() { return []; },
});

describe('executor registry', () => {
  it('registers, lists and resolves executors by id', () => {
    const registry = new InMemoryExecutorRegistry();
    const item = executor('http');
    registry.register(item);
    expect(registry.get('http')).toBe(item);
    expect(registry.list().map(({ id }) => id)).toEqual(['http']);
  });
  it('rejects duplicate executor identifiers', () => {
    const registry = new InMemoryExecutorRegistry();
    registry.register(executor('http'));
    expect(() => registry.register(executor('http'))).toThrow('Executor already registered: http');
  });
});
