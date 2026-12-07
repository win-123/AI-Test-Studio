export type PerformanceEngine = 'k6' | 'jmeter';
export type PerformanceAssertionOperator = 'less_than' | 'greater_than' | 'equals';

export interface PerformanceThreshold {
  metric: 'http_req_duration' | 'http_req_failed' | 'http_reqs';
  /** k6 threshold expression, for example p(95)<500 or rate<0.01. */
  expression: string;
}

export interface PerformanceRequest {
  id: string;
  name: string;
  method: string;
  url: string;
  headers?: Record<string, string | { $secret: string }>;
  body?: string;
  expectedStatus?: number;
  timeoutMs?: number;
}

export interface PerformanceScenario {
  id: string;
  name: string;
  baseUrl?: string;
  requests: PerformanceRequest[];
  load: {
    virtualUsers: number;
    duration: string;
    rampUp?: string;
    stages?: Array<{ duration: string; target: number }>;
  };
  thresholds?: PerformanceThreshold[];
  tags?: Record<string, string>;
}

export interface ScriptGenerationResult {
  engine: PerformanceEngine;
  fileName: string;
  mediaType: string;
  content: string;
  warnings: string[];
}

export interface PerformanceValidationIssue {
  code: string;
  message: string;
  path?: string;
  severity: 'error' | 'warning';
}
