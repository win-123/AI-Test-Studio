import type {
  ArtifactRef, ExecutionEvent, ExecutionInput, ExecutorDescriptor, PreparedExecution,
  TestExecutor, ValidationResult,
} from '@ai-test-studio/domain';
import type { PlaywrightExecutorOptions, PlaywrightSession, UiAssertionResult, UiStep } from './types.js';

const SUPPORTED_KINDS = new Set(['navigate', 'click', 'fill', 'select', 'wait', 'assert']);
const ALLOWED_WAIT_UNTIL = new Set(['load', 'domcontentloaded', 'networkidle']);

function readSteps(input: ExecutionInput): UiStep[] {
  const value = input.options.uiSteps;
  return Array.isArray(value) ? value as UiStep[] : input.scenario.steps as UiStep[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isSecret(value: unknown): value is { $secret: string } {
  return isRecord(value) && typeof value.$secret === 'string';
}

function assertValue(value: unknown, expected: unknown, operator: string): boolean {
  switch (operator) {
    case 'exists': return value !== null && value !== undefined;
    case 'visible': return value === true;
    case 'equals': return value === expected;
    case 'contains': return typeof value === 'string' && typeof expected === 'string' && value.includes(expected);
    default: return false;
  }
}

export class PlaywrightExecutor implements TestExecutor {
  readonly descriptor: ExecutorDescriptor = {
    id: 'ai-test-studio.playwright',
    name: 'Playwright UI Automation',
    version: '0.1.0-alpha.1',
    description: 'Host-owned browser execution for reviewed UI test scenarios',
    capability: {
      scenarioTypes: ['ui'],
      features: ['browser-navigation', 'locator-actions', 'ui-assertions', 'cancellation', 'screenshots', 'trace-artifact'],
      platforms: ['darwin', 'win32', 'linux'],
    },
  };

  private readonly controllers = new Map<string, AbortController>();
  private readonly artifacts = new Map<string, ArtifactRef[]>();
  private readonly sessions = new Map<string, PlaywrightSession>();

  constructor(private readonly options: PlaywrightExecutorOptions) {}

  async validate(input: ExecutionInput): Promise<ValidationResult> {
    const issues: ValidationResult['issues'] = [];
    const steps = readSteps(input);
    const maxSteps = this.options.maxSteps ?? 200;
    if (input.scenario.scenarioType !== 'ui') {
      issues.push({ code: 'SCENARIO_TYPE', message: 'Playwright executor only accepts UI scenarios', severity: 'error' });
    }
    if (steps.length === 0) issues.push({ code: 'NO_UI_STEPS', message: 'No UI steps were supplied', severity: 'error' });
    if (steps.length > maxSteps) issues.push({ code: 'TOO_MANY_STEPS', message: `UI scenarios are limited to ${maxSteps} steps`, severity: 'error' });
    const ids = new Set<string>();
    steps.forEach((step, index) => {
      const path = `uiSteps[${index}]`;
      if (!step || typeof step !== 'object' || typeof step.id !== 'string' || !step.id.trim()) {
        issues.push({ code: 'INVALID_STEP', message: 'Step id is required', path, severity: 'error' });
        return;
      }
      if (ids.has(step.id)) issues.push({ code: 'DUPLICATE_STEP_ID', message: `Duplicate step id: ${step.id}`, path, severity: 'error' });
      ids.add(step.id);
      if (!SUPPORTED_KINDS.has(step.kind)) issues.push({ code: 'UNSUPPORTED_STEP', message: `Unsupported UI step kind: ${String(step.kind)}`, path, severity: 'error' });
      if (['click', 'fill', 'select', 'assert'].includes(step.kind) && (typeof step.target !== 'string' || !step.target.trim() || step.target.length > 2048)) {
        issues.push({ code: 'INVALID_SELECTOR', message: 'A bounded selector is required for this step', path: `${path}.target`, severity: 'error' });
      }
      if (step.kind === 'navigate') {
        if (typeof step.input !== 'string' || step.input.length > 8192) {
          issues.push({ code: 'INVALID_NAVIGATION_URL', message: 'Navigation step requires a URL string', path: `${path}.input`, severity: 'error' });
        } else {
          try {
            const url = new URL(step.input);
            if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('unsupported URL');
          } catch {
            issues.push({ code: 'INVALID_NAVIGATION_URL', message: 'Navigation URL must be an absolute HTTP(S) URL without embedded credentials', path: `${path}.input`, severity: 'error' });
          }
        }
      }
      if (step.kind === 'fill' && typeof step.input !== 'string') issues.push({ code: 'INVALID_FILL_VALUE', message: 'Fill input must be a string', path: `${path}.input`, severity: 'error' });
      if (step.kind === 'select' && typeof step.input !== 'string') issues.push({ code: 'INVALID_SELECT_VALUE', message: 'Select input must be a string', path: `${path}.input`, severity: 'error' });
      if (step.kind === 'wait' && (!Number.isInteger(step.input) || Number(step.input) < 0 || Number(step.input) > (this.options.maxWaitMs ?? 10_000))) {
        issues.push({ code: 'INVALID_WAIT', message: 'Wait duration is outside the allowed range', path: `${path}.input`, severity: 'error' });
      }
      if (step.timeoutMs !== undefined && (!Number.isInteger(step.timeoutMs) || step.timeoutMs < 1 || step.timeoutMs > 120_000)) {
        issues.push({ code: 'INVALID_TIMEOUT', message: 'Step timeout must be between 1 and 120000 ms', path: `${path}.timeoutMs`, severity: 'error' });
      }
      if (step.kind === 'assert') {
        const operator = step.metadata?.operator;
        if (!['exists', 'visible', 'equals', 'contains'].includes(String(operator))) {
          issues.push({ code: 'INVALID_ASSERTION_OPERATOR', message: 'Assertion operator must be exists, visible, equals or contains', path: `${path}.metadata.operator`, severity: 'error' });
        }
      }
    });
    if (Object.values(input.environment).some(isSecret)) {
      issues.push({ code: 'UNRESOLVED_SECRET', message: 'UI executor does not interpolate secret references; resolve secrets through an approved Host adapter before execution', severity: 'error' });
    }
    return { valid: issues.every(issue => issue.severity !== 'error'), issues };
  }

  async prepare(input: ExecutionInput, signal: AbortSignal): Promise<PreparedExecution> {
    if (signal.aborted) throw signal.reason ?? new Error('Execution aborted');
    const validation = await this.validate(input);
    if (!validation.valid) throw new Error(validation.issues.map(issue => issue.message).join('; '));
    return {
      executionId: input.executionId,
      executorId: this.descriptor.id,
      executorVersion: this.descriptor.version,
      workingDirectory: input.workspaceRoot,
      opaque: input,
    };
  }

  async *execute(prepared: PreparedExecution, signal: AbortSignal): AsyncIterable<ExecutionEvent> {
    const input = prepared.opaque as ExecutionInput;
    const controller = new AbortController();
    const abort = () => controller.abort(signal.reason ?? new Error('Execution cancelled'));
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    this.controllers.set(input.executionId, controller);
    const artifacts: ArtifactRef[] = [];
    this.artifacts.set(input.executionId, artifacts);
    let sequence = 0;
    const emit = (type: ExecutionEvent['type'], data: Partial<ExecutionEvent> = {}): ExecutionEvent => ({
      executionId: input.executionId,
      sequence: sequence++,
      timestamp: new Date().toISOString(),
      type,
      ...data,
    });
    let session: PlaywrightSession | undefined;
    let passed = 0;
    const steps = readSteps(input);
    try {
      yield emit('status', { status: 'preparing', message: 'Launching isolated browser session' });
      session = await this.options.launch({ executionId: input.executionId, workspaceRoot: input.workspaceRoot, signal: controller.signal });
      this.sessions.set(input.executionId, session);
      await session.startTrace?.();
      yield emit('status', { status: 'running', message: 'UI automation started' });
      for (let index = 0; index < steps.length; index += 1) {
        if (controller.signal.aborted) throw controller.signal.reason ?? new Error('Execution cancelled');
        const step = steps[index];
        if (!step) throw new Error(`Missing UI step at index ${index}`);
        const timeout = step.timeoutMs ?? this.options.defaultTimeoutMs ?? 15_000;
        const title = step.title ?? step.kind;
        yield emit('log', { level: 'info', message: `Step ${index + 1}/${steps.length}: ${title}`, data: { stepId: step.id, kind: step.kind } });
        const locator = step.target ? session.page.locator(step.target) : undefined;
        switch (step.kind) {
          case 'navigate': {
            const url = String(step.input);
            const waitUntil = String(step.metadata?.waitUntil ?? 'domcontentloaded');
            if (!ALLOWED_WAIT_UNTIL.has(waitUntil)) throw new Error('Unsupported navigation waitUntil mode');
            await session.page.goto(url, { waitUntil: waitUntil as 'load' | 'domcontentloaded' | 'networkidle', timeout });
            break;
          }
          case 'click': await locator!.click({ timeout }); break;
          case 'fill': await locator!.fill(String(step.input), { timeout }); break;
          case 'select': await locator!.selectOption(String(step.input), { timeout }); break;
          case 'wait': await session.page.waitForTimeout(Number(step.input)); break;
          case 'assert': {
            const operator = String(step.metadata?.operator);
            let actual: unknown;
            if (operator === 'exists') actual = (await locator!.count()) > 0;
            else if (operator === 'visible') actual = await locator!.isVisible({ timeout });
            else actual = await locator!.textContent({ timeout });
            const expected = step.input;
            const assertionPassed = assertValue(actual, expected, operator);
            const result: UiAssertionResult = {
              stepId: step.id, passed: assertionPassed, actual,
              ...(expected !== undefined ? { expected } : {}),
              message: step.metadata?.message as string | undefined ?? `Expected ${operator} assertion to pass for ${step.target}`,
            };
            if (assertionPassed) passed += 1;
            yield emit('assertion', { message: result.message, data: result as unknown as Record<string, unknown> });
            if (!assertionPassed) throw new Error(`UI assertion failed at step ${step.id}: ${result.message}`);
            break;
          }
          default: throw new Error(`Unsupported UI step: ${String(step.kind)}`);
        }
        yield emit('progress', { progress: { current: index + 1, total: steps.length, label: 'UI steps' } });
        if (step.kind !== 'assert') passed += 1;
        if (step.kind === 'click' || step.kind === 'fill' || step.kind === 'select' || step.kind === 'navigate') {
          try {
            const bytes = await session.page.screenshot({ fullPage: false, type: 'png' });
            const artifact = await this.options.saveArtifact({
              executionId: input.executionId, kind: 'screenshot',
              fileName: `step-${String(index + 1).padStart(3, '0')}-${step.id}.png`,
              mediaType: 'image/png', bytes,
            });
            artifacts.push(artifact);
            yield emit('artifact', { artifact, message: `Captured screenshot after ${step.kind}` });
          } catch (error) {
            yield emit('log', { level: 'warn', message: `Screenshot capture skipped: ${error instanceof Error ? error.message : String(error)}` });
          }
        }
      }
      const trace = await session.stopTrace?.();
      if (trace?.byteLength) {
        const artifact = await this.options.saveArtifact({
          executionId: input.executionId, kind: 'trace', fileName: 'playwright-trace.zip',
          mediaType: 'application/zip', bytes: trace,
        });
        artifacts.push(artifact);
        yield emit('artifact', { artifact, message: 'Captured Playwright trace' });
      }
      yield emit('finished', { status: 'passed', message: `${passed}/${steps.length} UI steps passed`, data: { total: steps.length, passed, failed: 0 } });
    } catch (error) {
      const cancelled = controller.signal.aborted;
      yield emit(cancelled ? 'finished' : 'error', {
        status: cancelled ? 'cancelled' : 'failed',
        level: 'error',
        message: error instanceof Error ? error.message : String(error),
        data: { total: steps.length, passed, failed: Math.max(0, steps.length - passed) },
      });
    } finally {
      signal.removeEventListener('abort', abort);
      this.controllers.delete(input.executionId);
      this.sessions.delete(input.executionId);
      try { await session?.close(); } catch { /* cleanup must not mask the execution result */ }
    }
  }

  async cancel(executionId: string): Promise<void> {
    this.controllers.get(executionId)?.abort(new Error('Cancelled by user'));
    try { await this.sessions.get(executionId)?.close(); } catch { /* best-effort browser shutdown */ }
  }

  collectArtifacts(executionId: string): Promise<ArtifactRef[]> {
    return Promise.resolve([...(this.artifacts.get(executionId) ?? [])]);
  }
}
