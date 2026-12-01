/** Shared, engine-neutral domain vocabulary for AI Test Studio. */
export type ISODateTime = string;
export type EntityId = string;
export type ScenarioType = 'ui' | 'api' | 'performance' | 'mixed';
export type ReviewStatus = 'draft' | 'in_review' | 'approved' | 'rejected';
export type ExecutionStatus = 'queued' | 'preparing' | 'running' | 'passed' | 'failed' | 'cancelled' | 'error' | 'timed_out';
export type StepKind = 'navigate' | 'click' | 'fill' | 'select' | 'wait' | 'http_request' | 'assert' | 'think' | 'custom';
export type AssertionOperator = 'equals' | 'not_equals' | 'contains' | 'not_contains' | 'matches' | 'greater_than' | 'less_than' | 'exists' | 'is_true' | 'is_false';

export interface SourceReference {
  sourceType: 'document' | 'url' | 'har' | 'openapi' | 'manual' | 'agent';
  sourceId?: EntityId;
  locator?: string;
  excerpt?: string;
}

export interface Requirement {
  id: EntityId;
  projectId: EntityId;
  key: string;
  title: string;
  description: string;
  priority: 'low' | 'medium' | 'high' | 'critical';
  status: 'identified' | 'analysed' | 'covered' | 'deferred';
  acceptanceCriteria: string[];
  sourceRefs: SourceReference[];
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

export interface ScenarioStep {
  id: EntityId;
  kind: StepKind;
  title: string;
  instruction?: string;
  target?: string;
  input?: unknown;
  timeoutMs?: number;
  metadata?: Record<string, unknown>;
}

export interface TestAssertion {
  id: EntityId;
  subject: string;
  operator: AssertionOperator;
  expected?: unknown;
  message?: string;
}

export interface TestScenario {
  id: EntityId;
  projectId: EntityId;
  requirementIds: EntityId[];
  title: string;
  description: string;
  scenarioType: ScenarioType;
  tags: string[];
  preconditions: string[];
  steps: ScenarioStep[];
  inputs: Record<string, unknown>;
  assertions: TestAssertion[];
  testDataRefs: EntityId[];
  environmentRef?: EntityId;
  executorRef?: string;
  assetRefs: EntityId[];
  version: number;
  reviewStatus: ReviewStatus;
  sourceRefs: SourceReference[];
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

export interface TestProject {
  id: EntityId;
  name: string;
  description?: string;
  workspacePath?: string;
  defaultEnvironmentRef?: EntityId;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

export interface TestEnvironment {
  id: EntityId;
  projectId: EntityId;
  name: string;
  variables: Record<string, string | SecretReference>;
  baseUrl?: string;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

/** A reference only. Secret material must never be stored in domain records. */
export interface SecretReference {
  $secret: string;
}

export interface TestAsset {
  id: EntityId;
  projectId: EntityId;
  kind: 'playwright' | 'har' | 'openapi' | 'curl' | 'k6' | 'jmeter' | 'attachment' | 'trace' | 'other';
  name: string;
  relativePath: string;
  mediaType?: string;
  checksum?: string;
  scenarioIds: EntityId[];
  createdAt: ISODateTime;
}

export interface ArtifactRef {
  id: EntityId;
  executionId: EntityId;
  kind: 'log' | 'screenshot' | 'video' | 'trace' | 'junit' | 'html_report' | 'json' | 'script' | 'other';
  relativePath: string;
  mediaType?: string;
  sizeBytes?: number;
  checksum?: string;
}

export interface ExecutionSummary {
  total: number;
  passed: number;
  failed: number;
  skipped: number;
  errors: number;
}

export interface TestExecution {
  id: EntityId;
  projectId: EntityId;
  scenarioId: EntityId;
  scenarioVersion: number;
  executorId: string;
  executorVersion: string;
  status: ExecutionStatus;
  environmentRef?: EntityId;
  queuedAt: ISODateTime;
  startedAt?: ISODateTime;
  finishedAt?: ISODateTime;
  durationMs?: number;
  summary?: ExecutionSummary;
  artifactRefs: EntityId[];
  error?: { code: string; message: string };
}

export interface RequirementCoverage {
  requirementId: EntityId;
  linkedScenarioIds: EntityId[];
  /** Null until coverage is derived from verified execution/evidence. */
  coverageRatio: number | null;
  evidenceExecutionIds: EntityId[];
}
