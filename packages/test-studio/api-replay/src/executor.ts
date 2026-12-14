import type { ExecutionInput, ExecutionEvent, ExecutorDescriptor, PreparedExecution, TestExecutor, ValidationResult } from '@ai-test-studio/domain';
import type { ApiReplayStep, ReplayPolicy, ReplayRequest } from './types.js';
import { replayHttpRequest } from './replay.js';
import { evaluateApiResponse, interpolateTemplate, validateApiWorkflowDependencies } from './workflow.js';

export interface ApiReplayExecutorOptions {
  /** Host-owned policy lookup. Renderer input must never define this policy. */
  getPolicy(input: ExecutionInput): Promise<ReplayPolicy>;
  /** Resolve secret references in the Host process, never in Renderer. */
  resolveSecret(reference: string, input: ExecutionInput): Promise<string>;
}

function isSecret(value: unknown): value is { $secret: string } {
  return !!value && typeof value === 'object' && typeof (value as { $secret?: unknown }).$secret === 'string';
}

function readSteps(input: ExecutionInput): ApiReplayStep[] {
  const value = input.options.apiRequests;
  return Array.isArray(value) ? value as ApiReplayStep[] : [];
}

export class ApiReplayExecutor implements TestExecutor {
  readonly descriptor: ExecutorDescriptor = {
    id: 'ai-test-studio.api-replay',
    name: 'HTTP API Replay',
    version: '0.1.0-alpha.5',
    description: 'Policy-constrained HTTP request replay in the Desktop Host',
    capability: { scenarioTypes: ['api'], features: ['http-replay', 'status-assertion', 'json-assertion', 'variable-extraction', 'request-chaining', 'secret-environment-variables', 'cancellation', 'bounded-response'] },
  };
  private readonly controllers = new Map<string, AbortController>();

  constructor(private readonly options: ApiReplayExecutorOptions) {}

  validate(input: ExecutionInput): Promise<ValidationResult> {
    const requests = readSteps(input);
    const issues: ValidationResult['issues'] = [];
    if (input.scenario.scenarioType !== 'api') issues.push({ code: 'SCENARIO_TYPE', message: 'HTTP Replay only accepts API scenarios', severity: 'error' });
    if (requests.length === 0) issues.push({ code: 'NO_API_REQUESTS', message: 'No API requests were supplied in options.apiRequests', severity: 'error' });
    for (const issue of validateApiWorkflowDependencies(requests, input.scenario.inputs)) {
      issues.push({ code: issue.code, message: issue.message, path: `options.apiRequests[${issue.stepIndex}]`, severity: 'error' });
    }
    requests.forEach((request, index) => {
      if (!request.id || !request.method || !request.url) issues.push({ code: 'INVALID_REQUEST', message: `Request at index ${index} is missing id, method or URL`, path: `options.apiRequests[${index}]`, severity: 'error' });
      try { new URL(request.url.replace(/\$\{([A-Za-z_][A-Za-z0-9_.-]*)\}/g, (_match, name: string) => name === 'baseUrl' ? 'https://workflow-placeholder.invalid' : 'workflow-placeholder')); } catch { issues.push({ code: 'INVALID_URL', message: `Request at index ${index} has an invalid URL`, path: `options.apiRequests[${index}].url`, severity: 'error' }); }
    });
    return Promise.resolve({ valid: issues.every((issue) => issue.severity !== 'error'), issues });
  }

  async prepare(input: ExecutionInput, signal: AbortSignal): Promise<PreparedExecution> {
    if (signal.aborted) throw signal.reason ?? new Error('Execution aborted');
    const validation = await this.validate(input);
    if (!validation.valid) throw new Error(validation.issues.map((issue) => issue.message).join('; '));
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
    const onAbort = () => controller.abort(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
    this.controllers.set(input.executionId, controller);
    let sequence = 0;
    const event = (type: ExecutionEvent['type'], data: Partial<ExecutionEvent> = {}): ExecutionEvent => ({
      executionId: input.executionId,
      sequence: sequence++,
      timestamp: new Date().toISOString(),
      type,
      ...data,
    });
    try {
      yield event('status', { status: 'running', message: 'API replay started' });
      const policy = await this.options.getPolicy(input);
      const requests = readSteps(input);
      let passed = 0;
      let failed = 0;
      let executed = 0;
      const variables: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
      for (const [name, value] of Object.entries(input.scenario.inputs)) {
        // Environment values may carry a Host-only secret reference. Resolve it
        // before interpolation; never copy secret material into execution events.
        variables[name] = isSecret(value) ? await this.options.resolveSecret(value.$secret, input) : value;
      }
      for (let index = 0; index < requests.length; index += 1) {
        if (controller.signal.aborted) throw controller.signal.reason ?? new Error('Execution cancelled');
        const request = requests[index];
        const stepStartedAt = new Date().toISOString();
        const stepStarted = Date.now();
        // noUncheckedIndexedAccess: keep the loop safe even if the input array is sparse.
        if (!request) throw new Error(`API request at index ${index} is missing`);
        const headers: Record<string, string> = Object.create(null) as Record<string, string>;
        for (const [name, value] of Object.entries(request.headers ?? {})) {
          headers[name] = isSecret(value) ? await this.options.resolveSecret(value.$secret, input) : interpolateTemplate(value, variables);
        }
        const url = interpolateTemplate(request.url, variables);
        const body = request.body === undefined ? undefined : interpolateTemplate(request.body, variables);
        yield event('log', { level: 'info', message: `Request ${index + 1}/${requests.length}: ${request.method.toUpperCase()} ${new URL(url).origin}`, data: { requestId: request.id, stepId: request.stepId ?? request.id } });
        const replayRequest: ReplayRequest = {
          id: request.id,
          method: request.method,
          url,
          headers,
          ...(body !== undefined ? { body } : {}),
          ...(request.expectedStatus !== undefined ? { expectedStatus: request.expectedStatus } : {}),
        };
        let response: Awaited<ReturnType<typeof replayHttpRequest>>;
        let evaluation: ReturnType<typeof evaluateApiResponse>;
        let failureKind: 'transport' | 'extraction' = 'transport';
        try {
          response = await replayHttpRequest(replayRequest, policy, controller.signal);
          failureKind = 'extraction';
          evaluation = evaluateApiResponse(response, request.assertions, request.extract);
        } catch (error) {
          if (controller.signal.aborted) throw error;
          const detail = error instanceof Error ? error.message : String(error);
          executed += 1;
          failed += 1;
          yield event('error', {
            level: 'error',
            message: `Step ${index + 1} (${request.id}) failed: ${detail}`,
            data: { requestId: request.id, stepId: request.stepId ?? request.id, stepIndex: index, passed: false, failureKind, startedAt: stepStartedAt, completedAt: new Date().toISOString(), durationMs: Math.max(0, Date.now() - stepStarted) },
          });
          yield event('progress', { progress: { current: executed, total: requests.length, label: 'API requests' } });
          break;
        }
        const stepPassed = response.passed && evaluation.assertions.every((item) => item.passed);
        executed += 1;
        if (stepPassed) {
          passed += 1;
          Object.assign(variables, evaluation.extracted);
        } else {
          failed += 1;
        }
        yield event('assertion', { message: `HTTP ${response.status} ${response.statusText}`, data: { requestId: request.id, stepId: request.stepId ?? request.id, stepIndex: index, passed: stepPassed, failureKind: stepPassed ? undefined : response.passed ? 'assertion' : 'http-status', startedAt: stepStartedAt, completedAt: new Date().toISOString(), durationMs: Math.max(0, Date.now() - stepStarted), transportDurationMs: response.durationMs, expectedStatus: request.expectedStatus, actualStatus: response.status, responseHeaders: response.headers, responseBody: response.bodyText, assertions: evaluation.assertions, extractedVariableNames: Object.keys(evaluation.extracted) } });
        yield event('progress', { progress: { current: executed, total: requests.length, label: 'API requests' } });
        // A failed HTTP status or response assertion stops dependent and later steps.
        // Unexecuted steps are reported as skipped, not counted as failed.
        if (!stepPassed) break;
      }
      const skipped = requests.length - executed;
      const allPassed = failed === 0 && executed === requests.length;
      yield event('finished', { status: allPassed ? 'passed' : 'failed', message: `${passed}/${requests.length} API requests passed (${skipped} skipped)`, data: { total: requests.length, passed, failed, skipped, executed, skippedStepIds: requests.slice(executed).map((step, offset) => ({ stepId: step?.stepId ?? step?.id ?? `step-${executed + offset + 1}`, requestId: step?.id, stepIndex: executed + offset })) } });
    } catch (error) {
      const cancelled = controller.signal.aborted;
      yield event(cancelled ? 'finished' : 'error', { status: cancelled ? 'cancelled' : 'error', level: 'error', message: error instanceof Error ? error.message : String(error) });
    } finally {
      signal.removeEventListener('abort', onAbort);
      this.controllers.delete(input.executionId);
    }
  }

  cancel(executionId: string): Promise<void> {
    this.controllers.get(executionId)?.abort(new Error('Cancelled by user'));
    return Promise.resolve();
  }

  collectArtifacts(): Promise<[]> { return Promise.resolve([]); }
}
