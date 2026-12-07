import { describe, expect, it } from 'vitest';
import { linkApiCasesToSpringJavaCoverage } from '../src/api-java-coverage-link.js';
import type { JavaFrameworkAnalysis, JavaFrameworkEndpoint } from '../src/java-framework-analysis.js';
import type { JavaCoverageReport } from '../src/types.js';

function endpoint(overrides: Partial<JavaFrameworkEndpoint> = {}): JavaFrameworkEndpoint {
  return {
    id: 'sample/PaymentController#create(Ljava/lang/String;)V /api/payments/{id}',
    controllerClass: 'sample/PaymentController',
    methodName: 'getPayment',
    methodDescriptor: '(Ljava/lang/String;)V',
    httpMethods: ['GET'],
    path: '/api/payments/{id}',
    mappingAnnotation: 'Lorg/springframework/web/bind/annotation/GetMapping;',
    sourceLine: 24,
    reachableMethodIds: [
      'sample/PaymentController#getPayment(Ljava/lang/String;)V',
      'sample/PaymentService#find(Ljava/lang/String;)V',
    ],
    downstreamComponents: ['sample/PaymentService'],
    unresolvedCalls: [],
    ...overrides,
  };
}

function framework(endpoints: JavaFrameworkEndpoint[]): JavaFrameworkAnalysis {
  return { components: [], endpoints, diagnostics: [] };
}

function coverageReport(): JavaCoverageReport {
  return {
    reportName: 'payments',
    packages: [{
      name: 'sample',
      classes: [{
        name: 'sample/PaymentService',
        sourceFile: 'PaymentService.java',
        methods: [{
          name: 'find',
          descriptor: '(Ljava/lang/String;)V',
          firstLine: 41,
          counters: [{ type: 'METHOD', missed: 1, covered: 0, total: 1, percentage: 0 }],
        }],
        lines: [],
        counters: [],
      }],
      sourceFiles: [],
      counters: [],
    }],
    counters: [],
    totals: {
      classes: null, methods: null, lines: null, branches: null, instructions: null, complexity: null,
    },
    uncovered: {
      classes: [],
      methods: [{
        className: 'sample/PaymentService',
        methodName: 'find',
        descriptor: '(Ljava/lang/String;)V',
      }],
      lines: [],
      branches: [],
    },
  };
}

describe('linkApiCasesToSpringJavaCoverage', () => {
  it('links a unique HTTP method and Spring path template to downstream JaCoCo gaps', () => {
    const [link] = linkApiCasesToSpringJavaCoverage([{
      id: 'case-get-payment',
      name: 'Get payment',
      method: 'get',
      url: 'https://payments.example.test/api/payments/42?expand=items',
    }], framework([endpoint()]), coverageReport());

    expect(link).toMatchObject({
      caseId: 'case-get-payment',
      method: 'GET',
      path: '/api/payments/42',
      status: 'matched',
      endpointIds: [endpoint().id],
      downstreamComponents: ['sample/PaymentService'],
      coverage: {
        status: 'has_uncovered',
        reportedMethodCount: 1,
        uncoveredMethods: [{
          className: 'sample/PaymentService',
          methodName: 'find',
          descriptor: '(Ljava/lang/String;)V',
        }],
      },
    });
  });

  it('does not label a partial JaCoCo report as complete coverage', () => {
    const report = coverageReport();
    report.packages[0]!.classes[0]!.methods[0]!.counters = [{
      type: 'METHOD', missed: 0, covered: 1, total: 1, percentage: 100,
    }];
    report.uncovered.methods = [];
    const [link] = linkApiCasesToSpringJavaCoverage([{
      id: 'case-partial-report', method: 'GET', url: '/api/payments/42',
    }], framework([endpoint()]), report);

    expect(link?.coverage).toMatchObject({
      status: 'partially_reported',
      reportedMethodCount: 1,
      reachableMethodCount: 2,
      uncoveredMethods: [],
    });
  });

  it('does not link an HTTP method mismatch as a code path', () => {
    const [link] = linkApiCasesToSpringJavaCoverage([{
      id: 'case-post-payment', method: 'POST', url: 'https://payments.example.test/api/payments/42',
    }], framework([endpoint()]), coverageReport());

    expect(link?.status).toBe('unmatched');
    expect(link?.endpointIds).toEqual([]);
    expect(link?.coverage.status).toBe('not_linked');
    expect(link?.diagnostics[0]).toContain('HTTP method');
  });

  it('keeps mappings with unspecified HTTP methods unresolved', () => {
    const [link] = linkApiCasesToSpringJavaCoverage([{
      id: 'case-any-method', method: 'GET', url: '/api/payments/42',
    }], framework([endpoint({ httpMethods: [] })]), coverageReport());

    expect(link?.status).toBe('method_unknown');
    expect(link?.endpointIds).toEqual([]);
    expect(link?.coverage.status).toBe('not_linked');
  });

  it('reports overlapping endpoint candidates as ambiguous', () => {
    const [link] = linkApiCasesToSpringJavaCoverage([{
      id: 'case-ambiguous', method: 'GET', url: '/api/payments/42',
    }], framework([
      endpoint(),
      endpoint({ id: 'sample/OtherController#get(Ljava/lang/String;)V /api/payments/{id}', controllerClass: 'sample/OtherController' }),
    ]), coverageReport());

    expect(link?.status).toBe('ambiguous');
    expect(link?.candidateEndpointIds).toHaveLength(2);
    expect(link?.coverage.status).toBe('not_linked');
  });

  it('keeps a declared route ambiguous when an overlapping mapping has no declared method', () => {
    const [link] = linkApiCasesToSpringJavaCoverage([{
      id: 'case-overlap-unknown', method: 'GET', url: '/api/payments/42',
    }], framework([
      endpoint(),
      endpoint({
        id: 'sample/LegacyController#route()V /api/payments/{id}',
        controllerClass: 'sample/LegacyController',
        httpMethods: [],
      }),
    ]));

    expect(link?.status).toBe('ambiguous');
    expect(link?.endpointIds).toEqual([]);
    expect(link?.candidateEndpointIds).toHaveLength(2);
    expect(link?.coverage.status).toBe('not_linked');
  });

  it('rejects malformed URLs and credential-bearing URLs', () => {
    const links = linkApiCasesToSpringJavaCoverage([
      { id: 'bad-url', method: 'GET', url: 'http://[' },
      { id: 'credentials', method: 'GET', url: 'https://user:pass@example.test/api/payments/42' },
      { id: 'unsupported-scheme', method: 'GET', url: 'ftp://example.test/api/payments/42' },
    ], framework([endpoint()]), coverageReport());

    expect(links.map(link => link.status)).toEqual(['unmatched', 'unmatched', 'unmatched']);
    expect(links.every(link => link.path === null)).toBe(true);
  });

  it('supports Spring ** path segments without treating query strings as path data', () => {
    const [link] = linkApiCasesToSpringJavaCoverage([{
      id: 'case-wildcard', method: 'GET', url: '/api/payments/archive/2026/12?sort=desc',
    }], framework([endpoint({ path: '/api/**', id: 'wildcard-endpoint' })]));

    expect(link?.status).toBe('matched');
    expect(link?.path).toBe('/api/payments/archive/2026/12');
  });
});
