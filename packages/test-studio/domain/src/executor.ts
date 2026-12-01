import type { ArtifactRef, EntityId, ExecutionStatus, ScenarioType, TestScenario } from './model.js';

export interface ExecutorCapability {
  scenarioTypes: ScenarioType[];
  features: string[];
  platforms?: Array<'darwin' | 'win32' | 'linux'>;
}

export interface ExecutorDescriptor {
  id: string;
  name: string;
  version: string;
  description?: string;
  capability: ExecutorCapability;
}

export interface ValidationIssue {
  code: string;
  message: string;
  path?: string;
  severity: 'error' | 'warning';
}

export interface ValidationResult {
  valid: boolean;
  issues: ValidationIssue[];
}

export interface ExecutionInput {
  executionId: EntityId;
  projectId: EntityId;
  scenario: TestScenario;
  workspaceRoot: string;
  environment: Record<string, string | { $secret: string }>;
  options: Record<string, unknown>;
}

export interface PreparedExecution {
  executionId: EntityId;
  executorId: string;
  executorVersion: string;
  workingDirectory: string;
  opaque: unknown;
}

export interface ExecutionEvent {
  executionId: EntityId;
  sequence: number;
  timestamp: string;
  type: 'status' | 'log' | 'progress' | 'assertion' | 'metric' | 'artifact' | 'error' | 'finished';
  status?: ExecutionStatus;
  message?: string;
  level?: 'debug' | 'info' | 'warn' | 'error';
  progress?: { current: number; total?: number; label?: string };
  data?: Record<string, unknown>;
  artifact?: ArtifactRef;
}

/**
 * Contract for pluggable test engines. Implementations must not invoke a shell
 * through string concatenation; host adapters own process, path and secret policy.
 */
export interface TestExecutor {
  readonly descriptor: ExecutorDescriptor;
  validate(input: ExecutionInput): Promise<ValidationResult>;
  prepare(input: ExecutionInput, signal: AbortSignal): Promise<PreparedExecution>;
  execute(prepared: PreparedExecution, signal: AbortSignal): AsyncIterable<ExecutionEvent>;
  cancel(executionId: EntityId): Promise<void>;
  collectArtifacts(executionId: EntityId): Promise<ArtifactRef[]>;
}

export interface ExecutorRegistry {
  register(executor: TestExecutor): void;
  unregister(executorId: string): void;
  get(executorId: string): TestExecutor | undefined;
  list(): ExecutorDescriptor[];
}
