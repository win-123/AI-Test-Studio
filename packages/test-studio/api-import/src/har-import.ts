import type { ApiHeader, ApiQueryParameter, ApiRequestBody, ApiRequestCase, HarImportIssue, HarImportOptions, HarImportResult } from './types.js';

const SENSITIVE_NAME = /(?:authorization|proxy-authorization|cookie|set-cookie|api[-_]?key|access[-_]?token|refresh[-_]?token|client[-_]?secret|password|passwd|secret|session(?:id)?)/i;
const SENSITIVE_TEXT = /((?:access_token|refresh_token|api_key|client_secret|password|passwd|secret|token)\s*[=:]\s*)([^&\s,;]+)/ig;
const SENSITIVE_TEXT_TEST = /(?:access_token|refresh_token|api_key|client_secret|password|passwd|secret|token)\s*[=:]\s*[^&\s,;]+/i;

type UnknownRecord = Record<string, unknown>;
const record = (value: unknown): UnknownRecord | undefined => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as UnknownRecord : undefined;
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const string = (value: unknown): string => typeof value === 'string' ? value : '';
const number = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) ? value : undefined;

function redactValue(value: string, enabled: boolean): { value: string; redacted: boolean } {
  return enabled ? { value: value ? '[REDACTED]' : value, redacted: Boolean(value) } : { value, redacted: false };
}

function parseHeaders(value: unknown, redact: boolean): { values: ApiHeader[]; count: number } {
  let count = 0;
  const values = array(value).flatMap((item): ApiHeader[] => {
    const header = record(item);
    if (!header || typeof header.name !== 'string') return [];
    const name = header.name;
    const raw = string(header.value);
    const shouldRedact = redact && SENSITIVE_NAME.test(name);
    const result = shouldRedact ? redactValue(raw, true) : { value: raw, redacted: false };
    if (result.redacted) count += 1;
    return [{ name, value: result.value, ...(result.redacted ? { redacted: true } : {}) }];
  });
  return { values, count };
}

function parseQuery(value: unknown, redact: boolean): { values: ApiQueryParameter[]; count: number } {
  let count = 0;
  const values = array(value).flatMap((item): ApiQueryParameter[] => {
    const parameter = record(item);
    if (!parameter || typeof parameter.name !== 'string') return [];
    const name = parameter.name;
    const raw = string(parameter.value);
    const result = redact && SENSITIVE_NAME.test(name) ? redactValue(raw, true) : { value: raw, redacted: false };
    if (result.redacted) count += 1;
    return [{ name, value: result.value, ...(result.redacted ? { redacted: true } : {}) }];
  });
  return { values, count };
}

function redactJson(value: unknown): { value: unknown; count: number } {
  if (Array.isArray(value)) {
    let count = 0;
    const items = value.map((item) => { const result = redactJson(item); count += result.count; return result.value; });
    return { value: items, count };
  }
  const object = record(value);
  if (!object) return { value, count: 0 };
  let count = 0;
  const output: UnknownRecord = {};
  for (const [key, item] of Object.entries(object)) {
    if (SENSITIVE_NAME.test(key) && typeof item === 'string' && item.length > 0) {
      output[key] = '[REDACTED]';
      count += 1;
    } else {
      const result = redactJson(item);
      output[key] = result.value;
      count += result.count;
    }
  }
  return { value: output, count };
}

function parseBody(postData: unknown, redact: boolean): { body?: ApiRequestBody; count: number; warning?: string } {
  const data = record(postData);
  if (!data) return { count: 0 };
  const mimeType = string(data.mimeType) || 'application/octet-stream';
  const rawText = string(data.text);
  const params = array(data.params).flatMap((item) => {
    const parameter = record(item);
    if (!parameter || typeof parameter.name !== 'string') return [];
    const name = parameter.name;
    const value = string(parameter.value);
    const shouldRedact = redact && SENSITIVE_NAME.test(name) && value.length > 0;
    return [{ name, value: shouldRedact ? '[REDACTED]' : value, ...(shouldRedact ? { redacted: true } : {}) }];
  });
  const paramsRedacted = params.filter((item) => item.redacted).length;
  if (rawText && /json/i.test(mimeType)) {
    try {
      const parsed: unknown = JSON.parse(rawText);
      if (redact) {
        const result = redactJson(parsed);
        return { body: { mimeType, text: JSON.stringify(result.value), redacted: result.count > 0 }, count: result.count + paramsRedacted };
      }
      return { body: { mimeType, text: rawText, redacted: false }, count: paramsRedacted };
    } catch {
      return { body: { mimeType, text: redact ? rawText.replace(SENSITIVE_TEXT, '$1[REDACTED]') : rawText, redacted: redact && SENSITIVE_TEXT_TEST.test(rawText) }, count: paramsRedacted, warning: 'JSON request body could not be parsed; inspect it for sensitive values.' };
    }
  }
  const looksLikeForm = /application\/x-www-form-urlencoded/i.test(mimeType);
  if (rawText && looksLikeForm && redact) {
    const paramsFromText = new URLSearchParams(rawText);
    let changed = false;
    for (const key of paramsFromText.keys()) {
      if (SENSITIVE_NAME.test(key)) { paramsFromText.set(key, '[REDACTED]'); changed = true; }
    }
    return { body: { mimeType, text: paramsFromText.toString(), redacted: changed }, count: paramsRedacted + (changed ? 1 : 0) };
  }
  const suspicious = Boolean(rawText && redact && SENSITIVE_TEXT_TEST.test(rawText));
  return {
    body: { mimeType, ...(rawText ? { text: rawText } : {}), ...(params.length ? { params } : {}), redacted: paramsRedacted > 0 },
    count: paramsRedacted,
    ...(suspicious ? { warning: 'Unstructured request body may contain credentials; manual review is required.' } : {}),
  };
}

function safeUrl(rawUrl: string, redact: boolean): { url: string; count: number; warning?: string } {
  try {
    const parsed = new URL(rawUrl);
    let count = 0;
    if (redact) {
      for (const key of [...parsed.searchParams.keys()]) {
        if (SENSITIVE_NAME.test(key)) { parsed.searchParams.set(key, '[REDACTED]'); count += 1; }
      }
    }
    // URL credentials are never imported into the request asset.
    if (parsed.username || parsed.password) {
      parsed.username = '';
      parsed.password = '';
      count += 1;
    }
    return { url: parsed.toString(), count };
  } catch {
    return { url: rawUrl, count: 0, warning: 'Request URL is not an absolute URL; verify it before replay.' };
  }
}

export function importHar(input: unknown, options: HarImportOptions = {}): HarImportResult {
  const redact = options.redactSensitive !== false;
  const includeResponse = options.includeResponseExpectation !== false;
  const root = record(input);
  const log = record(root?.log);
  if (!log || !Array.isArray(log.entries)) {
    return { requests: [], issues: [{ entryIndex: -1, code: 'har.structure.invalid', message: 'Expected a HAR 1.2 object with log.entries array.' }], summary: { totalEntries: 0, imported: 0, skipped: 0, redactedValues: 0 } };
  }

  const requests: ApiRequestCase[] = [];
  const issues: HarImportIssue[] = [];
  let redactedValues = 0;
  const entries = log.entries;
  entries.forEach((rawEntry, entryIndex) => {
    const entry = record(rawEntry);
    const request = record(entry?.request);
    if (!request || typeof request.url !== 'string' || !request.url) {
      issues.push({ entryIndex, code: 'har.entry.request.invalid', message: 'Entry has no valid request URL and was skipped.' });
      return;
    }
    const warnings: string[] = [];
    const url = safeUrl(request.url, redact);
    if (url.warning) warnings.push(url.warning);
    const headers = parseHeaders(request.headers, redact);
    const query = parseQuery(request.queryString, redact);
    const parsedBody = parseBody(request.postData, redact);
    const entryRedactedValues = url.count + headers.count + query.count + parsedBody.count;
    redactedValues += entryRedactedValues;
    if (parsedBody.warning) warnings.push(parsedBody.warning);
    const response = record(entry?.response);
    const status = number(response?.status);
    const content = record(response?.content);
    const id = `har-${entryIndex + 1}`;
    requests.push({
      id,
      name: `${string(request.method).toUpperCase() || 'GET'} ${new URL(url.url, 'http://invalid.local').pathname}`,
      method: string(request.method).toUpperCase() || 'GET',
      url: url.url,
      headers: headers.values,
      query: query.values,
      ...(parsedBody.body ? { body: parsedBody.body } : {}),
      ...(includeResponse && status !== undefined ? { expectedResponse: { status, ...(typeof content?.mimeType === 'string' ? { mimeType: content.mimeType } : {}) } } : {}),
      source: { format: 'har', entryIndex, ...(typeof entry?.startedDateTime === 'string' ? { startedDateTime: entry.startedDateTime } : {}) },
      reviewRequired: warnings.length > 0 || entryRedactedValues > 0,
      warnings,
    });
  });
  return { requests, issues, summary: { totalEntries: entries.length, imported: requests.length, skipped: entries.length - requests.length, redactedValues } };
}
