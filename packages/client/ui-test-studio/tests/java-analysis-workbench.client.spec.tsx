// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { TestStudioPage } from '../src/client/TestStudioPage.tsx'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

it('authorizes a Desktop workspace and displays Java call-site source locations from the Host result', async () => {
  const project = { id: 'payments', name: 'Payments', workspacePath: '/work/payments' }
  let scenarioSaveCount = 0
  const whiteBoxSourceRef = { sourceType: 'agent', sourceId: 'coverage-1', locator: 'com.example.PaymentService.refund · java-gap:refund', excerpt: 'JaCoCo METHOD counter: missed 1, covered 0, total 1' }
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input)
    if (url === '/api/test-studio/state') return jsonResponse({ projects: [] })
    if (url === '/api/test-studio/projects') return jsonResponse({ projects: [project] })
    if (url === '/api/test-studio/assets?projectId=payments') return jsonResponse({ requirements: [], scenarios: [{
      id: 'scenario-java-gap-1', projectId: 'payments', requirementIds: [], title: 'com.example.PaymentService.refund',
      description: 'Java white-box gap', scenarioType: 'mixed', version: 1, reviewStatus: 'draft',
      steps: [{ id: 'gap-1', kind: 'custom', title: '补充退款路径验证' }], assertions: [], sourceRefs: [whiteBoxSourceRef],
    }] })
    if (url === '/api/test-studio/projects/java-coverage?projectId=payments') return jsonResponse({ reports: [] })
    if (url === '/api/test-studio/projects/java-coverage') {
      expect(init?.method).toBe('POST')
      const body = JSON.parse(String(init?.body)) as { projectId: string; xml: string }
      expect(body.projectId).toBe('payments')
      expect(body.xml).toContain('<report name="payments-runtime">')
      return jsonResponse({ report: {
        id: 'coverage-1', projectId: 'payments', reportName: 'payments-runtime',
        importedAt: '2026-12-11T00:00:00.000Z',
        report: {
          totals: {
            lines: { missed: 1, covered: 1, total: 2, percentage: 50 },
            branches: { missed: 0, covered: 0, total: 0, percentage: null },
            instructions: { missed: 2, covered: 3, total: 5, percentage: 60 },
            methods: { missed: 1, covered: 1, total: 2, percentage: 50 },
            classes: { missed: 0, covered: 1, total: 1, percentage: 100 },
          },
          packages: [{
            name: 'com/example',
            classes: [{
              name: 'com/example/PaymentService', sourceFile: 'PaymentService.java',
              methods: [
                { name: 'refund', descriptor: '()V', firstLine: 30, counters: [{ type: 'METHOD', missed: 1, covered: 0, total: 1, percentage: 0 }] },
                { name: 'process', descriptor: '(Lcom/example/Unknown;)V', firstLine: 36, counters: [{ type: 'METHOD', missed: 1, covered: 0, total: 1, percentage: 0 }] },
                { name: 'missing', descriptor: '()V', firstLine: 50, counters: [{ type: 'METHOD', missed: 1, covered: 0, total: 1, percentage: 0 }] },
              ],
            }],
          }],
          uncovered: {
            methods: [{ className: 'com/example/PaymentService', methodName: 'refund', descriptor: '()V' }],
            lines: [{ className: 'com/example/PaymentService', sourceFile: 'PaymentService.java', line: 30 }],
            branches: [],
          },
        },
      } })
    }
    if (url === '/api/test-studio/projects/workspace') {
      expect(init?.method).toBe('POST')
      expect(JSON.parse(String(init?.body))).toEqual({ projectId: 'payments', workspacePath: '/work/payments' })
      return jsonResponse({ project })
    }
    if (url === '/api/test-studio/scenarios') {
      expect(init?.method).toBe('POST')
      const body = JSON.parse(String(init?.body)) as { id?: string; projectId: string; title: string; scenarioType: string; reviewStatus?: string; steps: Array<{ kind: string; instruction: string }>; assertions: Array<{ id: string; subject: string; operator: string; expected?: unknown }>; sourceRefs: Array<{ sourceType: string; sourceId: string; excerpt: string }> }
      expect(body.projectId).toBe('payments')
      scenarioSaveCount += 1
      if (scenarioSaveCount === 1) expect(body.title).toContain('com.example.PaymentService.refund')
      else {
        expect(body.id).toBe('scenario-java-gap-1')
        expect(body.sourceRefs).toEqual([whiteBoxSourceRef])
        expect(body.assertions).toEqual([{ id: 'assert-refund-status', subject: 'response.status', operator: 'equals', expected: 200 }])
      }
      expect(body.scenarioType).toBe('mixed')
      expect(body.steps.length).toBeGreaterThan(0)
      expect(body.steps.every(step => step.kind === 'custom')).toBe(true)
      if (scenarioSaveCount === 1) expect(body.assertions).toEqual([])
      if (scenarioSaveCount === 1) {
        expect(body.sourceRefs[0]).toMatchObject({ sourceType: 'agent', sourceId: 'coverage-1' })
        expect(body.sourceRefs[0]?.excerpt).toContain('JaCoCo METHOD counter')
      }
      return jsonResponse({ scenario: {
        id: 'scenario-java-gap-1', projectId: 'payments', requirementIds: [], title: body.title,
        description: 'Java white-box gap', scenarioType: 'mixed', version: scenarioSaveCount + 1,
        reviewStatus: 'draft', steps: body.steps, assertions: body.assertions, sourceRefs: body.sourceRefs,
      } })
    }
    if (url === '/api/test-studio/scenarios/restore') {
      const body = JSON.parse(String(init?.body)) as { id: string; projectId: string; expectedVersion: number; targetVersion: number }
      expect(body).toEqual({ id: 'scenario-java-gap-1', projectId: 'payments', expectedVersion: 4, targetVersion: 3 })
      return jsonResponse({ scenario: { id: body.id, projectId: body.projectId, title: 'com.example.PaymentService.refund', version: 5, reviewStatus: 'draft', steps: [{ id: 'gap-1', title: '补充退款路径验证' }], assertions: [{ id: 'assert-refund-status', subject: 'response.status', operator: 'equals', expected: 200 }], sourceRefs: [whiteBoxSourceRef] } })
    }
    if (url.startsWith('/api/test-studio/scenarios/history?')) return jsonResponse({ history: [{
      id: 'history-v3', projectId: 'payments', scenarioId: 'scenario-java-gap-1', version: 3,
      action: 'updated', changedAt: '2026-12-11T09:00:00.000Z',
      snapshot: { title: 'com.example.PaymentService.refund', reviewStatus: 'draft', steps: [{ id: 'gap-1', title: '补充退款路径验证' }], assertions: [{ id: 'assert-refund-status', subject: 'response.status', operator: 'equals', expected: 200 }], sourceRefs: [whiteBoxSourceRef] },
    }] })
    if (url === '/api/test-studio/scenarios/review') {
      const body = JSON.parse(String(init?.body)) as { id: string; expectedVersion: number; reviewStatus: string }
      expect(body).toEqual({ id: 'scenario-java-gap-1', expectedVersion: 3, reviewStatus: 'in_review' })
      return jsonResponse({ scenario: { id: body.id, projectId: 'payments', title: 'com.example.PaymentService.refund', reviewStatus: 'in_review', version: 4, steps: [{ id: 'gap-1', title: '补充退款路径验证' }], assertions: [{ id: 'assert-refund-status', subject: 'response.status', operator: 'equals', expected: 200 }], sourceRefs: [whiteBoxSourceRef] } })
    }
    if (url === '/api/test-studio/java/test-drafts/generate') {
      expect(init?.method).toBe('POST')
      const body = JSON.parse(String(init?.body)) as { projectId: string; paths: string[]; recommendation: { id: string; target: string; methodDescriptor: string } }
      expect(body.projectId).toBe('payments')
      expect(body.paths).toEqual(['src/main/java/PaymentService.java', 'src/main/java/PaymentController.java'])
      expect(body.recommendation.id).toMatch(/^java-gap:/)
      expect(body.recommendation.target).toBe('com.example.PaymentService.refund')
      return jsonResponse({ drafts: [{
        fileName: 'PaymentServiceRefundGeneratedTest.java',
        source: 'class PaymentServiceRefundGeneratedTest {}\\n',
        warnings: ['Review business assertions'],
      }] })
    }
    if (url === '/api/test-studio/java/test-drafts/export') {
      expect(init?.method).toBe('POST')
      const body = JSON.parse(String(init?.body)) as { projectId: string; drafts: Array<{ fileName: string; source: string }> }
      expect(body.projectId).toBe('payments')
      expect(body.drafts[0]?.fileName).toBe('PaymentServiceRefundGeneratedTest.java')
      return jsonResponse({ files: [{ fileName: body.drafts[0]?.fileName, path: '.ai-test-studio/artifacts/java-test-drafts/export-123/PaymentServiceRefundGeneratedTest.java' }] })
    }
    if (url === '/api/test-studio/projects/java-analysis') {
      expect(init?.method).toBe('POST')
      expect(JSON.parse(String(init?.body))).toEqual({
        projectId: 'payments',
        paths: ['src/main/java/PaymentService.java', 'src/main/java/PaymentController.java'],
      })
      return jsonResponse({
        projectId: 'payments',
        parser: { id: 'tree-sitter-java', grammarVersion: '1' },
        files: [{
          path: 'src/main/java/PaymentService.java',
          packageName: 'com.example',
          declarations: [
            { id: 'decl-class', kind: 'classDeclaration', name: 'PaymentService', ownerId: null,
              qualifiedName: 'com.example.PaymentService', signature: null,
              range: { startLine: 1, endLine: 60 }, annotations: [] },
            { id: 'decl-run', kind: 'methodDeclaration', name: 'run', ownerId: 'decl-class',
              qualifiedName: 'com.example.PaymentService.run', signature: 'run()',
              range: { startLine: 12, endLine: 15 }, annotations: [] },
            { id: 'decl-refund', kind: 'methodDeclaration', name: 'refund', ownerId: 'decl-class',
              qualifiedName: 'com.example.PaymentService.refund', signature: 'refund()',
              range: { startLine: 28, endLine: 32 }, annotations: [] },
            { id: 'decl-process-string', kind: 'methodDeclaration', name: 'process', ownerId: 'decl-class',
              qualifiedName: 'com.example.PaymentService.process', signature: 'process(java.lang.String)',
              range: { startLine: 35, endLine: 39 }, annotations: [] },
            { id: 'decl-process-int', kind: 'methodDeclaration', name: 'process', ownerId: 'decl-class',
              qualifiedName: 'com.example.PaymentService.process', signature: 'process(int)',
              range: { startLine: 41, endLine: 45 }, annotations: [] },
          ],
          callSites: [{
            id: 'call-charge', kind: 'methodInvocation', name: 'charge', receiver: null,
            range: { startLine: 13, endLine: 13 },
          }],
          diagnostics: [],
        }],
        diagnostics: [],
        totalBytes: 128,
        callGraph: {
          nodes: [{
            id: 'decl-run', path: 'src/main/java/PaymentService.java', kind: 'methodDeclaration',
            name: 'run', qualifiedName: 'com.example.PaymentService.run', signature: 'run()',
          }, {
            id: 'decl-refund', path: 'src/main/java/PaymentService.java', kind: 'methodDeclaration',
            name: 'refund', qualifiedName: 'com.example.PaymentService.refund', signature: 'refund()',
          }],
          edges: [{
            id: 'edge-charge', callSiteId: 'call-charge', sourceId: 'decl-run', targetId: 'decl-refund',
            resolution: 'resolved', reason: 'same-type-match',
          }],
          resolvedCount: 0, unresolvedCount: 1, ambiguousCount: 0,
        },
        endpoints: [{
          id: 'spring-endpoint:decl-refund:POST:/api/refund',
          httpMethod: 'POST', path: '/api/refund',
          qualifiedName: 'com.example.PaymentService.refund', declarationId: 'decl-refund',
          sourcePath: 'src/main/java/PaymentService.java', startLine: 28, endLine: 32,
          evidence: ['@RequestMapping("/api")', '@PostMapping("/refund")'],
          callChain: {
            endpointId: 'spring-endpoint:decl-refund:POST:/api/refund',
            root: { id: 'decl-refund', path: 'src/main/java/PaymentService.java', kind: 'methodDeclaration', name: 'refund', qualifiedName: 'com.example.PaymentService.refund', signature: '()' },
            nodes: [
              { id: 'decl-refund', path: 'src/main/java/PaymentService.java', kind: 'methodDeclaration', name: 'refund', qualifiedName: 'com.example.PaymentService.refund', signature: '()' },
              { id: 'decl-save', path: 'src/main/java/PaymentService.java', kind: 'methodDeclaration', name: 'save', qualifiedName: 'com.example.PaymentService.save', signature: '()' },
            ],
            edges: [{ id: 'edge-refund-save', sourceId: 'decl-refund', callSiteId: 'call-save', targetId: 'decl-save', resolution: 'resolved', reason: 'same-type-match' }],
            unresolvedEdges: [],
            parameterFlows: [{
              confidence: 'resolved',
              edgeId: 'edge-refund-save', sourceQualifiedName: 'com.example.PaymentService.refund',
              targetQualifiedName: 'com.example.PaymentService.save',
              bindings: [{ index: 0, parameterName: 'orderId', parameterType: 'String', argumentExpression: 'request.id()', argumentType: 'String', evidence: 'source-expression' }],
            }, {
              confidence: 'candidate', edgeId: 'edge-refund-audit',
              sourceQualifiedName: 'com.example.PaymentService.refund',
              targetQualifiedName: 'com.example.AuditService.record',
              bindings: [{ index: 0, parameterName: 'event', parameterType: 'String', argumentExpression: 'request.event()', argumentType: null, evidence: 'source-expression' }],
            }],
            dataFlowRelations: [{
              id: 'fact-normalized', kind: 'variable-initializer', targetIdentifier: 'normalized',
              sourceIdentifiers: ['orderId'], expression: 'orderId.trim()', sourcePath: 'src/main/java/PaymentService.java',
              startLine: 18, endLine: 18, evidence: 'tree-sitter-syntax',
            }],
            crossMethodDataFlows: [{
              id: 'edge-refund-save:0:fact-normalized', edgeId: 'edge-refund-save',
              caller: 'com.example.PaymentService.refund', callee: 'com.example.PaymentService.save',
              parameterName: 'orderId', argumentExpression: 'request.id()', relationId: 'fact-normalized',
              relationKind: 'variable-initializer', targetIdentifier: 'normalized', sourceIdentifiers: ['orderId'],
              expression: 'orderId.trim()', sourcePath: 'src/main/java/PaymentService.java',
              startLine: 18, endLine: 18, confidence: 'resolved', evidence: 'call-argument-and-target-method-syntax',
            }],
            fieldAccessFacts: [{
              id: 'field-status-write', ownerQualifiedName: 'com.example.PaymentService',
              receiverExpression: 'this', fieldName: 'status', access: 'write',
              sourcePath: 'src/main/java/PaymentService.java', startLine: 20, endLine: 20,
              confidence: 'declared-on-current-class',
            }],
            fieldStateFlows: [{
              id: 'field-status-write->field-status-read',
              ownerQualifiedName: 'com.example.PaymentService', fieldName: 'status',
              writerMethod: 'com.example.PaymentService.setStatus',
              writerPath: 'src/main/java/PaymentService.java', writerLine: 20,
              readerMethod: 'com.example.PaymentService.getStatus',
              readerPath: 'src/main/java/PaymentService.java', readerLine: 35,
              confidence: 'candidate',
              evidence: 'same-owner-and-field-name',
              limitation: 'instance-identity-and-control-flow-unresolved',
            }],
            objectInstanceFacts: [{
              id: 'object-instance-service', variableName: 'service', declaredType: 'OrderService',
              allocatedType: 'OrderService', methodName: 'com.example.PaymentService.refund',
              sourcePath: 'src/main/java/PaymentService.java', startLine: 22, endLine: 22,
              bindingKind: 'allocation',
              confidence: 'resolved-local-constructor-binding',
            }, {
              id: 'object-alias-service', variableName: 'serviceAlias', declaredType: 'OrderService',
              allocatedType: 'OrderService', methodName: 'com.example.PaymentService.refund',
              sourcePath: 'src/main/java/PaymentService.java', startLine: 24, endLine: 24,
              bindingKind: 'alias', confidence: 'resolved-local-alias-binding',
            }, {
              id: 'object-parameter-service', variableName: 'serviceParam', declaredType: 'OrderService',
              allocatedType: 'OrderService', methodName: 'com.example.OrderService.update',
              sourcePath: 'src/main/java/OrderService.java', startLine: 30, endLine: 35,
              bindingKind: 'parameter', confidence: 'resolved-cross-method-parameter-binding',
            }],
            springDependencyFacts: [{
              id: 'spring-order-service', ownerQualifiedName: 'com.example.PaymentController',
              dependencyName: 'orderService', dependencyType: 'OrderService',
              injectionKind: 'field', injectionAnnotation: 'Autowired',
              sourcePath: 'src/main/java/PaymentController.java', startLine: 12, endLine: 12,
              resolution: 'resolved', targetTypeQualifiedName: 'com.example.OrderService',
              implementationDeclarationIds: ['default-order-service'],
              evidence: 'field-type-and-injection-annotation',
              qualifierName: 'primaryOrderService', beanCandidateDeclarationIds: ['default-order-service'],
              selectedBeanDeclarationId: 'default-order-service', beanResolution: 'resolved',
            }],
          },
        }],
      })
    }
    throw new Error(`Unexpected request: ${url}`)
  })
  vi.stubGlobal('fetch', fetchMock)
  Object.defineProperty(window, '__DSH_DIRECTORY_PICKER__', {
    configurable: true,
    value: { pick: vi.fn(async () => '/work/payments') },
  })

  render(<TestStudioPage {...({} as Parameters<typeof TestStudioPage>[0])} />)
  fireEvent.click(screen.getByRole('button', { name: 'Java 白盒' }))

  await screen.findByRole('option', { name: 'Payments' })
  fireEvent.click(screen.getByRole('button', { name: '选择 / 重新授权工作区' }))
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
    '/api/test-studio/projects/workspace', expect.any(Object),
  ))
  expect(await screen.findByText('工作区已由 Desktop 原生目录选择器授权。')).toBeTruthy()

  fireEvent.change(screen.getByRole('textbox'), {
    target: { value: 'src/main/java/PaymentService.java\nsrc/main/java/PaymentController.java' },
  })
  fireEvent.click(screen.getByRole('button', { name: '分析源码并生成调用图' }))

  expect(await screen.findByText('com.example.PaymentService.run')).toBeTruthy()
  expect(await screen.findByText('POST /api/refund')).toBeTruthy()
  expect(screen.getByText(/com\.example\.PaymentService\.refund · src\/main\/java\/PaymentService\.java:28-32/)).toBeTruthy()
  expect(screen.getByText('可达调用链：com.example.PaymentService.refund → com.example.PaymentService.save')).toBeTruthy()
  expect(screen.getByText(/参数传递：com\.example\.PaymentService\.refund → com\.example\.PaymentService\.save · request\.id\(\) → orderId/)).toBeTruthy()
  expect(screen.getByText(/字段写入：com\\.example\\.PaymentService\\.this\\.status · 当前类声明已匹配 · src\\/main\\/java\\/PaymentService\\.java:20-20/)).toBeTruthy()
  expect(screen.getByText(/候选字段状态关联：com\\.example\\.PaymentService\.status · com\\.example\\.PaymentService\.setStatus/)).toBeTruthy()
  expect(screen.getByText(/Spring 依赖注入：com\\.example\\.PaymentController\.orderService : OrderService/)).toBeTruthy()
  expect(screen.getByText(/Bean 已定位：default-order-service/)).toBeTruthy()
  expect(screen.getByText(/对象变量绑定：com\\.example\\.PaymentService\.refund · service : OrderService = new OrderService/)).toBeTruthy()
  expect(screen.getByText(/对象变量绑定：com\\.example\\.OrderService\\.update · serviceParam : OrderService = 方法参数接收 OrderService/)).toBeTruthy()
  expect(screen.getByText(/对象变量绑定：com\\.example\\.PaymentService\\.refund · serviceAlias : OrderService = 别名引用 OrderService/)).toBeTruthy()
  expect(screen.getByText(/候选参数映射（实参类型证据不足）：com\.example\.PaymentService\.refund → com\.example\.AuditService\.record · request\.event\(\) → event/)).toBeTruthy()
  expect(screen.getByText(/数据依赖（变量初始化）：normalized ← orderId · src\/main\/java\/PaymentService\.java:18-18/)).toBeTruthy()
  expect(screen.getByText(/跨方法数据依赖：com\\.example\\.PaymentService\\.refund 实参 request\\.id\\(\\) → com\\.example\\.PaymentService\\.save\\.orderId → normalized ← orderId/)).toBeTruthy()
  expect(screen.getByText(/src\/main\/java\/PaymentService\.java:13/)).toBeTruthy()
  expect(screen.getByText(/external-or-dynamic-receiver/)).toBeTruthy()
  expect(fetchMock).toHaveBeenCalledWith('/api/test-studio/projects/java-analysis', expect.any(Object))

  const jacocoFile = new File(['<report name="payments-runtime"></report>'], 'jacoco.xml', { type: 'application/xml' })
  fireEvent.change(screen.getByLabelText('导入 JaCoCo XML（最大 20 MiB）'), { target: { files: [jacocoFile] } })
  expect(await screen.findByText('50.0%')).toBeTruthy()
  expect(await screen.findByText('src/main/java/PaymentService.java:30 · 方法已定位')).toBeTruthy()
  expect(screen.getByText(/com\.example\.PaymentService\.refund · 方法行 28–32/)).toBeTruthy()
  expect(screen.getByText('refund()V')).toBeTruthy()
  expect(await screen.findByText(/refund.*未覆盖.*源码已匹配/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Java 白盒' }))
  const exportButton = await screen.findByRole('button', { name: '生成 JUnit 5 并导出到项目' })
  fireEvent.click(exportButton)
  expect(await screen.findByText(/已导出 1 个待审核 JUnit 草稿/)).toBeTruthy()
  expect(fetchMock).toHaveBeenCalledWith('/api/test-studio/java/test-drafts/generate', expect.any(Object))
  expect(fetchMock).toHaveBeenCalledWith('/api/test-studio/java/test-drafts/export', expect.any(Object))

  expect(screen.getByText(/调用者：com.example.PaymentService.run/)).toBeTruthy()
  expect(screen.getByText(/process.*未覆盖.*源码匹配有歧义/)).toBeTruthy()
  expect(screen.getByText(/missing.*未覆盖.*源码未匹配/)).toBeTruthy()
  expect(fetchMock).toHaveBeenCalledWith('/api/test-studio/projects/java-coverage', expect.any(Object))

  fireEvent.click(screen.getByRole('button', { name: '保存为测试用例草稿' }))
  expect(await screen.findByText(/已保存为测试用例草稿/)).toBeTruthy()
  expect(screen.getByRole('button', { name: '已保存为测试用例草稿' })).toBeTruthy()
  expect(fetchMock).toHaveBeenCalledWith('/api/test-studio/scenarios', expect.any(Object))

  fireEvent.click(screen.getByRole('button', { name: '测试用例' }))
  expect(await screen.findByText(/来源证据：agent · coverage-1/)).toBeTruthy()
  expect(screen.getByText(/白盒建议仍需人工补充业务断言并评审/)).toBeTruthy()
  expect(screen.getByRole('button', { name: '提交评审' }).hasAttribute('disabled')).toBe(true)
  expect(screen.getByText(/JaCoCo METHOD counter: missed 1, covered 0, total 1/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '编辑' }))
  fireEvent.change(screen.getByLabelText('业务断言 JSON'), { target: { value: '[{"id":"assert-refund-status","subject":"response.status","operator":"equals","expected":200}]' } })
  fireEvent.click(screen.getByRole('button', { name: '保存场景修改' }))
  await waitFor(() => expect(scenarioSaveCount).toBe(2))
  expect(await screen.findByText(/1 条断言/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '提交评审' }))
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/test-studio/scenarios/review', expect.any(Object)))
  fireEvent.click(screen.getByRole('button', { name: '版本历史' }))
  expect(await screen.findByText(/版本记录（1）/)).toBeTruthy()
  expect(screen.getByText(/v3 · updated/)).toBeTruthy()
  expect(screen.getByText(/JaCoCo METHOD counter: missed 1, covered 0, total 1/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '与当前版本比较' }))
  expect(screen.getByText(/v3 与当前 v4 对比/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '选择恢复此版本' }))
  fireEvent.click(screen.getByRole('button', { name: '确认恢复 v3 为新草稿' }))
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/test-studio/scenarios/restore', expect.any(Object)))
  expect(await screen.findByText(/恢复为新草稿 v5/)).toBeTruthy()
})


it('runs a single API request through the durable project workflow with response assertions', async () => {
  let workflowBody: Record<string, unknown> | undefined
  let workflowFinished = false
  const project = { id: 'payments', name: 'Payments' }
  const environment = { id: 'dev', name: 'Development', baseUrl: 'https://api.example.test', variables: { tenant: 'demo' } }
  const savedRun = { id: 'api-run-1', projectId: 'payments', status: 'passed', startedAt: '2026-12-12T00:00:00.000Z', durationMs: 42, total: 1, passed: 1, failed: 0, message: '1/1 API requests passed' }
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input)
    if (url === '/api/test-studio/state') return jsonResponse({
      projects: [project], environments: [environment], secrets: [],
      history: workflowFinished ? [savedRun] : [],
    })
    if (url === '/api/test-studio/workflow') {
      expect(init?.method).toBe('POST')
      workflowBody = JSON.parse(String(init?.body)) as Record<string, unknown>
      workflowFinished = true
      return jsonResponse({ run: savedRun, events: [{ type: 'assertion', data: { passed: true } }] })
    }
    throw new Error(`Unexpected API request: ${url}`)
  })
  vi.stubGlobal('fetch', fetchMock)
  render(<TestStudioPage />)
  fireEvent.click(screen.getByRole('button', { name: 'API 自动化' }))
  await screen.findByRole('option', { name: 'Payments' })
  fireEvent.change(screen.getByLabelText('关联测试项目'), { target: { value: 'payments' } })
  fireEvent.click(screen.getByRole('button', { name: '新建请求' }))
  fireEvent.change(screen.getByLabelText('Request URL'), { target: { value: 'https://api.example.test/users/42' } })
  fireEvent.change(screen.getByLabelText('响应断言 JSON'), { target: { value: '[{"id":"user-id","source":"json","path":"$.data.id","operator":"equals","expected":42}]' } })
  fireEvent.click(screen.getByRole('button', { name: '执行请求并保存记录' }))
  expect(await screen.findByText(/请求完成：断言通过，执行记录已保存/)).toBeTruthy()
  expect(workflowBody).toMatchObject({
    name: 'GET /get', projectId: 'payments', environmentId: 'dev',
    steps: [{
      method: 'GET', url: 'https://api.example.test/users/42', expectedStatus: 200,
      assertions: [{ id: 'user-id', source: 'json', path: '$.data.id', operator: 'equals', expected: 42 }],
    }],
  })
  expect(await screen.findByText(/1\/1 通过/)).toBeTruthy()
})
