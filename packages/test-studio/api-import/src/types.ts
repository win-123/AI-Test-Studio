export interface ApiHeader {
  name: string;
  value: string;
  redacted?: boolean;
}

export interface ApiQueryParameter {
  name: string;
  value: string;
  redacted?: boolean;
}

export interface ApiRequestBody {
  mimeType: string;
  text?: string;
  params?: Array<{ name: string; value: string; redacted?: boolean }>;
  redacted: boolean;
}

export interface ApiRequestCase {
  id: string;
  name: string;
  method: string;
  url: string;
  headers: ApiHeader[];
  query: ApiQueryParameter[];
  body?: ApiRequestBody;
  expectedResponse?: { status: number; mimeType?: string };
  source: { format: 'har'; entryIndex: number; startedDateTime?: string } | { format: 'openapi'; path: string; method: string; operationId?: string };
  reviewRequired: boolean;
  warnings: string[];
}

export interface HarImportIssue {
  entryIndex: number;
  code: string;
  message: string;
}

export interface HarImportResult {
  requests: ApiRequestCase[];
  issues: HarImportIssue[];
  summary: { totalEntries: number; imported: number; skipped: number; redactedValues: number };
}

export interface HarImportOptions {
  redactSensitive?: boolean;
  includeResponseExpectation?: boolean;
}
