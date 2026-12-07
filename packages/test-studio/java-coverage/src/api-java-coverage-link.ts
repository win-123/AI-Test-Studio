import type { JavaFrameworkAnalysis, JavaFrameworkEndpoint } from './java-framework-analysis.js';
import type { JavaCoverageReport } from './types.js';

export interface ApiJavaCoverageTestCase {
  id: string;
  name?: string;
  method: string;
  url: string;
}

export type ApiEndpointMatchStatus = 'matched' | 'ambiguous' | 'method_unknown' | 'unmatched';
export type ApiCodeCoverageStatus = 'has_uncovered' | 'covered_in_report' | 'partially_reported' | 'not_reported' | 'not_linked';

export interface ApiJavaCoverageLink {
  caseId: string;
  caseName: string | null;
  method: string;
  path: string | null;
  status: ApiEndpointMatchStatus;
  endpointIds: string[];
  candidateEndpointIds: string[];
  reachableMethodIds: string[];
  downstreamComponents: string[];
  unresolvedCallCount: number;
  coverage: {
    status: ApiCodeCoverageStatus;
    reportedMethodCount: number;
    reachableMethodCount: number;
    uncoveredMethods: Array<{ className: string; methodName: string; descriptor: string }>;
  };
  diagnostics: string[];
}

interface ParsedRequestTarget {
  method: string;
  path: string;
}

function parseRequestTarget(testCase: ApiJavaCoverageTestCase): ParsedRequestTarget | null {
  const method = testCase.method.trim().toUpperCase();
  if (!/^[A-Z!#$%&'*+.^_\`|~-]+$/.test(method)) return null;
  try {
    const absoluteScheme = /^[A-Za-z][A-Za-z0-9+.-]*:/.test(testCase.url);
    const url = new URL(testCase.url, 'http://ai-test-studio.invalid');
    if (absoluteScheme && url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (url.username || url.password) return null;
    const path = url.pathname || '/';
    return { method, path: path.startsWith('/') ? path : '/' + path };
  } catch {
    return null;
  }
}

function splitPath(path: string): string[] {
  return path.split('/').filter(Boolean);
}

function segmentMatches(template: string, actual: string): boolean {
  if (template === '*') return true;
  if (/^\{[^{}]+\}$/.test(template)) return true;
  return template === actual;
}

/** Matches common Spring single-segment placeholders and * / ** path segments. */
function matchesSpringPath(templatePath: string, requestPath: string): boolean {
  const template = splitPath(templatePath);
  const actual = splitPath(requestPath);
  const memo = new Map<string, boolean>();
  const visit = (i: number, j: number): boolean => {
    const key = i + ':' + j;
    const cached = memo.get(key);
    if (cached !== undefined) return cached;
    let result: boolean;
    if (i === template.length) {
      result = j === actual.length;
    } else if (template[i] === '**') {
      result = visit(i + 1, j) || (j < actual.length && visit(i, j + 1));
    } else {
      result = j < actual.length && segmentMatches(template[i]!, actual[j]!) && visit(i + 1, j + 1);
    }
    memo.set(key, result);
    return result;
  };
  return visit(0, 0);
}

function methodMatches(endpoint: JavaFrameworkEndpoint, method: string): boolean | null {
  if (endpoint.httpMethods.length === 0) return null;
  return endpoint.httpMethods.some(candidate => candidate.toUpperCase() === method);
}

function parseMethodIdentity(id: string): { className: string; methodName: string; descriptor: string } | null {
  const hash = id.indexOf('#');
  const open = id.indexOf('(', hash + 1);
  const close = id.indexOf(')', open + 1);
  if (hash <= 0 || open <= hash + 1 || close < 0) return null;
  return { className: id.slice(0, hash), methodName: id.slice(hash + 1, open), descriptor: id.slice(open) };
}

function coverageForMethods(
  methodIds: string[],
  report: JavaCoverageReport | undefined,
): ApiJavaCoverageLink['coverage'] {
  if (!methodIds.length) return { status: 'not_linked', reportedMethodCount: 0, reachableMethodCount: methodIds.length, uncoveredMethods: [] };
  if (!report) return { status: 'not_reported', reportedMethodCount: 0, reachableMethodCount: methodIds.length, uncoveredMethods: [] };

  const reported = new Set<string>();
  const classes = report.packages.flatMap(pkg => pkg.classes);
  for (const methodId of methodIds) {
    const identity = parseMethodIdentity(methodId);
    if (!identity) continue;
    const coverageClass = classes.find(cls => cls.name === identity.className);
    const coverageMethod = coverageClass?.methods.find(method =>
      method.name === identity.methodName && method.descriptor === identity.descriptor,
    );
    if (coverageMethod) reported.add(methodId);
  }

  const uncoveredMethods = report.uncovered.methods.filter(method =>
    methodIds.includes(method.className + '#' + method.methodName + method.descriptor),
  );
  return {
    status: uncoveredMethods.length ? 'has_uncovered'
      : reported.size === methodIds.length ? 'covered_in_report'
        : reported.size ? 'partially_reported' : 'not_reported',
    reportedMethodCount: reported.size,
    reachableMethodCount: methodIds.length,
    uncoveredMethods,
  };
}

/**
 * Links imported API cases to statically indexed Spring MVC endpoints and,
 * optionally, to JaCoCo method coverage. A link is definitive only when exactly
 * one endpoint matches both path and declared HTTP method. Unknown mapping
 * methods and overlapping routes are deliberately left unresolved.
 */
export function linkApiCasesToSpringJavaCoverage(
  testCases: ApiJavaCoverageTestCase[],
  framework: JavaFrameworkAnalysis,
  coverageReport?: JavaCoverageReport,
): ApiJavaCoverageLink[] {
  return testCases.map(testCase => {
    const target = parseRequestTarget(testCase);
    if (!target) {
      return {
        caseId: testCase.id,
        caseName: testCase.name ?? null,
        method: testCase.method.trim().toUpperCase(),
        path: null,
        status: 'unmatched',
        endpointIds: [],
        candidateEndpointIds: [],
        reachableMethodIds: [],
        downstreamComponents: [],
        unresolvedCallCount: 0,
        coverage: { status: 'not_linked', reportedMethodCount: 0, reachableMethodCount: 0, uncoveredMethods: [] },
        diagnostics: ['The API case URL or HTTP method is invalid.'],
      };
    }

    const pathCandidates = framework.endpoints.filter(endpoint =>
      matchesSpringPath(endpoint.path, target.path),
    );
    const exactMatches = pathCandidates.filter(endpoint => methodMatches(endpoint, target.method) === true);
    const unknownMethodCandidates = pathCandidates.filter(endpoint => methodMatches(endpoint, target.method) === null);
    const selected = exactMatches.length === 1 && unknownMethodCandidates.length === 0 ? exactMatches : [];
    const possibleMatches = exactMatches.length + unknownMethodCandidates.length;
    let status: ApiEndpointMatchStatus = 'unmatched';
    if (possibleMatches > 1) status = 'ambiguous';
    else if (exactMatches.length === 1) status = 'matched';
    else if (unknownMethodCandidates.length === 1) status = 'method_unknown';

    const endpoints = status === 'matched' ? selected : [];
    const reachableMethodIds = [...new Set(endpoints.flatMap(endpoint => endpoint.reachableMethodIds))];
    const downstreamComponents = [...new Set(endpoints.flatMap(endpoint => endpoint.downstreamComponents))];
    const diagnostics: string[] = [];
    if (status === 'ambiguous') diagnostics.push('More than one Spring endpoint matches this request; no code-coverage attribution was made.');
    if (status === 'method_unknown') diagnostics.push('The matching Spring mapping does not declare an HTTP method; no definitive endpoint link was made.');
    if (status === 'unmatched') {
      diagnostics.push(pathCandidates.length
        ? 'The request path matches a Spring mapping, but its declared HTTP method does not match.'
        : 'No Spring endpoint path matches this API case.');
    }
    if (status === 'matched' && endpoints[0]?.unresolvedCalls.length) {
      diagnostics.push('Some downstream calls are unresolved in the static bytecode graph.');
    }

    return {
      caseId: testCase.id,
      caseName: testCase.name ?? null,
      method: target.method,
      path: target.path,
      status,
      endpointIds: endpoints.map(endpoint => endpoint.id),
      candidateEndpointIds: [...new Set([...exactMatches, ...unknownMethodCandidates].map(endpoint => endpoint.id))],
      reachableMethodIds,
      downstreamComponents,
      unresolvedCallCount: endpoints.reduce((count, endpoint) => count + endpoint.unresolvedCalls.length, 0),
      coverage: coverageForMethods(reachableMethodIds, coverageReport),
      diagnostics,
    };
  });
}
