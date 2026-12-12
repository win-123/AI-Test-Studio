export interface ReplayRequest {
  id: string;
  method: string;
  url: string;
  headers?: Record<string, string>;
  body?: string;
  expectedStatus?: number;
}

export interface ReplayPolicy {
  /** Exact origins, including scheme and port, approved by the user. */
  allowedOrigins: string[];
  /** HTTP is disabled unless the Host policy explicitly opts in. */
  allowHttp?: boolean;
  timeoutMs?: number;
  maxResponseBytes?: number;
  maxRedirects?: number;
}

export interface ReplayResponse {
  requestId: string;
  url: string;
  status: number;
  statusText: string;
  headers: Record<string, string>;
  bodyText: string;
  durationMs: number;
  passed: boolean;
  assertion?: { expected: number; actual: number; passed: boolean };
}

export class ReplayPolicyError extends Error {
  readonly code = 'REPLAY_POLICY_REJECTED';
}

export interface ApiResponseAssertion {
  id: string;
  source: 'status' | 'header' | 'json';
  /** Header name or a restricted JSON path such as $.data.id. */
  path?: string;
  operator: 'equals' | 'not_equals' | 'contains' | 'exists' | 'greater_than' | 'less_than' | 'matches';
  expected?: unknown;
  message?: string;
}

export interface ApiVariableExtraction {
  name: string;
  /** Restricted JSON path such as $.data.token. */
  path: string;
}

export interface ApiReplayStep {
  /** Stable identity of this workflow occurrence; id remains the referenced request asset ID. */
  stepId?: string;
  id: string;
  method: string;
  url: string;
  headers?: Record<string, string | { $secret: string }>;
  body?: string;
  expectedStatus?: number;
  assertions?: ApiResponseAssertion[];
  extract?: ApiVariableExtraction[];
}
