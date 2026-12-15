import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { importJaCoCoXml } from '@ai-test-studio/java-coverage'
import { handleJavaCoverageRequest } from '../src/java-coverage-host.js'
import type { StoredJavaCoverageReport } from '../src/java-coverage-host.js'

const xml = `<?xml version="1.0" encoding="UTF-8"?>
<report name="payments-runtime">
  <package name="com/example">
    <class id="0123456789abcdef" name="com/example/PaymentService" sourcefilename="PaymentService.java">
      <method name="pay" desc="()V" line="12"><counter type="METHOD" missed="0" covered="1"/></method>
      <method name="refund" desc="()V" line="30"><counter type="METHOD" missed="1" covered="0"/></method>
      <counter type="CLASS" missed="0" covered="1"/>
    </class>
    <sourcefile name="PaymentService.java">
      <line nr="12" mi="0" ci="3" mb="0" cb="0"/>
      <line nr="30" mi="2" ci="0" mb="0" cb="0"/>
      <counter type="LINE" missed="1" covered="1"/>
    </sourcefile>
  </package>
  <counter type="LINE" missed="1" covered="1"/>
</report>`

function dependencies() {
  const saved: StoredJavaCoverageReport[] = []
  return {
    saved,
    deps: {
      getProject: (id: string) => id === 'payments' ? { id } : undefined,
      listReports: (id: string) => saved.filter(item => item.projectId === id),
      saveReport: async (record: StoredJavaCoverageReport) => { saved.push(record) },
    },
  }
}

function post(body: unknown): Request {
  return new Request('http://localhost/api/test-studio/projects/java-coverage', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

describe('Java JaCoCo project coverage route', () => {
  it('parses and durably associates imported runtime coverage with the selected project', async () => {
    const { saved, deps } = dependencies()
    const response = await handleJavaCoverageRequest(post({ projectId: 'payments', xml }), deps)
    const payload = await response.json() as { report: StoredJavaCoverageReport }

    expect(response.status).toBe(200)
    expect(payload.report.projectId).toBe('payments')
    expect(payload.report.reportName).toBe('payments-runtime')
    expect(payload.report.reportFingerprint).toBe(createHash('sha256').update(xml, 'utf8').digest('hex'))
    expect(payload.report.report.packages[0]?.classes[0]?.classId).toBe('0123456789abcdef')
    expect(payload.report.provenance).toEqual({
      format: 'jacoco-xml', buildIdentity: 'unverified', sourceIdentity: 'unverified',
    })
    expect(payload.report.report.totals.lines?.percentage).toBe(50)
    expect(payload.report.report.uncovered.methods).toEqual([{
      className: 'com/example/PaymentService', methodName: 'refund', descriptor: '()V',
    }])
    expect(saved).toHaveLength(1)

    const listed = await handleJavaCoverageRequest(
      new Request('http://localhost/api/test-studio/projects/java-coverage?projectId=payments'),
      deps,
    )
    expect((await listed.json() as { reports: StoredJavaCoverageReport[] }).reports).toHaveLength(1)
  })

  it('normalizes legacy stored reports without build metadata or class IDs', async () => {
    const { saved, deps } = dependencies()
    saved.push({
      id: 'legacy', projectId: 'payments', reportName: 'legacy-report', importedAt: '2026-01-01T00:00:00.000Z',
      report: { ...(importJaCoCoXml(xml)), packages: [
        { name: 'com/example', classes: [{ name: 'com/example/PaymentService', sourceFile: 'PaymentService.java', methods: [], lines: [], counters: [] }], sourceFiles: [], counters: [] },
      ] },
    } as unknown as StoredJavaCoverageReport)
    const response = await handleJavaCoverageRequest(
      new Request('http://localhost/api/test-studio/projects/java-coverage?projectId=payments'), deps,
    )
    const payload = await response.json() as { reports: Array<StoredJavaCoverageReport> }
    expect(response.status).toBe(200)
    expect(payload.reports[0]?.reportFingerprint).toBeNull()
    expect(payload.reports[0]?.provenance).toEqual({
      format: 'jacoco-xml', buildIdentity: 'unverified', sourceIdentity: 'unverified',
    })
    expect(payload.reports[0]?.report.packages[0]?.classes[0]?.classId).toBeNull()
  })

  it('rejects reports for unknown projects without persisting them', async () => {
    const { saved, deps } = dependencies()
    const response = await handleJavaCoverageRequest(post({ projectId: 'missing', xml }), deps)
    expect(response.status).toBe(404)
    expect(saved).toHaveLength(0)
  })

  it('rejects unsafe or malformed XML without persisting a coverage result', async () => {
    const { saved, deps } = dependencies()
    const response = await handleJavaCoverageRequest(
      post({ projectId: 'payments', xml: '<!DOCTYPE report [<!ENTITY x "y">]><report/>' }),
      deps,
    )
    expect(response.status).toBe(422)
    expect(saved).toHaveLength(0)
  })

  it('enforces the request byte limit while streaming when Content-Length is absent', async () => {
    const { saved, deps } = dependencies()
    let cancelled = false
    const oversized = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(12 * 1024 * 1024))
        controller.enqueue(new Uint8Array(10 * 1024 * 1024 + 1))
      },
      cancel() { cancelled = true },
    })
    const request = new Request('http://localhost/api/test-studio/projects/java-coverage', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: oversized,
      duplex: 'half',
    } as RequestInit & { duplex: 'half' })
    const response = await handleJavaCoverageRequest(request, deps)
    expect(response.status).toBe(413)
    expect(cancelled).toBe(true)
    expect(saved).toHaveLength(0)
  })

  it('accepts a valid numeric Content-Length header', async () => {
    const { saved, deps } = dependencies()
    const body = JSON.stringify({ projectId: 'payments', xml })
    const request = new Request('http://localhost/api/test-studio/projects/java-coverage', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': String(new TextEncoder().encode(body).byteLength) },
      body,
    })
    const response = await handleJavaCoverageRequest(request, deps)
    expect(response.status).toBe(200)
    expect(saved).toHaveLength(1)
  })

  it('rejects a non-numeric Content-Length header as a client error', async () => {
    const { saved, deps } = dependencies()
    const body = JSON.stringify({ projectId: 'payments', xml })
    const request = new Request('http://localhost/api/test-studio/projects/java-coverage', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': 'invalid' },
      body,
    })
    const response = await handleJavaCoverageRequest(request, deps)
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'Invalid Content-Length header.' })
    expect(saved).toHaveLength(0)
  })

  it('rejects unsupported HTTP methods without parsing or persisting a report', async () => {
    const { saved, deps } = dependencies()
    const response = await handleJavaCoverageRequest(new Request(
      'http://localhost/api/test-studio/projects/java-coverage',
      { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectId: 'payments', xml }) },
    ), deps)
    expect(response.status).toBe(405)
    expect(response.headers.get('allow')).toBe('GET, POST')
    expect(saved).toHaveLength(0)
  })

  it('requires a project id when listing reports', async () => {
    const { deps } = dependencies()
    const response = await handleJavaCoverageRequest(
      new Request('http://localhost/api/test-studio/projects/java-coverage'),
      deps,
    )
    expect(response.status).toBe(404)
  })
})
