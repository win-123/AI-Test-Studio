import { useCallback, useEffect, useRef, useState, type ChangeEvent, type ReactNode, Fragment } from 'react'
import { importHar, importOpenApi } from '@ai-test-studio/api-import'
import type { ApiRequestCase } from '@ai-test-studio/api-import'
import { parseRequirementDocument } from '../requirement-import.js'
import { uiAutomationStepSchema } from '../ui-automation.js'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { mapJavaCoverageToDeclarations, mapUncoveredJavaLinesToDeclarations } from '../java-coverage-mapping.js'
import { correlateJavaCoverageWithCallGraph } from '../java-coverage-callgraph.js'
import { buildApiExecutionStepDiff } from '../api-execution-diff.js'
import { buildApiExecutionHistoryView, buildApiExecutionRunDiff } from '../api-execution-history.js'
import { resolveApiFindingProvenance } from '../api-finding-provenance-view.js'
import { buildApiFindingCorrectionDraftStep, resolveApiFindingCorrectionSource } from '../api-finding-correction-source.js'
import { buildJavaTestGapRecommendations } from '../java-test-gap-recommendations.js'
import css from './TestStudioPage.module.css'

declare global {
  interface Window {
    __DSH_DIRECTORY_PICKER__?: { pick(): Promise<string | null> }
  }
}

type SectionId = 'overview' | 'requirements' | 'cases' | 'ui' | 'api' | 'java' | 'performance' | 'runs' | 'reports' | 'extensions'

const sections: readonly { id: SectionId; label: string; title: string; description: string; detail: string }[] = [
  { id: 'overview', label: '工作台', title: '测试工作台', description: '从需求理解到自动化执行，统一管理测试资产与质量结果。', detail: '项目概览、最近活动与质量趋势将在接入项目数据后展示。' },
  { id: 'requirements', label: '需求分析', title: '需求分析', description: '导入需求文档，提取业务流程、验收标准和可验证的测试点。', detail: '支持需求文档导入、Harness 当前模型驱动的结构化分析、证据校验、分析版本和人工审核。' },
  { id: 'cases', label: '测试用例', title: '测试用例', description: '把需求拆解为可追踪、可评审、可版本化的测试场景。', detail: '支持结构化场景、步骤、断言、需求关联和版本草稿；AI 用例生成基于已审核需求分析，结果先作为可追溯草稿，人工确认后保存。' },
  { id: 'ui', label: 'UI 自动化', title: 'UI 自动化', description: '通过浏览器录制、自然语言生成和 Playwright 执行验证用户流程。', detail: '将复用 Harness 的浏览器操作与 Playwright MCP 能力，补齐录制、回放、截图和 Trace 管理。' },
  { id: 'api', label: 'API 自动化', title: 'API 自动化', description: '从 HAR、OpenAPI 或请求样例生成接口用例，并支持本地回放。', detail: '计划支持请求编辑、环境变量、凭据引用、断言、关联提取和批量执行。' },
  { id: 'java', label: 'Java 白盒', title: 'Java 白盒分析', description: '从已授权的本地 Java 源码提取类、方法与调用关系。', detail: '基于 Desktop Host 内置 Tree-sitter Java 解析器；只读取项目工作区内明确选择的相对路径，不执行项目代码。' },
  { id: 'performance', label: '性能测试', title: '性能测试', description: '将业务场景转换为 k6 或 JMeter 脚本，配置负载模型并执行。', detail: '支持本地 k6/JMeter 执行、目标白名单、负载限制、结果解析、历史报告与基线比较。' },
  { id: 'runs', label: '执行中心', title: '执行中心', description: '统一调度 UI、API 和性能任务，查看实时进度、日志与失败原因。', detail: '每次执行将关联测试资产版本、执行器版本、环境快照和原始结果。' },
  { id: 'reports', label: '测试报告', title: '测试报告', description: '汇总通过率、失败分布、需求覆盖和性能指标，形成质量结论。', detail: '没有真实执行数据时不展示虚构覆盖率或通过率。' },
  { id: 'extensions', label: '扩展中心', title: '扩展中心', description: '管理 Agent、Skill、MCP、Plugin 和 Test Executor。', detail: '扩展安装、启停、权限与版本信息将复用 Harness 的插件管理体系。' },
]

const quickStarts: readonly { id: SectionId; number: string; title: string; description: string }[] = [
  { id: 'requirements', number: '01', title: '导入需求', description: '从需求文档开始，提取可验证的业务场景' },
  { id: 'cases', number: '02', title: '生成用例', description: '生成结构化用例并进行人工审核' },
  { id: 'ui', number: '03', title: '构建自动化', description: '选择 UI、API 或性能执行方式' },
  { id: 'runs', number: '04', title: '执行与分析', description: '运行任务、定位失败并生成报告' },
]

/** First-pass product dashboard; all navigation is local and no demo metrics are fabricated. */
export function TestStudioPage(_props: PropsRuntime<'main'>): ReactNode {
  const [active, setActive] = useState<SectionId>('overview')
  const [apiRequests, setApiRequests] = useState<ApiRequestCase[]>([])
  const [selectedRequest, setSelectedRequest] = useState(0)
  const [apiStatus, setApiStatus] = useState('导入 HAR 或新建请求，开始构建 API 测试集')
  const [apiBusy, setApiBusy] = useState(false)
  const [apiResponse, setApiResponse] = useState('')
  const [overview, setOverview] = useState<{ projectCount: number; requirementCount: number; scenarioCount: number; history: Array<{ id: string; status: string; startedAt: string; durationMs: number; message: string; total: number; passed: number }> }>({ projectCount: 0, requirementCount: 0, scenarioCount: 0, history: [] })
  const current = sections.find(section => section.id === active) ?? sections[0]!

  useEffect(() => {
    if (active !== 'overview') return
    let alive = true
    void fetch('/api/test-studio/state').then(async response => {
      if (!response.ok) throw new Error('无法读取工作台概览')
      return response.json()
    }).then((state: { projects?: unknown[]; requirementCount?: number; scenarioCount?: number; history?: typeof overview.history }) => {
      if (!alive) return
      setOverview({
        projectCount: state.projects?.length ?? 0,
        requirementCount: state.requirementCount ?? 0,
        scenarioCount: state.scenarioCount ?? 0,
        history: state.history ?? [],
      })
    }).catch(() => { if (alive) setOverview(previous => ({ ...previous, history: [] })) })
    return () => { alive = false }
  }, [active])

  return (
    <main className={css.page}>
      <header className={css.header}>
        <div className={css.eyebrow}>AI TEST STUDIO <span>·</span> LOCAL WORKSPACE</div>
        <div className={css.headingRow}>
          <div>
            <h1>{current.title}</h1>
            <p>{current.description}</p>
          </div>
          <span className={css.localBadge}><i /> 本地工作区</span>
        </div>
        <nav className={css.moduleNav} aria-label="测试工作区导航">
          {sections.map(section => (
            <button key={section.id} type="button" className={active === section.id ? css.navActive : ''}
              aria-current={active === section.id ? 'page' : undefined} onClick={() => setActive(section.id)}>
              {section.label}
            </button>
          ))}
        </nav>
      </header>

      {active === 'overview' ? (
        <div className={css.content}>
          <section className={css.metrics} aria-label="项目指标">
            <Metric label="测试项目" value={String(overview.projectCount)} note="本地保存的项目" />
            <Metric label="需求记录" value={String(overview.requirementCount)} note="已保存需求" />
            <Metric label="测试场景" value={String(overview.scenarioCount)} note="已保存场景" />
            <Metric label="需求覆盖率" value="—" note="需要真实执行与追踪证据" />
          </section>

          <section className={css.startSection}>
            <div className={css.sectionHeading}>
              <div><span className={css.sectionKicker}>GET STARTED</span><h2>开始一个测试项目</h2></div>
              <span className={css.sectionHint}>四步建立测试闭环</span>
            </div>
            <div className={css.quickGrid}>
              {quickStarts.map(item => (
                <button className={css.quickCard} key={item.id} type="button" onClick={() => setActive(item.id)}>
                  <span className={css.quickNumber}>{item.number}</span>
                  <span className={css.quickTitle}>{item.title}</span>
                  <span className={css.quickDescription}>{item.description}</span>
                  <span className={css.quickArrow} aria-hidden="true">↗</span>
                </button>
              ))}
            </div>
          </section>

          <section className={css.bottomGrid}>
            <div className={css.panelCard}>
              <div className={css.panelTitle}><h2>测试能力</h2><span>CAPABILITIES</span></div>
              <div className={css.capabilityList}>
                <Capability label="需求驱动测试" value="需求解析 · 测试点 · 用例生成" />
                <Capability label="多类型执行" value="UI · API · Performance" />
                <Capability label="可扩展运行时" value="Agent · Skill · MCP · Plugin" />
              </div>
            </div>
            <div className={css.panelCard}>
              <div className={css.panelTitle}><h2>最近活动</h2><span>ACTIVITY</span></div>
              {overview.history.length === 0 ? <div className={css.emptyActivity}><span className={css.emptyIcon}>◷</span><strong>还没有执行记录</strong><p>运行 API 工作流后，最近执行会显示在这里。</p></div> : <div className={css.capabilityList}>{overview.history.slice(0, 3).map(item => <div className={css.capability} key={item.id}><span className={css.capabilityDot} /><div><strong>{item.status} · {item.message}</strong><small>{new Date(item.startedAt).toLocaleString()} · {item.passed}/{item.total} 通过 · {item.durationMs} ms</small></div></div>)}</div>}
            </div>
          </section>
        </div>
      ) : active === 'api' ? (
        <ApiWorkspace
          requests={apiRequests}
          selectedIndex={selectedRequest}
          status={apiStatus}
          busy={apiBusy}
          response={apiResponse}
          onImport={async (event) => {
            const input = event.currentTarget
            const file = input.files?.[0]
            if (!file) return
            try {
              const document: unknown = JSON.parse(await file.text())
              const parsed = document && typeof document === 'object' && 'openapi' in document
                ? importOpenApi(document, { redactSensitive: true })
                : importHar(document, { redactSensitive: true })
              setApiRequests(parsed.requests)
              setSelectedRequest(0)
              setApiStatus(`导入完成：${parsed.summary.imported} 个请求，脱敏 ${parsed.summary.redactedValues} 项，跳过 ${parsed.summary.skipped} 项`)
              setApiResponse(parsed.issues.map(issue => issue.message).join('\n'))
            } catch (error) {
              setApiStatus(`导入失败：${error instanceof Error ? error.message : String(error)}`)
            } finally { input.value = '' }
          }}
          onNew={() => {
            const next: ApiRequestCase = { id: `manual-${Date.now()}-${apiRequests.length + 1}`, name: 'GET /get', method: 'GET', url: 'https://httpbin.org/get', headers: [], query: [], source: { format: 'har', entryIndex: -1 }, reviewRequired: true, warnings: [] }
            setApiRequests(previous => [...previous, next])
            setSelectedRequest(apiRequests.length)
            setApiStatus('已创建请求草稿；执行前请确认目标地址和授权范围')
            setApiResponse('')
          }}
          onSelect={setSelectedRequest}
          onReplace={(items) => { setApiRequests(items); setSelectedRequest(0) }}
          onChange={(updated) => setApiRequests(previous => previous.map((item, index) => index === selectedRequest ? updated : item))}
          onRun={async (request, selectedProjectId, selectedEnvironmentId, assertions, assetVersion) => {
            setApiBusy(true); setApiResponse(''); setApiStatus('正在通过 Desktop Host 执行并保存请求记录…')
            try {
              const headers = Object.fromEntries(request.headers.filter(item => !item.redacted).map(item => {
                const secret = /^\{\{secret:([a-z0-9-]+)\}\}$/.exec(item.value)
                return [item.name, secret ? { $secret: secret[1] } : item.value]
              }))
              const response = await fetch('/api/test-studio/workflow', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
                name: request.name, projectId: selectedProjectId, environmentId: selectedEnvironmentId || undefined,
                apiAssetId: request.id, apiAssetVersion: assetVersion,
                steps: [{
                  id: request.id, method: request.method, url: request.url, headers,
                  ...(request.body?.text ? { body: request.body.text } : {}),
                  ...(request.expectedResponse?.status ? { expectedStatus: request.expectedResponse.status } : {}),
                  ...(assertions.length ? { assertions } : {}),
                }],
              }) })
              const result = await response.json()
              if (!response.ok) throw new Error(result.error ?? `Host returned HTTP ${response.status}`)
              setApiResponse(JSON.stringify(result, null, 2))
              setApiStatus(result.run?.status === 'passed' ? '请求完成：断言通过，执行记录已保存' : `请求完成：${result.run?.status ?? '未知状态'}，执行记录已保存`)
            } catch (error) { setApiStatus(`执行未完成：${error instanceof Error ? error.message : String(error)}`) }
            finally { setApiBusy(false) }
          }}
        />
      ) : active === 'requirements' || active === 'cases' ? (
        <PlanningWorkspace mode={active} />
      ) : active === 'java' ? (
        <JavaAnalysisWorkspace />
      ) : active === 'performance' ? (
        <PerformanceWorkspace />
      ) : active === 'ui' ? (
        <UiAutomationWorkspace />
      ) : active === 'reports' ? (
        <ReportsWorkspace />
      ) : (
        <div className={css.content}>
          <section className={css.moduleHero}>
            <div className={css.moduleSymbol}>{sections.findIndex(section => section.id === active).toString().padStart(2, '0')}</div>
            <div><span className={css.sectionKicker}>MODULE OVERVIEW</span><h2>{current.title}</h2><p>{current.detail}</p></div>
            <span className={css.plannedBadge}>模块建设中</span>
          </section>
          <section className={css.moduleGrid}>
            <div className={css.panelCard}><span className={css.sectionKicker}>DESIGN PRINCIPLE</span><h3>统一资产模型</h3><p>模块不会各自保存孤立的数据。需求、测试场景、执行任务和报告通过稳定 ID 关联。</p></div>
            <div className={css.panelCard}><span className={css.sectionKicker}>EXTENSION POINT</span><h3>插件化执行</h3><p>具体执行能力由独立 Executor 提供，避免把 Playwright、k6 或 JMeter 写死在 Agent Runtime 中。</p></div>
            <div className={css.panelCard}><span className={css.sectionKicker}>SAFETY</span><h3>本地优先与可审计</h3><p>敏感凭据由 Host 管理；执行过程保留日志、输入快照、取消状态与原始产物。</p></div>
          </section>
        </div>
      )}
      <footer className={css.footer}><span>AI Test Studio</span><span>Built on DeepSeek Harness · Developer Preview</span></footer>
    </main>
  )
}

type UnifiedReportView = { id: string; projectId: string; category: 'ui' | 'api' | 'performance'; status: string; startedAt: string; finishedAt: string; durationMs: number; title: string; engine?: string; metrics?: PerformanceMetricsView | null; qualityGate?: PerformanceQualityGateView | null; passed?: number; failed?: number; total?: number; message?: string; scenarioId?: string; scenarioVersion?: number }

function ReportsWorkspace(): ReactNode {
  const pageSize = 20
  const [projects, setProjects] = useState<Array<{ id: string; name: string }>>([])
  const [projectId, setProjectId] = useState('')
  const [reports, setReports] = useState<UnifiedReportView[]>([])
  const [omitted, setOmitted] = useState<string[]>([])
  const [note, setNote] = useState('')
  const [loading, setLoading] = useState(false)
  const [offset, setOffset] = useState(0)
  const [total, setTotal] = useState(0)
  const [hasMore, setHasMore] = useState(false)
  const [corruptCounts, setCorruptCounts] = useState({ ui: 0, api: 0, performance: 0 })
  const [detail, setDetail] = useState<{ category: string; id: string; value: unknown } | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState('')
  const detailRequest = useRef(0)
  useEffect(() => {
    let alive = true
    void fetch('/api/test-studio/projects').then(async response => {
      if (!response.ok) throw new Error('无法读取测试项目')
      return response.json()
    }).then((payload: { projects?: Array<{ id: string; name: string }> }) => {
      if (!alive) return
      const items = payload.projects ?? []
      setProjects(items)
      setProjectId(current => current || items[0]?.id || '')
    }).catch(error => { if (alive) setNote(error instanceof Error ? error.message : String(error)) })
    return () => { alive = false }
  }, [])
  useEffect(() => {
    detailRequest.current++
    setDetail(null)
    setDetailError('')
    if (!projectId) {
      setReports([]); setTotal(0); setHasMore(false); setCorruptCounts({ ui: 0, api: 0, performance: 0 }); setDetail(null)
      return
    }
    let alive = true
    setLoading(true)
    void fetch(`/api/test-studio/reports?projectId=${encodeURIComponent(projectId)}&offset=${offset}&limit=${pageSize}`).then(async response => {
      const payload = await response.json()
      if (!response.ok) throw new Error(payload.error ?? '无法读取统一测试报告')
      return payload as { reports?: UnifiedReportView[]; total?: number; hasMore?: boolean; omittedCategories?: string[]; note?: string; skippedCorruptUiRuns?: number; skippedCorruptApiRuns?: number; skippedCorruptPerformanceReports?: number }
    }).then(payload => {
      if (!alive) return
      setReports(payload.reports ?? [])
      setTotal(payload.total ?? 0)
      setHasMore(payload.hasMore ?? false)
      setOmitted(payload.omittedCategories ?? [])
      setNote(payload.note ?? '')
      setCorruptCounts({ ui: payload.skippedCorruptUiRuns ?? 0, api: payload.skippedCorruptApiRuns ?? 0, performance: payload.skippedCorruptPerformanceReports ?? 0 })
    }).catch(error => { if (alive) setNote(error instanceof Error ? error.message : String(error)) })
      .finally(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [projectId, offset])

  const openReportDetail = async (report: UnifiedReportView) => {
    const requestId = ++detailRequest.current
    setDetail(null)
    setDetailError('')
    setDetailLoading(true)
    try {
      let url: string
      if (report.category === 'ui') {
        url = `/api/test-studio/ui-automation/runs/item?id=${encodeURIComponent(report.id)}`
      } else if (report.category === 'api') {
        url = `/api/test-studio/history?id=${encodeURIComponent(report.id)}`
      } else {
        url = `/api/test-studio/performance/runs/history?projectId=${encodeURIComponent(report.projectId)}`
      }
      const response = await fetch(url)
      const payload = await response.json()
      if (!response.ok) throw new Error(payload.error ?? '读取报告详情失败')
      if (requestId !== detailRequest.current) return
      if (report.category === 'performance') {
        const matching = (payload.reports ?? []).find((item: { run?: { id?: string } }) => item.run?.id === report.id)
        if (!matching) throw new Error('性能报告详情不存在或已超出历史保留范围。')
        setDetail({ category: report.category, id: report.id, value: matching })
      } else {
        setDetail({ category: report.category, id: report.id, value: report.category === 'api' ? payload : (payload.run ?? payload) })
      }
    } catch (error) {
      if (requestId === detailRequest.current) setDetailError(error instanceof Error ? error.message : String(error))
    } finally {
      if (requestId === detailRequest.current) setDetailLoading(false)
    }
  }
  const detailRoot = detail?.value && typeof detail.value === 'object' ? detail.value as Record<string, unknown> : {}
  const detailRun = detail?.category === 'api' && detailRoot.run && typeof detailRoot.run === 'object'
    ? detailRoot.run as Record<string, unknown> : detailRoot
  const detailEvents = Array.isArray(detailRoot.events) ? detailRoot.events
    : Array.isArray(detailRun.events) ? detailRun.events : []
  const detailEvidence = Array.isArray(detailRun.evidence) ? detailRun.evidence : []
  const detailStepTitles = new Map((detailRun.assetSnapshot && typeof detailRun.assetSnapshot === 'object'
    && Array.isArray((detailRun.assetSnapshot as Record<string, unknown>).steps)
    ? (detailRun.assetSnapshot as { steps: Array<Record<string, unknown>> }).steps : [])
    .map(step => [String(step.id ?? ''), String(step.title ?? step.kind ?? step.id ?? '步骤')] as const))
  const performanceMetrics = detail?.category === 'performance' && detailRoot.metrics && typeof detailRoot.metrics === 'object'
    ? Object.entries(detailRoot.metrics as Record<string, unknown>).filter((entry): entry is [string, number] => typeof entry[1] === 'number' && Number.isFinite(entry[1])) : []
  const qualityGateChecks = detail?.category === 'performance' && detailRoot.qualityGate && typeof detailRoot.qualityGate === 'object'
    && Array.isArray((detailRoot.qualityGate as Record<string, unknown>).checks)
    ? (detailRoot.qualityGate as { checks: unknown[] }).checks : []
  const detailAssertions = detailEvents.flatMap((event: unknown) => {
    if (!event || typeof event !== 'object') return []
    const data = (event as Record<string, unknown>).data
    if (!data || typeof data !== 'object' || !Array.isArray((data as Record<string, unknown>).assertions)) return []
    return (data as { assertions: unknown[] }).assertions.map((assertion, index) => ({ event, assertion, index }))
  })
  const passed = reports.filter(report => report.status === 'passed' || report.status === 'success').length
  const failed = reports.filter(report => report.status === 'failed' || report.status === 'error').length
  const corruptTotal = corruptCounts.ui + corruptCounts.api + corruptCounts.performance
  const pageStart = total === 0 ? 0 : offset + 1
  const pageEnd = Math.min(offset + reports.length, total)
  return <div className={css.content}>
    <section className={css.panelCard}>
      <div className={css.panelTitle}><h2>统一测试报告中心</h2><span>{loading ? 'LOADING…' : `${total} REPORTS`}</span></div>
      <div className={css.editorField}><label>测试项目</label><select value={projectId} onChange={event => { setProjectId(event.target.value); setOffset(0) }}><option value="">选择项目</option>{projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}</select></div>
      <div className={css.performanceMetricGrid}>
        <article><small>报告总数</small><strong>{total}</strong></article>
        <article><small>本页通过</small><strong>{passed}</strong></article>
        <article><small>本页失败</small><strong>{failed}</strong></article>
        <article><small>本页来源类型</small><strong>{new Set(reports.map(report => report.category)).size}</strong></article>
      </div>
      {reports.length === 0 ? <p className={css.apiStatus}>{total === 0 ? '当前项目暂无已保存的 UI 自动化、API 或性能测试报告。' : '当前页没有报告，请返回上一页。'}</p> : <div className={css.performanceHistoryList}>
        {reports.map(report => <article className={css.historyItem} key={`${report.category}-${report.id}`}>
          <span className={css.capabilityDot} />
          <span><strong>{report.title} · {report.category.toUpperCase()} · {report.status}</strong><small>{new Date(report.startedAt).toLocaleString()} · {report.durationMs} ms{report.engine ? ` · ${report.engine}` : ''}{report.metrics ? ` · P95 ${report.metrics.p95ResponseTimeMs.toFixed(1)} ms` : ''}{report.qualityGate ? ` · 门禁 ${report.qualityGate.status}` : ''}{report.total !== undefined ? ` · ${report.passed ?? 0}/${report.total} 通过 · ${report.failed ?? 0} 失败` : ''}{report.scenarioId ? ` · 场景版本 v${report.scenarioVersion ?? 1}` : ''}</small></span>
          <button type="button" className={css.secondaryButton} onClick={() => void openReportDetail(report)}>查看详情</button>
        </article>)}
      </div>}
      {total > 0 && <div className={css.reportPagination} aria-label="报告分页">
        <span>显示 {pageStart}–{pageEnd} / {total}</span>
        <div><button type="button" className={css.secondaryButton} disabled={loading || offset === 0} onClick={() => setOffset(Math.max(0, offset - pageSize))}>上一页</button><button type="button" className={css.secondaryButton} disabled={loading || !hasMore} onClick={() => setOffset(offset + pageSize)}>下一页</button></div>
      </div>}
      {detailLoading && <p className={css.apiStatus}>正在读取执行详情…</p>}
      {detailError && <p className={css.apiStatus} role="alert">{detailError}</p>}
      {detail && <section className={css.reportDetail} aria-label="报告执行详情">
        <div className={css.panelTitle}><h3>{detail.category.toUpperCase()} 执行详情</h3><button type="button" className={css.secondaryButton} onClick={() => { detailRequest.current++; setDetail(null); setDetailError('') }}>关闭详情</button></div>
        <p className={css.apiStatus}>执行 ID：{detail.id} · {String(detailRun.status ?? detailRoot.outcome ?? 'unknown')} · {typeof detailRun.durationMs === 'number' ? `${detailRun.durationMs} ms` : '耗时未知'}</p>
        {detail?.category === 'ui' && detailRun.assetSnapshot && typeof detailRun.assetSnapshot === 'object' && <p className={css.apiStatus}>执行资产：{String((detailRun.assetSnapshot as Record<string, unknown>).name ?? 'UI 自动化')} · 版本 v{String((detailRun.assetSnapshot as Record<string, unknown>).version ?? detailRun.assetVersion ?? '?')} · {Array.isArray((detailRun.assetSnapshot as Record<string, unknown>).steps) ? ((detailRun.assetSnapshot as { steps: unknown[] }).steps.length) : 0} 个步骤</p>}
        {detail?.category === 'api' && <p className={css.apiStatus}>API 执行摘要：{String(detailRun.message ?? '无摘要')} · {String(detailRun.passed ?? 0)} 通过 / {String(detailRun.failed ?? 0)} 失败 / {String(detailRun.total ?? 0)} 总计</p>}
        {detail?.category === 'performance' && <p className={css.apiStatus}>压测引擎：{String(detailRoot.engine ?? '未知')} · 场景：{String(detailRoot.scenarioName ?? '未命名')} · 门禁：{String((detailRoot.qualityGate as Record<string, unknown> | undefined)?.status ?? '未评估')}</p>}
        {performanceMetrics.length > 0 && <div className={css.reportMetricGrid}>{performanceMetrics.map(([key, value]) => <article key={key}><small>{performanceMetricLabels[key as keyof PerformanceMetricsView] ?? key}</small><strong>{formatPerformanceMetric(key, value)}</strong></article>)}</div>}
        {qualityGateChecks.length > 0 && <div className={css.reportEvidenceGroup}><h4>性能质量门禁检查</h4>{qualityGateChecks.map((check: unknown, index: number) => {
          const item = check && typeof check === 'object' ? check as Record<string, unknown> : {}
          return <div className={css.reportEvidenceRow} key={`gate-${index}`}><span>{item.passed === true ? '通过' : item.passed === false ? '未通过' : '未评估'}</span><strong>{String(item.metric ?? `检查 ${index + 1}`)}</strong><small>{String(item.actual ?? '—')} / {String(item.operator ?? '')} / {String(item.expected ?? '—')}</small></div>
        })}</div>}
        {detailAssertions.length > 0 && <div className={css.reportEvidenceGroup}><h4>断言结果</h4>{detailAssertions.map(({ assertion, index }, itemIndex) => {
          const item = assertion && typeof assertion === 'object' ? assertion as Record<string, unknown> : {}
          return <div className={css.reportEvidenceRow} key={`assertion-${itemIndex}`}><span>{item.passed === true ? '通过' : '失败'}</span><strong>{String(item.operator ?? item.name ?? `断言 ${index + 1}`)}</strong><small>{String(item.message ?? item.expected ?? '')}</small></div>
        })}</div>}
        {detailEvents.length > 0 && <div className={css.reportEvidenceGroup}><h4>执行步骤与事件（{detailEvents.length}）</h4>{detailEvents.map((event: unknown, index: number) => {
          const item = event && typeof event === 'object' ? event as Record<string, unknown> : {}
          const data = item.data && typeof item.data === 'object' ? item.data as Record<string, unknown> : {}
          const passed = item.type === 'step_passed' || data.passed === true || item.status === 'passed'
          const failed = item.type === 'step_failed' || item.type === 'error' || data.passed === false || item.status === 'failed'
          return <div className={css.reportEvidenceRow} key={`event-${index}`}><span>{passed ? '通过' : failed ? '失败' : String(item.type ?? '事件')}</span><strong>{detailStepTitles.get(String(item.stepId ?? data.stepId ?? '')) ?? String(item.title ?? item.message ?? data.requestId ?? `事件 ${index + 1}`)}</strong><small>{String(item.durationMs ?? data.durationMs ?? data.transportDurationMs ?? '')}{item.message && item.title ? ` · ${String(item.message)}` : ''}{data.actualStatus !== undefined ? ` · HTTP ${String(data.actualStatus)}` : ''}</small>
            {typeof data.responseBody === 'string' && data.responseBody.length > 0 && <details><summary>查看响应内容</summary><pre>{data.responseBody.slice(0, 12000)}{data.responseBody.length > 12000 ? '\n…响应内容已截断' : ''}</pre></details>}
          </div>
        })}</div>}
        {detailEvidence.length > 0 && <div className={css.reportEvidenceGroup}><h4>截图与执行证据</h4>{detailEvidence.map((evidence: unknown, index: number) => {
          const item = evidence && typeof evidence === 'object' ? evidence as Record<string, unknown> : {}
          const kind = String(item.kind ?? '')
          const evidencePath = String(item.path ?? '')
          const href = `/api/test-studio/ui-automation/evidence?runId=${encodeURIComponent(detail.id)}&path=${encodeURIComponent(evidencePath)}`
          return <div className={css.reportEvidenceRow} key={`evidence-${index}`}><strong>{kind === 'screenshot' ? '执行截图' : kind === 'trace' ? 'Playwright Trace' : '日志证据'}</strong>{kind === 'screenshot' && <><a href={href} target="_blank" rel="noreferrer">打开原图</a><img className={css.reportScreenshot} src={href} alt={`执行截图 ${index + 1}`} loading="lazy" /></>}{kind === 'trace' && <a href={href} download>下载 Trace</a>}<small>{evidencePath}</small></div>
        })}</div>}
        <details className={css.reportRawDetails}><summary>查看完整原始数据</summary><pre>{JSON.stringify(detail.value, null, 2)}</pre></details>
      </section>}
      {corruptTotal > 0 && <p className={css.apiStatus}>已跳过 {corruptTotal} 条损坏记录（UI {corruptCounts.ui} · API {corruptCounts.api} · 性能 {corruptCounts.performance}），未将无效数据计入报告。</p>}
      {(omitted.length > 0 || note) && <p className={css.apiStatus}>{omitted.length > 0 ? `暂未纳入：${omitted.join('、')}。` : ''}{note}</p>}
    </section>
  </div>
}

function Metric({ label, value, note }: { label: string; value: string; note: string }): ReactNode {
  return <article className={css.metric}><span>{label}</span><strong>{value}</strong><small>{note}</small></article>
}

function Capability({ label, value }: { label: string; value: string }): ReactNode {
  return <div className={css.capability}><span className={css.capabilityDot} /><div><strong>{label}</strong><small>{value}</small></div><span className={css.capabilityArrow}>↗</span></div>
}


function ApiWorkspace(props: {
  requests: ApiRequestCase[]; selectedIndex: number; status: string; busy: boolean; response: string
  onImport(event: ChangeEvent<HTMLInputElement>): void; onNew(): void; onSelect(index: number): void
  onChange(request: ApiRequestCase): void; onReplace(requests: ApiRequestCase[]): void
  onRun(request: ApiRequestCase, projectId: string, environmentId: string, assertions: unknown[], assetVersion: number): Promise<void>
}): ReactNode {
  const request = props.requests[props.selectedIndex]
  const [environments, setEnvironments] = useState<Array<{ id: string; name: string; baseUrl: string; variables: Record<string, unknown> }>>([])
  const [secrets, setSecrets] = useState<Array<{ id: string; name: string }>>([])
  const [history, setHistory] = useState<Array<{ id: string; projectId?: string; scenarioId?: string; apiAssetId?: string; apiAssetVersion?: number; apiWorkflowAssetId?: string; apiWorkflowAssetVersion?: number; status: string; startedAt: string; durationMs: number; total: number; passed: number; failed: number; message: string }>>([])
  const [historyCursor, setHistoryCursor] = useState('')
  const [historyHasMore, setHistoryHasMore] = useState(false)
  const [historyLoading, setHistoryLoading] = useState(false)
  const historyRequestSequence = useRef(0)
  const [projects, setProjects] = useState<Array<{ id: string; name: string }>>([])
  const [projectId, setProjectId] = useState('')
  const [environmentId, setEnvironmentId] = useState('')
  const [environmentName, setEnvironmentName] = useState('开发环境')
  const [baseUrl, setBaseUrl] = useState('')
  const [environmentVariables, setEnvironmentVariables] = useState('{}')
  const [secretName, setSecretName] = useState('API Token')
  const [secretValue, setSecretValue] = useState('')
  const [workflowJson, setWorkflowJson] = useState('[]')
  const [stepEditorDrafts, setStepEditorDrafts] = useState<Record<string, string>>({})
  const [assertionsJson, setAssertionsJson] = useState('[]')
  const [workflowBusy, setWorkflowBusy] = useState(false)
  const workflowAbortRef = useRef<AbortController | null>(null)
  const [workflowOutput, setWorkflowOutput] = useState('')
  const [apiFindings, setApiFindings] = useState<Array<{id:string;title:string;description:string;status:'open'|'resolved'|'ignored';executionId:string;requestAssetId:string;requestAssetVersion:number;stepIndex:number;stepId?:string;apiWorkflowAssetId?:string;apiWorkflowAssetVersion?:number}>>([])
  const [apiRunComparison, setApiRunComparison] = useState<{before: {id:string;status:string;message:string;passed:number;total:number;failed:number;durationMs:number};after: {id:string;status:string;message:string;passed:number;total:number;failed:number;durationMs:number};stepDiff?: ReturnType<typeof buildApiExecutionStepDiff>} | null>(null)
  const [historyDetail, setHistoryDetail] = useState('')
  const [historyDetailError, setHistoryDetailError] = useState('')
  const [selectedHistoryId, setSelectedHistoryId] = useState('')
  const [historyDetailView, setHistoryDetailView] = useState<ReturnType<typeof buildApiExecutionHistoryView> | null>(null)
  const [historyRunDiff, setHistoryRunDiff] = useState<ReturnType<typeof buildApiExecutionRunDiff> | null>(null)
  const [findingProvenanceDetail, setFindingProvenanceDetail] = useState('')
  const [settingsMessage, setSettingsMessage] = useState('')
  const [requestAssets, setRequestAssets] = useState<Array<{ id: string; version: number; request: ApiRequestCase }>>([])
  const [assetHistory, setAssetHistory] = useState<Array<{ version: number; changedAt: string; snapshot: { name: string } }>>([])
  const [assetBusy, setAssetBusy] = useState(false)
  const [workflowAssets, setWorkflowAssets] = useState<Array<{ id: string; name: string; version: number; steps: unknown[]; requestAssetRefs: Array<{id:string;version:number}> }>>([])
  const [selectedWorkflowAssetId, setSelectedWorkflowAssetId] = useState('')
  const [workflowName, setWorkflowName] = useState('API 工作流')
  const [workflowRevisionHistory, setWorkflowRevisionHistory] = useState<Array<{version:number;changedAt:string}>>([])
  const [restoreWorkflowVersion, setRestoreWorkflowVersion] = useState('')
  const [workflowAssetBusy, setWorkflowAssetBusy] = useState(false)
  const collectionId = projectId ? `api-${projectId}` : ''

  useEffect(() => {
    let alive = true
    void fetch('/api/test-studio/state').then(async response => {
      if (!response.ok) throw new Error(`读取工作区失败：${response.status}`)
      return response.json()
    }).then((state: { environments?: typeof environments; secrets?: typeof secrets; history?: typeof history; projects?: Array<{ id: string; name: string }> }) => {
      if (!alive) return
      setEnvironments(state.environments ?? [])
      setSecrets(state.secrets ?? [])
      // Execution history is loaded from the dedicated paginated endpoint.
      setProjects(state.projects ?? [])
      const first = state.environments?.[0]
      if (first) {
        setEnvironmentId(first.id); setEnvironmentName(first.name); setBaseUrl(first.baseUrl ?? '')
        setEnvironmentVariables(JSON.stringify(first.variables ?? {}, null, 2))
      }
    }).catch(error => { if (alive) setSettingsMessage(error instanceof Error ? error.message : String(error)) })
    return () => { alive = false }
  }, [])


  const loadExecutionHistoryPage = useCallback(async (cursor?: string, append = false) => {
    const requestSequence = ++historyRequestSequence.current
    setHistoryLoading(true)
    try {
      const query = new URLSearchParams({ limit: '20' })
      if (projectId) query.set('projectId', projectId)
      if (cursor) query.set('cursor', cursor)
      const response = await fetch('/api/test-studio/history?' + query.toString())
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? '读取执行历史失败')
      if (requestSequence !== historyRequestSequence.current) return
      const items = Array.isArray(result.runs) ? result.runs : []
      setHistory(previous => append ? [...previous, ...items.filter((item: { id: string }) => !previous.some(existing => existing.id === item.id))] : items)
      setHistoryCursor(typeof result.page?.nextCursor === 'string' ? result.page.nextCursor : '')
      setHistoryHasMore(result.page?.hasMore === true)
    } catch (error) {
      if (requestSequence !== historyRequestSequence.current) return
      setSettingsMessage(error instanceof Error ? error.message : String(error))
      if (!append) { setHistory([]); setHistoryCursor(''); setHistoryHasMore(false) }
    } finally {
      if (requestSequence === historyRequestSequence.current) setHistoryLoading(false)
    }
  }, [projectId])

  useEffect(() => {
    setHistory([])
    setHistoryCursor('')
    setHistoryHasMore(false)
    void loadExecutionHistoryPage()
  }, [loadExecutionHistoryPage])

  useEffect(() => {
    if (!projectId) { setApiFindings([]); return }
    let alive = true
    void fetch('/api/test-studio/api-findings?projectId=' + encodeURIComponent(projectId))
      .then(async response => { const result = await response.json(); if (!response.ok) throw new Error(result.error ?? '读取 API 问题记录失败'); return result as { findings?: typeof apiFindings } })
      .then(result => { if (alive) setApiFindings(result.findings ?? []) })
      .catch(error => { if (alive) setSettingsMessage(error instanceof Error ? error.message : String(error)) })
    return () => { alive = false }
  }, [projectId])

  const createApiFinding = async (executionId: string, requestId: string, stepId?: string) => {
    try {
      const response = await fetch('/api/test-studio/api-findings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectId, executionId, requestId, ...(stepId ? { stepId } : {}) }) })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? '创建问题记录失败')
      setApiFindings(previous => [result.finding, ...previous.filter(item => item.id !== result.finding.id)])
      setSettingsMessage('失败证据已转为问题记录，并保留执行与请求版本来源。')
    } catch (error) { setSettingsMessage(error instanceof Error ? error.message : String(error)) }
  }

  const createCorrectionDraftAndRerun = async (finding: typeof apiFindings[number]) => {
    try {
      const sourceExecutionResponse = await fetch('/api/test-studio/history?id=' + encodeURIComponent(finding.executionId))
      const sourceExecutionResult = await sourceExecutionResponse.json()
      if (!sourceExecutionResponse.ok || !sourceExecutionResult.run) throw new Error(sourceExecutionResult.error ?? '读取原始执行记录失败')

      const revisionsResponse = await fetch('/api/test-studio/api-request-assets?projectId=' + encodeURIComponent(projectId) + '&assetId=' + encodeURIComponent(finding.requestAssetId))
      const revisionsResult = await revisionsResponse.json()
      if (!revisionsResponse.ok) throw new Error(revisionsResult.error ?? '读取原始请求版本失败')
      const sourceRevision = (revisionsResult.revisions ?? []).find((item: { version: number }) => item.version === finding.requestAssetVersion)
      let workflowRevision: { version: number; snapshot?: unknown } | undefined
      if (finding.apiWorkflowAssetId !== undefined || finding.apiWorkflowAssetVersion !== undefined) {
        if (!finding.apiWorkflowAssetId || !finding.apiWorkflowAssetVersion) throw new Error('问题记录缺少完整的工作流版本身份，已停止生成修正草稿。')
        const workflowResponse = await fetch('/api/test-studio/api-workflows?projectId=' + encodeURIComponent(projectId) + '&assetId=' + encodeURIComponent(finding.apiWorkflowAssetId))
        const workflowResult = await workflowResponse.json()
        if (!workflowResponse.ok) throw new Error(workflowResult.error ?? '读取原始工作流版本失败')
        workflowRevision = (workflowResult.revisions ?? []).find((item: { version: number }) => item.version === finding.apiWorkflowAssetVersion)
      }
      const correctionSource = resolveApiFindingCorrectionSource(finding, sourceRevision, workflowRevision)
      if (!correctionSource) throw new Error('找不到问题记录引用的精确请求/工作流版本，或步骤身份不匹配；已停止生成修正草稿。')
      const draftRequest = structuredClone(correctionSource.request) as ApiRequestCase & { derivedFromFindingId?: string; derivedFromRequestAssetId?: string; derivedFromRequestAssetVersion?: number }
      draftRequest.id = 'draft-' + crypto.randomUUID()
      draftRequest.name = draftRequest.name + '（修正草稿）'
      draftRequest.derivedFromFindingId = finding.id
      draftRequest.derivedFromRequestAssetId = finding.requestAssetId
      draftRequest.derivedFromRequestAssetVersion = finding.requestAssetVersion
      const draftResponse = await fetch('/api/test-studio/api-request-assets', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId, collectionId, sourceType: 'manual', sourceMetadata: { derivedFromFindingId: finding.id }, requests: [{ ...draftRequest, expectedVersion: 0 }] }) })
      const draftResult = await draftResponse.json()
      if (!draftResponse.ok) throw new Error(draftResult.error ?? '保存修正草稿失败')
      const savedDraft = draftResult.assets?.[0]
      if (!savedDraft) throw new Error('Host 未返回已保存的修正草稿。')
      setRequestAssets(previous => [...previous.filter(item => item.id !== savedDraft.id), savedDraft])
      const step = buildApiFindingCorrectionDraftStep(correctionSource, savedDraft.id)
      if (!step) throw new Error('无法完整恢复原始请求与工作流配置，已停止回归执行。')
      const rerunResponse = await fetch('/api/test-studio/workflow', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: '修正草稿回归：' + savedDraft.name, projectId, environmentId: environmentId || undefined,
          apiAssetId: savedDraft.id, apiAssetVersion: savedDraft.version, comparisonOfExecutionId: finding.executionId, steps: [step] }) })
      const rerunResult = await rerunResponse.json()
      if (!rerunResponse.ok) throw new Error(rerunResult.error ?? '修正草稿重新执行失败')
      setWorkflowOutput(JSON.stringify(rerunResult, null, 2))
      setApiRunComparison({ before: sourceExecutionResult.run, after: rerunResult.run,
        stepDiff: buildApiExecutionStepDiff(sourceExecutionResult.events ?? [], rerunResult.events ?? [], finding.stepIndex, finding.stepId) })
      await loadExecutionHistoryPage()
      setSettingsMessage('已创建独立修正草稿并完成重新执行；原始请求资产和问题来源版本保持不变。')
    } catch (error) { setSettingsMessage(error instanceof Error ? error.message : String(error)) }
  }

  const restoreFindingRequestRevision = async (finding: typeof apiFindings[number]) => {
    try {
      const response = await fetch('/api/test-studio/api-request-assets/restore', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId, assetId: finding.requestAssetId, version: finding.requestAssetVersion }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? '恢复历史请求版本失败')
      if (!result.asset) throw new Error('Host 未返回独立恢复草稿。')
      setRequestAssets(previous => [...previous.filter(item => item.id !== result.asset.id), result.asset])
      setSettingsMessage(`已从 ${finding.requestAssetId} v${finding.requestAssetVersion} 恢复为独立草稿 ${result.asset.id} v1；原始资产未修改。`)
    } catch (error) { setSettingsMessage(error instanceof Error ? error.message : String(error)) }
  }

  const updateApiFindingStatus = async (finding: typeof apiFindings[number]) => {
    const status = finding.status === 'open' ? 'resolved' : 'open'
    try {
      const response = await fetch('/api/test-studio/api-findings', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectId, id: finding.id, status }) })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? '更新问题状态失败')
      setApiFindings(previous => previous.map(item => item.id === finding.id ? result.finding : item))
    } catch (error) { setSettingsMessage(error instanceof Error ? error.message : String(error)) }
  }

  useEffect(() => {
    setSelectedWorkflowAssetId('')
    setWorkflowName('API 工作流')
    if (!projectId) { setWorkflowAssets([]); return }
    let alive = true
    void fetch('/api/test-studio/api-workflows?projectId=' + encodeURIComponent(projectId))
      .then(async response => { const result = await response.json(); if (!response.ok) throw new Error(result.error ?? '读取 API 工作流失败'); return result as { workflows?: typeof workflowAssets } })
      .then(result => { if (alive) setWorkflowAssets(result.workflows ?? []) })
      .catch(error => { if (alive) setSettingsMessage(error instanceof Error ? error.message : String(error)) })
    return () => { alive = false }
  }, [projectId])


  useEffect(() => {
    if (!projectId || !selectedWorkflowAssetId) { setWorkflowRevisionHistory([]); return }
    let alive = true
    void fetch('/api/test-studio/api-workflows?projectId=' + encodeURIComponent(projectId) + '&assetId=' + encodeURIComponent(selectedWorkflowAssetId))
      .then(async response => { const result = await response.json(); if (!response.ok) throw new Error(result.error ?? '读取工作流版本历史失败'); return result as { revisions?: typeof workflowRevisionHistory } })
      .then(result => { if (alive) setWorkflowRevisionHistory(result.revisions ?? []) })
      .catch(() => { if (alive) setWorkflowRevisionHistory([]) })
    return () => { alive = false }
  }, [projectId, selectedWorkflowAssetId, workflowAssets])

  const saveWorkflowAsset = async () => {
    if (!projectId) { setSettingsMessage('请选择项目后保存 API 工作流。'); return }
    try {
      const steps = JSON.parse(workflowJson) as unknown
      if (!Array.isArray(steps) || steps.length < 1 || steps.length > 100) throw new Error('工作流必须包含 1–100 个步骤。')
      setWorkflowAssetBusy(true)
      const existing = workflowAssets.find(item => item.id === selectedWorkflowAssetId)
      const response = await fetch('/api/test-studio/api-workflows', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId, ...(existing ? { id: existing.id } : {}), expectedVersion: existing?.version ?? 0, name: existing?.name ?? workflowName, steps }) })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? '保存 API 工作流失败')
      const saved = result.workflow as typeof workflowAssets[number]
      setWorkflowAssets(previous => [...previous.filter(item => item.id !== saved.id), saved])
      setSelectedWorkflowAssetId(saved.id)
      setSettingsMessage('已保存工作流 v' + saved.version + '，包含 ' + saved.steps.length + ' 个步骤和 ' + saved.requestAssetRefs.length + ' 个请求资产引用。')
    } catch (error) { setSettingsMessage(error instanceof Error ? error.message : String(error)) }
    finally { setWorkflowAssetBusy(false) }
  }
  const loadWorkflowAsset = () => {
    const asset = workflowAssets.find(item => item.id === selectedWorkflowAssetId)
    if (!asset) return
    setWorkflowName(asset.name)
    setWorkflowJson(JSON.stringify(asset.steps, null, 2))
    setSettingsMessage('已载入工作流 v' + asset.version + '；执行前请确认引用的请求资产版本仍然有效。')
  }

  const restoreWorkflowRevision = async () => {
    if (!projectId || !selectedWorkflowAssetId || !restoreWorkflowVersion) return
    try {
      setWorkflowAssetBusy(true)
      const response = await fetch('/api/test-studio/api-workflows/restore', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId, assetId: selectedWorkflowAssetId, version: Number(restoreWorkflowVersion) }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? '恢复历史工作流失败')
      const restored = result.workflow as typeof workflowAssets[number]
      const restoredRequests = (result.requestAssets ?? []) as Array<{id:string;version:number;request:ApiRequestCase}>
      setRequestAssets(previous => [...previous.filter(item => !restoredRequests.some(restoredRequest => restoredRequest.id === item.id)), ...restoredRequests])
      setWorkflowAssets(previous => [...previous.filter(item => item.id !== restored.id), restored])
      setSelectedWorkflowAssetId(restored.id)
      setWorkflowName(restored.name)
      setWorkflowJson(JSON.stringify(restored.steps, null, 2))
      setSettingsMessage('已从工作流 ' + result.restoredFrom.assetId + ' v' + result.restoredFrom.version + ' 恢复为独立草稿；' + restored.steps.length + ' 个步骤按原顺序保留，' + restoredRequests.length + ' 个请求版本已复制并重新绑定。原工作流与原请求资产未修改。')
    } catch (error) { setSettingsMessage(error instanceof Error ? error.message : String(error)) }
    finally { setWorkflowAssetBusy(false) }
  }

  useEffect(() => {
    if (!projectId) { setRequestAssets([]); return }
    let alive = true
    void fetch(`/api/test-studio/api-request-assets?projectId=${encodeURIComponent(projectId)}&collectionId=${encodeURIComponent(collectionId)}`)
      .then(async response => { const result = await response.json(); if (!response.ok) throw new Error(result.error ?? '读取 API 请求集合失败'); return result as { assets?: Array<{ id: string; version: number; request: ApiRequestCase }> } })
      .then(result => { if (!alive) return; const assets = result.assets ?? []; setRequestAssets(assets); props.onReplace(assets.map(item => item.request)) })
      .catch(error => { if (alive) setSettingsMessage(error instanceof Error ? error.message : String(error)) })
    return () => { alive = false }
  }, [projectId])

  useEffect(() => {
    if (!projectId || !request) { setAssetHistory([]); return }
    let alive = true
    void fetch(`/api/test-studio/api-request-assets?projectId=${encodeURIComponent(projectId)}&assetId=${encodeURIComponent(request.id)}`)
      .then(async response => { const result = await response.json(); if (!response.ok) throw new Error(result.error ?? '读取请求版本历史失败'); return result as { revisions?: typeof assetHistory } })
      .then(result => { if (alive) setAssetHistory(result.revisions ?? []) })
      .catch(() => { if (alive) setAssetHistory([]) })
    return () => { alive = false }
  }, [projectId, request?.id, requestAssets])

  const saveRequestCollection = async () => {
    if (!projectId || !props.requests.length) { setSettingsMessage('请选择项目并至少准备一个 API 请求。'); return }
    setAssetBusy(true)
    try {
      const sourceType = props.requests.every(item => item.source.format === 'har' && item.source.entryIndex < 0) ? 'manual'
        : props.requests.some(item => item.source.format === 'openapi') ? 'openapi' : 'har'
      const response = await fetch('/api/test-studio/api-request-assets', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId, collectionId, sourceType, sourceMetadata: {
          importedCount: props.requests.length,
          sourceReferences: props.requests.map(item => ({ requestId: item.id, ...item.source })),
        }, requests: props.requests.map(item => ({
          ...item,
          // Optimistic concurrency token: zero means create-only; otherwise the
          // version observed when this collection was loaded must still be current.
          expectedVersion: requestAssets.find(asset => asset.id === item.id)?.version ?? 0,
        })) }) })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? '保存 API 请求集合失败')
      setRequestAssets(result.assets ?? [])
      setSettingsMessage(`已保存 ${result.assets?.length ?? 0} 个 API 请求资产；再次保存将递增版本。`)
    } catch (error) { setSettingsMessage(error instanceof Error ? error.message : String(error)) }
    finally { setAssetBusy(false) }
  }
  const deleteSelectedRequestAsset = async () => {
    if (!request || !projectId) return
    try {
      const response = await fetch('/api/test-studio/api-request-assets', { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectId, id: request.id, expectedVersion: requestAssets.find(asset => asset.id === request.id)?.version }) })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? '删除 API 请求资产失败')
      setRequestAssets(previous => previous.filter(item => item.id !== request.id))
      props.onReplace(props.requests.filter(item => item.id !== request.id))
      props.onSelect(Math.max(0, props.selectedIndex - 1))
      setSettingsMessage('请求资产已删除。')
    } catch (error) { setSettingsMessage(error instanceof Error ? error.message : String(error)) }
  }

  useEffect(() => {
    const steps = props.requests.map(item => ({
      id: item.id, method: item.method, url: item.url,
      headers: Object.fromEntries(item.headers.filter(header => !header.redacted).map(header => {
        const secret = /^\{\{secret:([a-z0-9-]+)\}\}$/.exec(header.value)
        return [header.name, secret ? { $secret: secret[1] } : header.value]
      })),
      ...(item.body?.text ? { body: item.body.text } : {}),
      ...(item.expectedResponse?.status ? { expectedStatus: item.expectedResponse.status } : {}),
    }))
    setWorkflowJson(JSON.stringify(steps, null, 2))
  }, [props.requests])

  const saveEnvironment = async () => {
    try {
      const variables = JSON.parse(environmentVariables) as Record<string, unknown>
      const id = environmentId || `env-${Date.now()}`
      const response = await fetch('/api/test-studio/environments', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, name: environmentName, baseUrl, variables }) })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? '环境保存失败')
      const saved = result.environment as typeof environments[number]
      setEnvironments(previous => [...previous.filter(item => item.id !== saved.id), saved])
      setEnvironmentId(saved.id); setSettingsMessage('环境已安全保存（仅保存凭据引用，不保存密钥明文）')
    } catch (error) { setSettingsMessage(error instanceof Error ? error.message : String(error)) }
  }
  const saveSecret = async () => {
    try {
      const response = await fetch('/api/test-studio/secrets', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: secretName, value: secretValue }) })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? '凭据保存失败')
      setSecrets(previous => [...previous.filter(item => item.id !== result.secret.id), result.secret])
      setSecretValue(''); setSettingsMessage(`凭据“${secretName}”已写入 Harness 凭据库；请在环境变量中引用 $secret`) 
    } catch (error) { setSettingsMessage(error instanceof Error ? error.message : String(error)) }
  }
  const deleteSecret = async (id: string) => {
    try {
      const response = await fetch('/api/test-studio/secrets/delete', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id }) })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? '凭据删除失败')
      setSecrets(previous => previous.filter(item => item.id !== id))
      setSettingsMessage('凭据已删除；请检查是否仍被环境变量或工作流引用')
    } catch (error) { setSettingsMessage(error instanceof Error ? error.message : String(error)) }
  }
  const deleteEnvironment = async () => {
    if (!environmentId) return
    try {
      const response = await fetch('/api/test-studio/environments/delete', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: environmentId }) })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? '环境删除失败')
      setEnvironments(previous => previous.filter(item => item.id !== environmentId))
      setEnvironmentId(''); setSettingsMessage('环境已删除')
    } catch (error) { setSettingsMessage(error instanceof Error ? error.message : String(error)) }
  }
  const loadHistoryDetail = async (id: string) => {
    setSelectedHistoryId(id)
    setHistoryDetailError('')
    setHistoryDetailView(null)
    setHistoryRunDiff(null)
    try {
      const response = await fetch(`/api/test-studio/history?id=${encodeURIComponent(id)}`)
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? '读取执行详情失败')
      setHistoryDetail(JSON.stringify(result, null, 2))
      const currentView = buildApiExecutionHistoryView(result)
      if (!currentView) {
        setHistoryDetailView(null)
        setHistoryDetailError('执行详情已返回，但事件结构无法解析；原始脱敏数据仍可查看。')
        return
      }
      setHistoryDetailView(currentView ?? null)
      if (currentView?.comparisonOfExecutionId) {
        try {
          const previousResponse = await fetch('/api/test-studio/history?id=' + encodeURIComponent(currentView.comparisonOfExecutionId))
          const previousResult = await previousResponse.json()
          if (previousResponse.ok) {
            const previousView = buildApiExecutionHistoryView(previousResult)
            setHistoryRunDiff(buildApiExecutionRunDiff(previousView, currentView) ?? null)
          }
        } catch { setHistoryRunDiff(null) }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setHistoryDetail(message)
      setHistoryDetailError(message)
      setHistoryDetailView(null)
    }
  }

  const loadFindingProvenance = async (finding: typeof apiFindings[number]) => {
    setFindingProvenanceDetail('正在读取问题来源的历史快照与执行事件…')
    try {
      const requestUrl = `/api/test-studio/api-request-assets?projectId=${encodeURIComponent(projectId)}&assetId=${encodeURIComponent(finding.requestAssetId)}`
      const requestResponse = await fetch(requestUrl)
      const requestResult = await requestResponse.json()
      if (!requestResponse.ok) throw new Error(requestResult.error ?? '读取请求资产历史失败')
      let workflowRevisions: Array<{version:number;snapshot?:{name?:string;steps?:unknown[];requestAssetRefs?:Array<{id:string;version:number}>}}> = []
      if (finding.apiWorkflowAssetId) {
        const workflowResponse = await fetch(`/api/test-studio/api-workflows?projectId=${encodeURIComponent(projectId)}&assetId=${encodeURIComponent(finding.apiWorkflowAssetId)}`)
        const workflowResult = await workflowResponse.json()
        if (!workflowResponse.ok) throw new Error(workflowResult.error ?? '读取工作流历史失败')
        workflowRevisions = workflowResult.revisions ?? []
      }
      const executionResponse = await fetch(`/api/test-studio/history?id=${encodeURIComponent(finding.executionId)}`)
      const execution = executionResponse.ok ? await executionResponse.json() : undefined
      const provenance = resolveApiFindingProvenance({
        finding,
        requestRevisions: requestResult.revisions ?? [],
        workflowRevisions,
        execution,
      })
      setFindingProvenanceDetail(JSON.stringify({
        findingId: finding.id,
        executionId: finding.executionId,
        stepIndex: finding.stepIndex,
        requestAsset: { id: finding.requestAssetId, version: finding.requestAssetVersion, missing: provenance.requestRevisionMissing, snapshot: provenance.requestRevision?.snapshot ?? null },
        workflowAsset: finding.apiWorkflowAssetId ? { id: finding.apiWorkflowAssetId, version: finding.apiWorkflowAssetVersion, missing: provenance.workflowRevisionMissing, name: provenance.workflowRevision?.snapshot?.name ?? null, step: provenance.workflowStep } : null,
        execution: { missing: provenance.executionMissing, event: provenance.executionEvent },
        recovery: [
          ...(provenance.requestRevisionMissing ? ['原请求版本不可用：不能用当前版本冒充历史版本；请从备份恢复或保留该问题记录作为不可复现证据。'] : []),
          ...(provenance.workflowRevisionMissing ? ['原工作流版本不可用：无法可靠定位历史步骤，禁止按当前工作流猜测。'] : []),
          ...(provenance.executionMissing ? ['原始执行记录不可用：无法还原事件与断言证据。'] : []),
        ],
      }, null, 2))
    } catch (error) { setFindingProvenanceDetail(error instanceof Error ? error.message : String(error)) }
  }

  const runWorkflow = async () => {
    setWorkflowBusy(true); setWorkflowOutput('工作流执行中…')
    const controller = new AbortController()
    workflowAbortRef.current = controller
    try {
      const steps = JSON.parse(workflowJson) as unknown
      const savedWorkflow = workflowAssets.find(item => item.id === selectedWorkflowAssetId)
      if (!savedWorkflow || JSON.stringify(savedWorkflow.steps) !== JSON.stringify(steps)) throw new Error('请先保存当前工作流内容，再执行以确保历史记录关联正确版本。')
      const response = await fetch('/api/test-studio/workflow', { method: 'POST', signal: controller.signal, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: savedWorkflow.name, projectId, environmentId: environmentId || undefined, apiWorkflowAssetId: savedWorkflow.id, apiWorkflowAssetVersion: savedWorkflow.version, steps }) })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? `Host returned HTTP ${response.status}`)
      setWorkflowOutput(JSON.stringify(result, null, 2))
      await loadExecutionHistoryPage()
    } catch (error) { setWorkflowOutput(error instanceof DOMException && error.name === 'AbortError' ? '已发送取消请求；Host 正在结束当前请求并保存执行状态。' : `执行失败：${error instanceof Error ? error.message : String(error)}`) }
    finally { workflowAbortRef.current = null; setWorkflowBusy(false) }
  }
  const runSelectedRequest = async () => {
    if (!request || !projectId) { setSettingsMessage('请选择一个测试项目，单请求执行结果才能进入项目历史和报告。'); return }
    try {
      const assertions = JSON.parse(assertionsJson) as unknown
      if (!Array.isArray(assertions)) throw new Error('响应断言必须是 JSON 数组。')
      const asset = requestAssets.find(item => item.id === request.id)
      if (!asset || JSON.stringify(asset.request) !== JSON.stringify(request)) throw new Error('请求内容有未保存修改；请先保存请求集合，再执行以确保历史记录关联正确版本。')
      await props.onRun(request, projectId, environmentId, assertions, asset.version)
      await loadExecutionHistoryPage()
    } catch (error) { setSettingsMessage(error instanceof Error ? error.message : String(error)) }
  }
  const savedSelectedAsset = requestAssets.find(item => item.id === request?.id)
  const selectedWorkflowAsset = workflowAssets.find(item => item.id === selectedWorkflowAssetId)
  const workflowIsSaved = Boolean(selectedWorkflowAsset && JSON.stringify(selectedWorkflowAsset.steps) === (() => {
    try { return JSON.stringify(JSON.parse(workflowJson)) } catch { return '' }
  })())
  const selectedRequestIsSaved = Boolean(request && savedSelectedAsset && JSON.stringify(savedSelectedAsset.request) === JSON.stringify(request))
  const update = (patch: Partial<ApiRequestCase>) => { if (request) props.onChange({ ...request, ...patch }) }
  return <div className={css.content}>
    <section className={css.apiToolbar}>
      <div><span className={css.sectionKicker}>API WORKSPACE</span><h2>请求集合</h2><p>HAR 导入、请求编辑与 Host 侧安全回放</p></div>
      <div className={css.apiActions}>
        <label className={css.secondaryButton}>导入 HAR / OpenAPI JSON<input type="file" accept=".har,.json,application/json" onChange={props.onImport} /></label>
        <button className={css.secondaryButton} type="button" onClick={props.onNew}>新建请求</button>
        <button className={css.secondaryButton} type="button" disabled={!projectId || !props.requests.length || assetBusy} onClick={() => void saveRequestCollection()}>{assetBusy ? '保存中…' : '保存请求集合'}</button>
        <button className={css.primaryButton} type="button" disabled={!request || props.busy || !projectId || !selectedRequestIsSaved} onClick={() => void runSelectedRequest()}>{props.busy ? '执行中…' : '执行请求并保存记录'}</button>
      </div>
    </section>
    <section className={css.apiWorkspace}>
      <aside className={css.requestList}>
        <div className={css.listHeading}>请求列表 <span>{props.requests.length} · 已保存 {requestAssets.length}</span></div>
        {props.requests.length === 0 ? <div className={css.apiEmpty}>尚无请求<br/>导入 HAR 或新建请求</div> : props.requests.map((item, index) =>
          <button type="button" key={item.id} onClick={() => props.onSelect(index)} className={`${css.requestItem} ${index === props.selectedIndex ? css.requestSelected : ''}`}>
            <strong>{item.method}</strong><span>{item.name}</span>{item.reviewRequired && <i title="需要人工检查">!</i>}
          </button>)}
      </aside>
      <div className={css.requestEditor}>
        {!request ? <div className={css.apiEmpty}>选择一个请求开始编辑</div> : <>
          <div className={css.requestName}>{request.name} <button className={css.secondaryButton} type="button" onClick={() => void deleteSelectedRequestAsset()} disabled={!requestAssets.some(item => item.id === request.id)}>删除已保存请求</button></div>
          <p className={css.apiStatus}>资产版本：{requestAssets.find(item => item.id === request.id)?.version ?? '未保存'} · 历史版本：{assetHistory.map(item => `v${item.version}`).join('、') || '暂无'}</p>
          <div className={css.urlRow}>
            <select aria-label="HTTP Method" value={request.method} onChange={event => update({ method: event.target.value })}>{['GET','POST','PUT','PATCH','DELETE','HEAD','OPTIONS'].map(method => <option key={method}>{method}</option>)}</select>
            <input aria-label="Request URL" value={request.url} onChange={event => update({ url: event.target.value })} />
          </div>
          <div className={css.editorField}><label>Headers（每行一个 Name: Value）</label>
            <textarea rows={5} value={request.headers.map(header => `${header.name}: ${header.value}`).join('\n')} onChange={event => update({ headers: event.target.value.split('\n').filter(Boolean).map(line => { const split = line.indexOf(':'); return split < 0 ? { name: line.trim(), value: '' } : { name: line.slice(0, split).trim(), value: line.slice(split + 1).trim() } }) })} />
          </div>
          <div className={css.editorField}><label>Request Body</label><textarea rows={7} value={request.body?.text ?? ''} placeholder="JSON / text request body" onChange={event => update({ body: { mimeType: 'application/json', text: event.target.value, redacted: false } })} /></div>
          <div className={css.editorField}><label>预期 HTTP 状态码</label><input type="number" min="100" max="599" value={request.expectedResponse?.status ?? 200} onChange={event => update({ expectedResponse: { status: Number(event.target.value) } })} /></div>
          <div className={css.editorField}><label>额外响应断言 JSON（status / header / json）</label><textarea rows={5} spellCheck={false} aria-label="响应断言 JSON" value={assertionsJson} onChange={event => setAssertionsJson(event.target.value)} placeholder='[{"id":"body-id","source":"json","path":"$.data.id","operator":"exists"}]' /></div>
          {request.warnings.length > 0 && <div className={css.apiWarning}>{request.warnings.join('；')}。敏感字段已脱敏，请人工检查并重新填写。</div>}
        </>}
      </div>
      <aside className={css.responsePane}><div className={css.listHeading}>执行结果</div><div className={css.apiStatus}>{props.status}</div><pre>{props.response || '尚无响应。请求将在 Desktop Host 进程执行；只有 Host 管理员配置了允许访问的 Origin 才会放行。'}</pre></aside>
    </section>
    <section className={css.panelCard}>
      <div className={css.panelTitle}><h2>环境与凭据</h2><span>HOST-SECURED</span></div>
      <div className={css.editorGrid}>
        <div className={css.editorField}><label>当前环境</label><select aria-label="当前环境" value={environmentId} onChange={event => {
          const selected = environments.find(item => item.id === event.target.value)
          setEnvironmentId(event.target.value)
          if (selected) { setEnvironmentName(selected.name); setBaseUrl(selected.baseUrl ?? ''); setEnvironmentVariables(JSON.stringify(selected.variables ?? {}, null, 2)) }
        }}><option value="">不使用环境</option>{environments.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></div>
        <div className={css.editorField}><label>环境名称</label><input value={environmentName} onChange={event => setEnvironmentName(event.target.value)} /></div>
        <div className={css.editorField}><label>Base URL（可选）</label><input value={baseUrl} onChange={event => setBaseUrl(event.target.value)} placeholder="https://api.example.com" /></div>
        <div className={css.editorField}><label>环境变量 JSON（敏感值使用 {`{ "$secret": "凭据ID" }`}）</label><textarea rows={4} value={environmentVariables} onChange={event => setEnvironmentVariables(event.target.value)} /></div>
        <div className={css.apiActions}><button className={css.secondaryButton} type="button" onClick={() => { setEnvironmentId(''); setEnvironmentName('新环境'); setBaseUrl(''); setEnvironmentVariables('{}') }}>新建环境</button><button className={css.primaryButton} type="button" onClick={() => void saveEnvironment()}>保存环境</button><button className={css.secondaryButton} type="button" disabled={!environmentId} onClick={() => void deleteEnvironment()}>删除环境</button></div>
      </div>
      <div className={css.editorGrid}>
        <div className={css.editorField}><label>凭据名称</label><input value={secretName} onChange={event => setSecretName(event.target.value)} /></div>
        <div className={css.editorField}><label>凭据值（仅本次输入，不回显）</label><input type="password" autoComplete="new-password" value={secretValue} onChange={event => setSecretValue(event.target.value)} placeholder="输入 Token / API Key / Cookie" /></div>
        <div className={css.apiActions}><button className={css.secondaryButton} type="button" disabled={!secretValue} onClick={() => void saveSecret()}>保存到安全凭据库</button><span>{secrets.length} 个凭据引用</span></div>
      </div>
      {secrets.length > 0 && <div className={css.secretList}>{secrets.map(item => <div key={item.id}><span>{item.name} · Header: {'{{secret:'}{item.id}{'}}'} · JSON: {'{\"$secret\":\"'}{item.id}{'\"}'}</span><button className={css.secondaryButton} type="button" onClick={() => void deleteSecret(item.id)}>删除</button></div>)}</div>}
      {settingsMessage && <p className={css.apiStatus}>{settingsMessage}</p>}
    </section>
    <section className={css.panelCard}>
      <div className={css.panelTitle}><h2>多接口工作流</h2><span>SEQUENTIAL EXECUTION</span></div>
      <p>默认将左侧请求按顺序组成工作流。可在 JSON 中补充 assertions 与 extract，例如从第一步提取 token，再由后续请求通过 ${'${token}'} 引用；Header 凭据引用格式为 {'{{secret:凭据ID}}'}。断言使用 source=status/header/json，提取使用 {'extract: [{ name, path }]'}。</p>
      <div className={css.editorField}><label>关联测试项目（单请求执行必须选择）</label><select aria-label="关联测试项目" value={projectId} onChange={event => setProjectId(event.target.value)}><option value="">请选择项目</option>{projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}</select></div><p className={css.apiStatus}>单请求执行必须关联项目；执行记录将保存到该项目，并出现在报告中心。</p>
      <div className={css.editorField}><label>工作流名称</label><input aria-label="工作流名称" value={workflowName} onChange={event => setWorkflowName(event.target.value)} maxLength={240} /></div><div className={css.editorField}><label>已保存工作流版本</label><div className={css.urlRow}><select aria-label="已保存 API 工作流" value={selectedWorkflowAssetId} onChange={event => setSelectedWorkflowAssetId(event.target.value)}><option value="">新建工作流 / 选择已有</option>{workflowAssets.map(item => <option key={item.id} value={item.id}>{item.name} · v{item.version}</option>)}</select><button className={css.secondaryButton} type="button" disabled={!selectedWorkflowAssetId} onClick={loadWorkflowAsset}>载入版本</button><select aria-label="恢复历史工作流版本" value={restoreWorkflowVersion} onChange={event => setRestoreWorkflowVersion(event.target.value)} disabled={!selectedWorkflowAssetId || workflowRevisionHistory.length === 0}><option value="">选择历史版本恢复</option>{workflowRevisionHistory.map(item => <option key={item.version} value={String(item.version)}>v{item.version}</option>)}</select><button className={css.secondaryButton} type="button" disabled={workflowAssetBusy || !projectId || !selectedWorkflowAssetId || !restoreWorkflowVersion} onClick={() => void restoreWorkflowRevision()}>恢复为独立工作流草稿</button><button className={css.secondaryButton} type="button" disabled={workflowAssetBusy || !projectId} onClick={() => void saveWorkflowAsset()}>{workflowAssetBusy ? "保存中…" : "保存工作流版本"}</button></div><p className={css.apiStatus}>当前历史版本：{workflowRevisionHistory.map(item => "v" + item.version).join("、") || "暂无"}</p></div><div className={css.editorField}>
        <label>从已保存请求资产添加步骤</label>
        <p className={css.apiStatus}>仅能添加当前项目已保存的请求资产；每个步骤固定引用该资产的当前版本，保存和执行时由 Host 再次校验。</p>
        <div className={css.capabilityList}>
          {requestAssets.map(asset => <div className={css.historyItem} key={asset.id}>
            <span className={css.capabilityDot} /><span><strong>{asset.request.method} · {asset.request.name}</strong><small>{asset.request.url} · 请求资产 v{asset.version}</small></span>
            <button className={css.secondaryButton} type="button" disabled={workflowAssetBusy || !projectId} onClick={() => {
              try {
                const current = JSON.parse(workflowJson) as Array<Record<string, unknown>>
                const source = asset.request
                const headers = Object.fromEntries(source.headers.filter(header => !header.redacted).map(header => {
                  const secret = /^\{\{secret:([a-z0-9-]+)\}\}$/.exec(header.value)
                  return [header.name, secret ? { $secret: secret[1] } : header.value]
                }))
                const step = { id: source.id, stepId: 'step-' + crypto.randomUUID(), method: source.method, url: source.url, headers,
                  ...(source.body?.text ? { body: source.body.text } : {}),
                  ...(source.expectedResponse?.status ? { expectedStatus: source.expectedResponse.status } : {}) }
                setWorkflowJson(JSON.stringify([...current, step], null, 2))
                setSettingsMessage('已添加独立工作流步骤（引用同一请求资产）；可重复添加并分别配置断言。保存后生效。')
              } catch (error) { setSettingsMessage(error instanceof Error ? error.message : '当前工作流 JSON 无效，请先修复高级编辑内容。') }
            }}>添加步骤</button>
          </div>)}
          {requestAssets.length === 0 && <p>请先保存至少一个 API 请求资产。</p>}
        </div>
      </div>
      {(() => {
        let steps: Array<Record<string, unknown>> = []
        let parseError = ''
        try {
          const value = JSON.parse(workflowJson) as unknown
          if (!Array.isArray(value) || value.some(item => !item || typeof item !== 'object' || Array.isArray(item))) throw new Error('步骤必须是 JSON 对象数组。')
          steps = value as Array<Record<string, unknown>>
        } catch (error) { parseError = error instanceof Error ? error.message : String(error) }
        const selectedEnvironment = environments.find(item => item.id === environmentId)
        const initialVariables = new Set<string>([...(selectedEnvironment?.baseUrl ? ['baseUrl'] : []), ...Object.keys(selectedEnvironment?.variables ?? {})])
        const extractedAt = new Map<string, number>()
        steps.forEach((item, index) => {
          const extractions = Array.isArray(item.extract) ? item.extract : []
          extractions.forEach(extraction => {
            if (extraction && typeof extraction === 'object' && typeof (extraction as { name?: unknown }).name === 'string' && !extractedAt.has((extraction as { name: string }).name)) extractedAt.set((extraction as { name: string }).name, index)
          })
        })
        const dependencyState = steps.map((item, index) => {
          const available = new Set(initialVariables)
          for (let previous = 0; previous < index; previous += 1) {
            const extractions = Array.isArray(steps[previous]?.extract) ? steps[previous]!.extract as Array<{ name?: unknown }> : []
            extractions.forEach(extraction => { if (typeof extraction.name === 'string') available.add(extraction.name) })
          }
          const sources = [item.url, item.body, ...Object.values(item.headers && typeof item.headers === 'object' ? item.headers as Record<string, unknown> : {})]
          const references = [...new Set(sources.filter((value): value is string => typeof value === 'string').flatMap(value => [...value.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_.-]*)\}/g)].map(match => match[1]!)))]
          const unresolved = references.filter(name => !available.has(name))
          const outputs = (Array.isArray(item.extract) ? item.extract : []).flatMap(extraction => extraction && typeof extraction === 'object' && typeof (extraction as { name?: unknown }).name === 'string' ? [(extraction as { name: string }).name] : [])
          return { references, unresolved, outputs, future: unresolved.filter(name => extractedAt.has(name) && extractedAt.get(name)! >= index) }
        })
        const updateStep = (index: number, patch: Record<string, unknown>) => {
          const next = [...steps]
          next[index] = { ...next[index], ...patch }
          setWorkflowJson(JSON.stringify(next, null, 2))
        }
        const moveStep = (index: number, offset: number) => {
          const target = index + offset
          if (target < 0 || target >= steps.length) return
          const next = [...steps]
          ;[next[index], next[target]] = [next[target]!, next[index]!]
          setWorkflowJson(JSON.stringify(next, null, 2))
        }
        return <div className={css.editorField}>
          <label>可视化步骤编排 · {steps.length} 步</label>
          {parseError ? <p className={css.apiWarning}>无法显示可视化步骤：{parseError}。请检查高级 JSON。</p> : steps.map((step, index) => {
            const asset = requestAssets.find(item => item.id === step.id)
            return <article className={css.panelCard} key={String(step.id) + ':' + index}>
              <div className={css.panelTitle}><h3>步骤 {index + 1} · {String(step.method ?? '')} {String(step.url ?? '')}</h3><span>{asset ? '请求资产 v' + asset.version : '引用待校验'}</span></div>
              <div className={css.apiActions}>
                <button className={css.secondaryButton} type="button" disabled={index === 0} onClick={() => moveStep(index, -1)}>上移</button>
                <button className={css.secondaryButton} type="button" disabled={index === steps.length - 1} onClick={() => moveStep(index, 1)}>下移</button>
                <button className={css.secondaryButton} type="button" onClick={() => setWorkflowJson(JSON.stringify(steps.filter((_item, itemIndex) => itemIndex !== index), null, 2))}>移除步骤</button>
              </div>
              <p className={css.apiStatus}>请求：{asset?.request.name ?? '未匹配当前项目的请求资产'} · {String(step.method ?? '')} {String(step.url ?? '')}</p>
              <p className={css.apiStatus}>变量依赖：{dependencyState[index]!.references.length ? dependencyState[index]!.references.map(name => '${' + name + '}').join('、') : '无'} · 本步提取：{dependencyState[index]!.outputs.join('、') || '无'}</p>
              {dependencyState[index]!.unresolved.length > 0 && <p className={css.apiWarning}>执行前校验：{dependencyState[index]!.future.length > 0 ? '引用了尚未提取的变量 ' + dependencyState[index]!.future.join('、') : '存在未定义变量 ' + dependencyState[index]!.unresolved.join('、')}。</p>}
              <div className={css.editorField}><label>响应断言 JSON（status / header / json）</label><textarea rows={3} spellCheck={false} aria-label={'步骤 ' + (index + 1) + ' 响应断言'} value={stepEditorDrafts[String(step.id) + ':assertions'] ?? JSON.stringify(step.assertions ?? [], null, 2)} onChange={event => setStepEditorDrafts(previous => ({ ...previous, [String(step.id) + ':assertions']: event.target.value }))} onBlur={event => { try { const value = JSON.parse(event.target.value) as unknown; if (!Array.isArray(value)) throw new Error(); updateStep(index, { assertions: value }); setStepEditorDrafts(previous => { const next = { ...previous }; delete next[String(step.id) + ':assertions']; return next }) } catch { setSettingsMessage('步骤断言 JSON 无效；未保存该编辑。') } }} placeholder='[{"id":"check-status","source":"status","operator":"equals","expected":200}]' /></div>
              <div className={css.editorField}><label>响应变量提取 JSON（JSONPath）</label><textarea rows={2} spellCheck={false} aria-label={'步骤 ' + (index + 1) + ' 变量提取'} value={stepEditorDrafts[String(step.id) + ':extract'] ?? JSON.stringify(step.extract ?? [], null, 2)} onChange={event => setStepEditorDrafts(previous => ({ ...previous, [String(step.id) + ':extract']: event.target.value }))} onBlur={event => { try { const value = JSON.parse(event.target.value) as unknown; if (!Array.isArray(value)) throw new Error(); updateStep(index, { extract: value }); setStepEditorDrafts(previous => { const next = { ...previous }; delete next[String(step.id) + ':extract']; return next }) } catch { setSettingsMessage('步骤变量提取 JSON 无效；未保存该编辑。') } }} placeholder='[{"name":"token","path":"$.data.token"}]' /></div>
              <p className={css.apiStatus}>后续步骤可在 URL、Header 或 Body 中使用 ${'{'}变量名${'}'}（例如 ${'{'}token${'}'}）；只允许已提取的标量变量。</p>
            </article>
          })}
        </div>
      })()}
      <details className={css.editorField}>
        <summary>高级模式：编辑完整工作流 JSON</summary>
        <textarea rows={12} spellCheck={false} aria-label="高级工作流 JSON" value={workflowJson} onChange={event => setWorkflowJson(event.target.value)} />
      </details>
      <div className={css.apiActions}><button className={css.primaryButton} type="button" disabled={workflowBusy || !props.requests.length || !workflowIsSaved} onClick={() => void runWorkflow()}>{workflowBusy ? '工作流执行中…' : `执行工作流（${props.requests.length} 步）`}</button><button className={css.secondaryButton} type="button" disabled={!workflowBusy} onClick={() => workflowAbortRef.current?.abort()}>取消执行</button><span>顺序执行 · 变量提取 · JSON 断言 · Host 网络策略</span></div>
      {(() => {
        if (!workflowOutput) return <p>执行后将在此展示逐步骤报告。</p>
        let report: { run?: { id?: string; status?: string; message?: string; total?: number; passed?: number; failed?: number; durationMs?: number }; events?: Array<{ type?: string; status?: string; message?: string; data?: Record<string, unknown> }> } | undefined
        try { report = JSON.parse(workflowOutput) as typeof report } catch { return <pre>{workflowOutput}</pre> }
        if (!report?.run || !Array.isArray(report.events)) return <pre>{workflowOutput}</pre>
        const stepEvents = report.events.filter(event => event.type === 'assertion' && event.data && typeof event.data.requestId === 'string')
        return <div className={css.capabilityList} aria-label="API 工作流执行报告">
          <div className={css.panelTitle}><h3>{report.run.status ?? 'unknown'} · {report.run.message ?? '工作流执行结束'}</h3><span>{report.run.passed ?? 0}/{report.run.total ?? stepEvents.length} 通过 · {report.run.durationMs ?? 0} ms</span></div>
          {stepEvents.map((event, index) => {
            const data = event.data ?? {}
            const assertions = Array.isArray(data.assertions) ? data.assertions as Array<{ id?: string; passed?: boolean; message?: string; actual?: unknown; expected?: unknown }> : []
            const responseHeaders = data.responseHeaders && typeof data.responseHeaders === 'object' ? data.responseHeaders as Record<string, unknown> : {}
            const responseBody = typeof data.responseBody === 'string' ? data.responseBody : ''
            const extracted = Array.isArray(data.extractedVariableNames) ? data.extractedVariableNames.filter((name): name is string => typeof name === 'string') : []
            return <article className={css.panelCard} key={String(data.requestId) + ':' + index}>
              <div className={css.panelTitle}><h3>步骤 {index + 1} · {String(data.requestId)}</h3><span>{data.passed === true ? '通过' : '失败'} · HTTP {String(data.actualStatus ?? '-')} · {String(data.durationMs ?? 0)} ms</span></div>
              <p className={css.apiStatus}>断言：{assertions.length} 项 · {assertions.filter(item => item.passed).length} 项通过</p>
              {assertions.map(item => <p className={item.passed ? css.apiStatus : css.apiWarning} key={item.id ?? item.message}>{item.passed ? '✓' : '✕'} {item.message ?? item.id ?? '断言'} · 实际值：{JSON.stringify(item.actual) ?? 'undefined'}{item.expected !== undefined ? ' · 预期：' + JSON.stringify(item.expected) : ''}</p>)}
              <p className={css.apiStatus}>提取变量：{extracted.length ? extracted.join('、') : '无（仅显示变量名，不显示值）'}</p>
              {data.passed !== true && report.run.id && <div className={css.apiActions}><button className={css.secondaryButton} type="button" onClick={() => void createApiFinding(report!.run!.id!, String(data.requestId), typeof data.stepId === 'string' ? data.stepId : undefined)}>将失败步骤转为问题记录</button></div>}
              <details><summary>响应详情（已脱敏）</summary><p>响应头</p><pre>{JSON.stringify(responseHeaders, null, 2)}</pre><p>响应体</p><pre>{responseBody || '（空响应）'}</pre></details>
            </article>
          })}
          {report.events.filter(event => event.type === 'error').map((event, index) => <p className={css.apiWarning} key={'error:' + index}>执行错误：{event.message}</p>)}
        </div>
      })()}
    </section>
    {apiRunComparison && <section className={css.panelCard} aria-label="API 修正前后执行对比">
      <div className={css.panelTitle}><h2>修正前后回归对比</h2><span>EXECUTION DIFF</span></div>
      <div className={css.capabilityList}>
        <article className={css.historyItem}><span className={css.capabilityDot} /><span><strong>修正前 · {apiRunComparison.before.status}</strong><small>{apiRunComparison.before.id} · {apiRunComparison.before.passed}/{apiRunComparison.before.total} 通过 · 失败 {apiRunComparison.before.failed} · {apiRunComparison.before.durationMs} ms · {apiRunComparison.before.message}</small></span></article>
        <article className={css.historyItem}><span className={css.capabilityDot} /><span><strong>修正后 · {apiRunComparison.after.status}</strong><small>{apiRunComparison.after.id} · {apiRunComparison.after.passed}/{apiRunComparison.after.total} 通过 · 失败 {apiRunComparison.after.failed} · {apiRunComparison.after.durationMs} ms · {apiRunComparison.after.message}</small></span></article>
      </div>
      {apiRunComparison.stepDiff ? <div className={css.capabilityList}>
        <article className={css.historyItem}><span className={css.capabilityDot} /><span><strong>失败步骤对比 · {apiRunComparison.stepDiff.before.requestId} → {apiRunComparison.stepDiff.after.requestId}</strong><small>HTTP {apiRunComparison.stepDiff.before.actualStatus ?? '—'} → {apiRunComparison.stepDiff.after.actualStatus ?? '—'} · {apiRunComparison.stepDiff.before.passed ? '原始步骤通过' : '原始步骤失败'} → {apiRunComparison.stepDiff.after.passed ? '修正后通过' : '修正后失败'} · {apiRunComparison.stepDiff.before.durationMs ?? '—'} ms → {apiRunComparison.stepDiff.after.durationMs ?? '—'} ms</small></span></article>
        {apiRunComparison.stepDiff.assertions.map(assertion => <article className={css.historyItem} key={assertion.id + ':' + assertion.occurrence}><span className={css.capabilityDot} /><span><strong>断言 {assertion.id}{assertion.occurrence > 1 ? '（第 ' + assertion.occurrence + ' 次）' : ''} · {assertion.changed ? '结果有变化' : '结果一致'}</strong><small>{assertion.before ? (assertion.before.passed ? '通过' : '失败') + '，实际值 ' + JSON.stringify(assertion.before.actual) : '修正前不存在'} → {assertion.after ? (assertion.after.passed ? '通过' : '失败') + '，实际值 ' + JSON.stringify(assertion.after.actual) : '修正后不存在'}{assertion.after?.expected !== undefined ? ' · 预期 ' + JSON.stringify(assertion.after.expected) : ''}</small></span></article>)}
      </div> : <p className={css.apiWarning}>未能从两次执行记录中解析出可对齐的步骤断言，保留整体执行对比。</p>}
      <p className={css.apiStatus}>回归执行已在 Host 历史中持久化，并通过 comparisonOfExecutionId 关联原始执行。</p>
    </section>}
    <section className={css.panelCard}>
      <div className={css.panelTitle}><h2>API 问题记录</h2><span>{apiFindings.length} FINDINGS</span></div>
      {apiFindings.length === 0 ? <p>尚无从失败执行中创建的问题记录。</p> : <div className={css.capabilityList}>{apiFindings.map(finding => <article className={css.historyItem} key={finding.id}>
        <span className={css.capabilityDot} /><span><strong>{finding.title} · {finding.status}</strong><small>{finding.description} · 执行 {finding.executionId} · 请求 {finding.requestAssetId} v{finding.requestAssetVersion}{finding.apiWorkflowAssetId ? ` · 工作流 ${finding.apiWorkflowAssetId} v${finding.apiWorkflowAssetVersion}` : ''}</small></span>
        <div className={css.apiActions}><button className={css.secondaryButton} type="button" onClick={() => void loadFindingProvenance(finding)}>追溯原始版本与执行证据</button><button className={css.secondaryButton} type="button" onClick={() => void restoreFindingRequestRevision(finding)}>恢复原请求版本为独立草稿</button><button className={css.secondaryButton} type="button" onClick={() => void createCorrectionDraftAndRerun(finding)}>生成修正草稿并回归</button><button className={css.secondaryButton} type="button" onClick={() => void updateApiFindingStatus(finding)}>{finding.status === 'open' ? '标记已解决' : '重新打开'}</button></div>
      </article>)}</div>}
    </section>
    <section className={css.panelCard}>
      <div className={css.panelTitle}><h2>执行历史</h2><span>{history.length} RECORDS{historyLoading ? ' · LOADING' : ''}</span></div>
      {history.length === 0 ? <p>{historyLoading ? '正在读取执行历史…' : '暂无工作流执行记录。'}</p> : <div className={css.capabilityList}>{history.map(item => <button className={css.historyItem} type="button" key={item.id} onClick={() => void loadHistoryDetail(item.id)}><span className={css.capabilityDot} /><span><strong>{item.status} · {item.message ?? '执行记录'}</strong><small>{new Date(item.startedAt).toLocaleString()} · {item.passed ?? 0}/{item.total ?? 0} 通过 · {item.durationMs ?? 0} ms{item.apiAssetId ? ` · 请求资产 ${item.apiAssetId} v${item.apiAssetVersion ?? '?'}` : ''}{item.apiWorkflowAssetId ? ` · 工作流 ${item.apiWorkflowAssetId} v${item.apiWorkflowAssetVersion ?? '?'}` : ''}</small></span><span>查看详情 ↗</span></button>)}</div>}
      {historyHasMore && <div className={css.apiActions}><button className={css.secondaryButton} type="button" disabled={historyLoading || !historyCursor} onClick={() => void loadExecutionHistoryPage(historyCursor, true)}>{historyLoading ? '读取中…' : '加载更多历史记录'}</button></div>}
      {historyRunDiff && <div className={css.editorField}>
        <label>两次完整执行逐步骤差异</label>
        <p className={css.apiStatus}>原执行 {historyRunDiff.beforeExecutionId} → 当前执行 {historyRunDiff.afterExecutionId}</p>
        {historyRunDiff.steps.map(step => <article className={css.historyItem} key={step.requestId + ':' + step.occurrence}>
          <span className={css.capabilityDot} /><span>
            <strong>{step.requestId}{step.occurrence > 1 ? ` · 第 ${step.occurrence} 次` : ''} · {step.before ? (step.before.passed ? '原执行通过' : '原执行失败') : '原执行无此步骤'} → {step.after ? (step.after.passed ? '当前通过' : '当前失败') : '当前无此步骤'}</strong>
            <small>HTTP {step.before?.actualStatus ?? '—'} → {step.after?.actualStatus ?? '—'} · {step.before?.durationMs ?? '—'} ms → {step.after?.durationMs ?? '—'} ms</small>
            {step.alignmentAmbiguous && <small role="status">匹配有歧义：同一请求的重复执行次数发生变化，缺少稳定步骤 ID，无法可靠判断缺失的是哪一次；已停止生成断言级差异。</small>}
            {step.assertions.map(assertion => <small key={assertion.id + ':' + assertion.occurrence}>{assertion.changed ? '变化' : '一致'} · 断言 {assertion.id}{assertion.occurrence > 1 ? '（第 ' + assertion.occurrence + ' 次）' : ''}：{assertion.before ? (assertion.before.passed ? '通过' : '失败') + ' / ' + JSON.stringify(assertion.before.actual) : '原执行不存在'} → {assertion.after ? (assertion.after.passed ? '通过' : '失败') + ' / ' + JSON.stringify(assertion.after.actual) : '当前执行不存在'}</small>)}
          </span>
        </article>)}
      </div>}
      {historyDetailView && <div className={css.editorField}>
        <label>执行步骤与历史资产快照</label>
        <p className={css.apiStatus}>执行 {historyDetailView.id} · {historyDetailView.status} · {historyDetailView.durationMs} ms
          {historyDetailView.comparisonOfExecutionId ? ' · 对比来源 ' + historyDetailView.comparisonOfExecutionId : ''}
          {historyDetailView.derivedFromFindingId ? ' · 修正来源问题 ' + historyDetailView.derivedFromFindingId + ' · 原请求 ' + (historyDetailView.derivedFromRequestAssetId ?? '未记录') + ' v' + (historyDetailView.derivedFromRequestAssetVersion ?? '未记录') : ''}
          {historyDetailView.apiWorkflowAssetId ? ' · 工作流 ' + historyDetailView.apiWorkflowAssetId + ' v' + (historyDetailView.apiWorkflowAssetVersion ?? '未记录') + '（' + (historyDetailView.workflowRevisionStatus === 'available' ? '已还原精确快照' : '历史版本缺失，未使用当前版本替代') + '）' : ' · 未记录工作流版本'}
        </p>
        {historyDetailView.steps.length === 0 ? <p className={css.apiWarning}>历史记录没有可解析的逐步骤断言事件；不会推测步骤结果。</p> : historyDetailView.steps.map(step => <article className={css.historyItem} key={step.requestId + ':' + step.index}>
          <span className={css.capabilityDot} /><span>
            <strong>步骤 {step.index + 1} · {step.requestId} · {step.passed ? '通过' : '失败'} · HTTP {step.actualStatus ?? '—'} · {step.durationMs ?? '—'} ms</strong>
            <small>请求资产：{step.assetId ?? step.requestId} v{step.assetVersion ?? '未记录'} · {step.assetRevisionStatus === 'available' ? '精确历史快照已还原' : step.assetRevisionStatus === 'missing' ? '历史资产版本缺失，未回退到最新版本' : '执行记录未保存资产版本引用'}</small>
            {step.assetName && <small>历史请求：{step.assetName} · {step.method ?? '—'} {step.url ?? '—'}</small>}
            {step.assertions.length === 0 ? <small>该步骤没有持久化断言结果。</small> : step.assertions.map(assertion => <small key={assertion.id}>{assertion.passed ? '✓' : '✕'} 断言 {assertion.id} · 实际 {JSON.stringify(assertion.actual) ?? 'undefined'}{assertion.expected !== undefined ? ' · 预期 ' + JSON.stringify(assertion.expected) : ''}{assertion.message ? ' · ' + assertion.message : ''}</small>)}
          </span>
        </article>)}
      </div>}
      {historyDetailError && <div className={css.apiWarning} role="alert">
        <p>{historyDetailError}</p>
        {selectedHistoryId && <button className={css.secondaryButton} type="button" onClick={() => void loadHistoryDetail(selectedHistoryId)}>重新读取执行详情</button>}
      </div>}
      {historyDetail && <details className={css.editorField}><summary>查看原始执行事件（脱敏）</summary><pre>{historyDetail}</pre></details>}
      {findingProvenanceDetail && <div className={css.editorField}><label>问题来源追溯（固定请求/工作流版本，不回退到当前版本猜测）</label><pre>{findingProvenanceDetail}</pre></div>}
    </section>
    <section className={css.hostPolicy}><div><strong>Host 网络授权</strong><p>执行目标由 Desktop Host 的 AI_TEST_STUDIO_ALLOWED_ORIGINS 配置控制，Renderer 无权自行扩大白名单。内网、loopback 和特殊用途 IP 默认拒绝；仅在明确授权时额外设置 AI_TEST_STUDIO_ALLOW_PRIVATE_NETWORK=true。</p></div><span>Host-owned policy · default deny</span></section>
  </div>
}



type UiProject = { id: string; name: string; workspacePath?: string }
type UiScenario = { id: string; title: string; scenarioType: string; version: number; reviewStatus: string }
type UiAsset = { assetId?: string; id: string; projectId: string; scenarioId: string; scenarioVersion: number; name: string; version: number; reviewStatus: string; source: string; steps: Array<Record<string, unknown>> }
type UiRun = { id: string; status: string; startedAt: string; durationMs: number; total: number; passed: number; failed: number; message: string; assetId?: string; assetRevisionId?: string; assetVersion?: number; assetSnapshot?: { name: string; version: number; steps: Array<Record<string, unknown>> }; evidence: Array<{ kind: string; path: string }>; events?: Array<Record<string, unknown>> }

function UiAutomationWorkspace(): ReactNode {
  const [projects, setProjects] = useState<UiProject[]>([])
  const [projectId, setProjectId] = useState('')
  const [scenarios, setScenarios] = useState<UiScenario[]>([])
  const [scenarioId, setScenarioId] = useState('')
  const [assets, setAssets] = useState<UiAsset[]>([])
  const [selectedAssetRevisionId, setSelectedAssetRevisionId] = useState('')
  const [assetName, setAssetName] = useState('新建 UI 自动化流程')
  const [stepsJson, setStepsJson] = useState(JSON.stringify([
    { id: 'step-1', kind: 'navigate', title: '打开页面', url: 'https://example.test/' },
    { id: 'step-2', kind: 'assert', title: '验证页面地址', assertion: { operator: 'url_matches', expected: 'https://example.test/*' } },
  ], null, 2))
  const [runs, setRuns] = useState<UiRun[]>([])
  const [selectedRunDetail, setSelectedRunDetail] = useState<UiRun | null>(null)
  const [focusedFailureStepId, setFocusedFailureStepId] = useState('')
  const [agents, setAgents] = useState<Array<{ id: string; provider: string; model: string; status: string }>>([])
  const [agentId, setAgentId] = useState('')
  const [generationInstruction, setGenerationInstruction] = useState('根据场景描述生成可重复执行的 UI 测试步骤，覆盖主要成功路径和关键校验。')
  const [targetUrl, setTargetUrl] = useState('')
  const [captureTextValues, setCaptureTextValues] = useState(false)
  const [captureTrace, setCaptureTrace] = useState(false)
  const [recordingId, setRecordingId] = useState('')
  const [recording, setRecording] = useState(false)
  const [assetSource, setAssetSource] = useState<'manual' | 'recording' | 'ai_generated' | 'imported'>('manual')
  const [generating, setGenerating] = useState(false)
  const [browserStatus, setBrowserStatus] = useState<{ available: boolean; message: string }>({ available: false, message: '正在检查 Chromium…' })
  const [message, setMessage] = useState('选择项目和 UI 场景，创建可审核的 Playwright 测试资产。')
  const [busy, setBusy] = useState(false)
  const [running, setRunning] = useState(false)
  const [activeRunId, setActiveRunId] = useState('')
  const [cancelling, setCancelling] = useState(false)
  const executionController = useRef<AbortController | null>(null)
  const selectedAsset = assets.find(asset => asset.id === selectedAssetRevisionId && asset.scenarioId === scenarioId)
  const selectedScenario = scenarios.find(scenario => scenario.id === scenarioId)
  const selectedProject = projects.find(project => project.id === projectId)

  useEffect(() => {
    let alive = true
    void fetch('/api/test-studio/ui-automation/browser/status').then(async response => {
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? '检查 Chromium 状态失败')
      return result as { available: boolean; message: string }
    }).then(result => { if (alive) setBrowserStatus(result) })
      .catch(error => { if (alive) setBrowserStatus({ available: false, message: error instanceof Error ? error.message : String(error) }) })
    return () => { alive = false }
  }, [])

  useEffect(() => {
    let alive = true
    void fetch('/api/test-studio/analysis/agents').then(async response => {
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? '读取可用模型失败')
      return result as { agents?: Array<{ id: string; provider: string; model: string; status: string }> }
    }).then(result => {
      if (!alive) return
      const available = result.agents ?? []
      setAgents(available)
      setAgentId(current => available.some(item => item.id === current) ? current : available[0]?.id ?? '')
    }).catch(error => { if (alive) setMessage(error instanceof Error ? error.message : String(error)) })
    return () => { alive = false }
  }, [])

  useEffect(() => {
    let alive = true
    void fetch('/api/test-studio/projects').then(async response => {
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? '读取项目失败')
      return result as { projects?: UiProject[] }
    }).then(result => {
      if (!alive) return
      const items = result.projects ?? []
      setProjects(items)
      setProjectId(current => current || items[0]?.id || '')
    }).catch(error => { if (alive) setMessage(error instanceof Error ? error.message : String(error)) })
    return () => { alive = false }
  }, [])

  useEffect(() => {
    setSelectedRunDetail(null)
    setFocusedFailureStepId('')
    if (!projectId) { setScenarios([]); setAssets([]); setRuns([]); setScenarioId(''); setSelectedAssetRevisionId(''); return }
    let alive = true
    setScenarios([]); setAssets([]); setRuns([]); setScenarioId(''); setSelectedAssetRevisionId('')
    void Promise.all([
      fetch('/api/test-studio/assets?projectId=' + encodeURIComponent(projectId)).then(async response => {
        const result = await response.json()
        if (!response.ok) throw new Error(result.error ?? '读取测试场景失败')
        return result as { scenarios?: UiScenario[] }
      }),
      fetch('/api/test-studio/ui-automation/assets?projectId=' + encodeURIComponent(projectId)).then(async response => {
        const result = await response.json()
        if (!response.ok) throw new Error(result.error ?? '读取 UI 自动化资产失败')
        return result as { assets?: UiAsset[] }
      }),
      fetch('/api/test-studio/ui-automation/runs?projectId=' + encodeURIComponent(projectId)).then(async response => {
        const result = await response.json()
        if (!response.ok) throw new Error(result.error ?? '读取 UI 执行记录失败')
        return result as { runs?: UiRun[] }
      }),
    ]).then(([scenarioResult, assetResult, runResult]) => {
      if (!alive) return
      const uiScenarios = (scenarioResult.scenarios ?? []).filter(item => item.scenarioType === 'ui')
      const nextAssets = assetResult.assets ?? []
      setScenarios(uiScenarios)
      setScenarioId(current => uiScenarios.some(item => item.id === current) ? current : uiScenarios[0]?.id ?? '')
      setAssets(nextAssets)
      setSelectedAssetRevisionId(current => nextAssets.some(item => item.id === current) ? current : nextAssets[0]?.id ?? '')
      setRuns(runResult.runs ?? [])
    }).catch(error => { if (alive) setMessage(error instanceof Error ? error.message : String(error)) })
    return () => { alive = false }
  }, [projectId])

  useEffect(() => {
    const firstRevision = assets.find(asset => asset.scenarioId === scenarioId)
    setSelectedAssetRevisionId(current => assets.some(asset => asset.id === current && asset.scenarioId === scenarioId) ? current : firstRevision?.id ?? '')
  }, [scenarioId, assets])

  useEffect(() => {
    if (!selectedAsset) {
      setAssetSource('manual')
      setAssetName('新建 UI 自动化流程')
      setStepsJson(JSON.stringify([
        { id: 'step-1', kind: 'navigate', title: '打开页面', url: 'https://example.test/' },
        { id: 'step-2', kind: 'assert', title: '验证页面地址', assertion: { operator: 'url_matches', expected: 'https://example.test/*' } },
      ], null, 2))
      return
    }
    setAssetName(selectedAsset.name)
    setAssetSource(selectedAsset.source === 'recording' || selectedAsset.source === 'ai_generated' || selectedAsset.source === 'imported' ? selectedAsset.source : 'manual')
    setStepsJson(JSON.stringify(selectedAsset.steps, null, 2))
  }, [selectedAssetRevisionId, scenarioId, selectedAsset])

  const chooseWorkspace = async () => {
    if (!projectId) { setMessage('请先创建或选择项目。'); return }
    try {
      const picker = window.__DSH_DIRECTORY_PICKER__
      if (!picker) throw new Error('目录选择仅在 AI Test Studio 桌面版中可用。')
      const workspacePath = await picker.pick()
      if (!workspacePath) return
      setBusy(true)
      const response = await fetch('/api/test-studio/projects/workspace', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId, workspacePath }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? '授权项目工作区失败')
      setProjects(previous => previous.map(item => item.id === projectId ? result.project : item))
      setMessage('项目工作区已通过 Desktop 原生目录选择器授权。')
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
    finally { setBusy(false) }
  }

  const generateSteps = async () => {
    if (!scenarioId || !agentId || !generationInstruction.trim()) {
      setMessage('请选择 UI 场景、可用模型，并填写生成要求。')
      return
    }
    setGenerating(true)
    try {
      const response = await fetch('/api/test-studio/ui-automation/generate', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ scenarioId, agentId, instruction: generationInstruction, ...(targetUrl.trim() ? { targetUrl: targetUrl.trim() } : {}) }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'AI 生成 UI 步骤失败')
      setStepsJson(JSON.stringify(result.steps, null, 2))
      setAssetSource('ai_generated')
      setMessage('AI 已生成 ' + result.steps.length + ' 个步骤草稿。请检查定位器和断言后再保存、审核。')
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
    finally { setGenerating(false) }
  }

  const loadRunDetail = async (runId: string) => {
    try {
      const response = await fetch('/api/test-studio/ui-automation/runs/item?id=' + encodeURIComponent(runId))
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? '读取 UI 执行详情失败')
      setSelectedRunDetail(result.run as UiRun)
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
  }

  const startRecording = async () => {
    if (!projectId || !scenarioId || !selectedScenario || selectedScenario.reviewStatus !== 'approved' || !targetUrl.trim()) {
      setMessage('请选择已审核的 UI 场景，并填写白名单内的起始 URL。')
      return
    }
    setBusy(true)
    try {
      const response = await fetch('/api/test-studio/ui-automation/record/start', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId, scenarioId, startUrl: targetUrl.trim(), captureTextValues }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? '启动浏览器录制失败')
      setRecordingId(result.recordingId)
      setRecording(true)
      setMessage('浏览器录制已启动。请在弹出的 Chromium 窗口中完成操作，再返回此处点击“停止并导入步骤”。')
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
    finally { setBusy(false) }
  }

  const stopRecording = async () => {
    if (!recordingId || !projectId) return
    setBusy(true)
    try {
      const response = await fetch('/api/test-studio/ui-automation/record/stop', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId, recordingId }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? '停止浏览器录制失败')
      setStepsJson(JSON.stringify(result.steps, null, 2))
      setAssetSource('recording')
      setRecording(false)
      setRecordingId('')
      const warnings = Array.isArray(result.warnings) ? result.warnings.join(' ') : ''
      setMessage('已录制 ' + result.steps.length + ' 个步骤，耗时 ' + Math.round(result.durationMs / 1000) + ' 秒。' + (warnings ? ' ' + warnings : '请检查步骤后保存草稿。'))
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
    finally { setBusy(false) }
  }

  const saveDraft = async () => {
    if (!projectId || !scenarioId) { setMessage('请先选择一个 UI 类型的测试场景。'); return }
    let steps: unknown
    try { steps = JSON.parse(stepsJson) } catch { setMessage('步骤 JSON 格式无效。'); return }
    if (!Array.isArray(steps) || steps.length < 1 || steps.length > 500) { setMessage('步骤必须是 1–500 项的 JSON 数组。'); return }
    const stepIds = new Set<string>()
    for (const [index, step] of steps.entries()) {
      const parsed = uiAutomationStepSchema.safeParse(step)
      if (!parsed.success) {
        const issue = parsed.error.issues[0]
        setMessage(`第 ${index + 1} 步校验失败：${issue?.path.join('.') || 'step'} · ${issue?.message ?? '结构无效'}`)
        return
      }
      if (stepIds.has(parsed.data.id)) { setMessage(`第 ${index + 1} 步 ID 重复：${parsed.data.id}`); return }
      stepIds.add(parsed.data.id)
    }
    setBusy(true)
    try {
      const response = await fetch('/api/test-studio/ui-automation/assets', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          projectId, scenarioId, name: assetName, steps, source: assetSource,
          ...(selectedAsset ? { assetId: selectedAsset.assetId ?? selectedAsset.id, expectedVersion: selectedAsset.version } : {}),
        }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? '保存 UI 自动化草稿失败')
      const asset = result.asset as UiAsset
      setAssets(previous => [asset, ...previous.filter(item => item.id !== asset.id)])
      setSelectedAssetRevisionId(asset.id)
      setMessage('草稿已保存为 v' + asset.version + '。历史版本不会被覆盖。')
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
    finally { setBusy(false) }
  }

  const reviewAsset = async (reviewStatus: 'in_review' | 'approved' | 'rejected') => {
    if (!selectedAsset) return
    setBusy(true)
    try {
      const response = await fetch('/api/test-studio/ui-automation/assets/review', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ assetId: selectedAsset.assetId ?? selectedAsset.id, expectedVersion: selectedAsset.version, reviewStatus }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? '审核 UI 自动化资产失败')
      const asset = result.asset as UiAsset
      setAssets(previous => [asset, ...previous.filter(item => item.id !== asset.id)])
      setSelectedAssetRevisionId(asset.id)
      setMessage('审核状态已保存为新版本 v' + asset.version + '。')
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
    finally { setBusy(false) }
  }

  const executeAsset = async () => {
    if (!selectedAsset) return
    const controller = new AbortController()
    const runId = 'uir-' + crypto.randomUUID()
    executionController.current = controller
    setActiveRunId(runId)
    setCancelling(false)
    setBusy(true); setRunning(true)
    try {
      const response = await fetch('/api/test-studio/ui-automation/execute', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ assetRevisionId: selectedAsset.id, captureTrace, runId }),
        signal: controller.signal,
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'Playwright 执行失败')
      const run = result.run as UiRun
      setRuns(previous => [run, ...previous.filter(item => item.id !== run.id)].slice(0, 100))
      setMessage('执行完成：' + run.status + '，通过 ' + run.passed + '/' + run.total + '，失败 ' + run.failed + '。')
      setSelectedRunDetail(run)
    } catch (error) {
      setMessage(error instanceof Error && error.name === 'AbortError' ? '已请求取消执行；Host 正在清理浏览器并保存取消状态。' : error instanceof Error ? error.message : String(error))
      if (controller.signal.aborted && projectId) {
        void fetch('/api/test-studio/ui-automation/runs?projectId=' + encodeURIComponent(projectId)).then(response => response.json()).then(result => setRuns(result.runs ?? [])).catch(() => undefined)
      }
    } finally {
      if (executionController.current === controller) executionController.current = null
      setActiveRunId('')
      setCancelling(false)
      setRunning(false); setBusy(false)
    }
  }

  const cancelExecution = async () => {
    if (!projectId || !activeRunId || !running) return
    setCancelling(true)
    try {
      const response = await fetch('/api/test-studio/ui-automation/runs/cancel', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId, runId: activeRunId }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? '请求取消 UI 自动化任务失败')
      setMessage('已向 Host 提交取消请求，正在等待浏览器清理并保存最终执行记录…')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error))
      setCancelling(false)
    }
  }

  const readEditableSteps = (): Array<Record<string, unknown>> | null => {
    try {
      const parsed: unknown = JSON.parse(stepsJson)
      return Array.isArray(parsed) && parsed.every(item => item && typeof item === 'object' && !Array.isArray(item))
        ? parsed as Array<Record<string, unknown>> : null
    } catch { return null }
  }
  const editableSteps = readEditableSteps()
  const updateEditableStep = (index: number, patch: Record<string, unknown>) => {
    if (!editableSteps) return
    setStepsJson(JSON.stringify(editableSteps.map((step, stepIndex) => stepIndex === index ? { ...step, ...patch } : step), null, 2))
  }
  const removeEditableStep = (index: number) => {
    if (editableSteps) setStepsJson(JSON.stringify(editableSteps.filter((_, stepIndex) => stepIndex !== index), null, 2))
  }
  const moveEditableStep = (index: number, offset: number) => {
    if (!editableSteps) return
    const target = index + offset
    if (target < 0 || target >= editableSteps.length) return
    const next = [...editableSteps]
    const [item] = next.splice(index, 1)
    if (item) next.splice(target, 0, item)
    setStepsJson(JSON.stringify(next, null, 2))
  }
  const addEditableStep = () => {
    const next = editableSteps ?? []
    setStepsJson(JSON.stringify([...next, { id: 'step-' + (next.length + 1) + '-' + crypto.randomUUID().slice(0, 8), kind: 'click', title: '点击元素', locator: { strategy: 'role', role: 'button', value: '提交' } }], null, 2))
  }

  return (
    <div className={css.content}>
      <div className={css.apiToolbar}>
        <div><span className={css.sectionKicker}>PLAYWRIGHT · LOCAL HOST</span><h2>UI 自动化资产与执行</h2><p>编辑步骤、审核固定版本，再由 Desktop Host 在本地运行浏览器。</p></div>
        <div className={css.apiActions}><button className={css.secondaryButton} type="button" disabled={running} onClick={() => { setProjectId(''); setMessage('请选择一个项目。') }}>重置选择</button></div>
      </div>
      <section className={css.panelCard}>
        <div className={css.editorGrid}>
          <div className={css.editorField}><label>测试项目</label><select value={projectId} disabled={running} onChange={event => setProjectId(event.target.value)}><option value="">选择项目</option>{projects.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></div>
          <div className={css.editorField}><label>UI 测试场景</label><select value={scenarioId} onChange={event => setScenarioId(event.target.value)}><option value="">选择 UI 场景</option>{scenarios.map(item => <option key={item.id} value={item.id}>{item.title} · v{item.version} · {item.reviewStatus}</option>)}</select></div>
          <div className={css.editorField}><label>资产名称</label><input value={assetName} onChange={event => setAssetName(event.target.value)} maxLength={240} /></div>
          <div className={css.apiActions}><button className={css.secondaryButton} type="button" disabled={!projectId || busy} onClick={() => void chooseWorkspace()}>选择项目工作区</button><span className={css.apiStatus}>{selectedProject?.workspacePath ?? '尚未授权工作区'}</span></div>
        </div>
      </section>
      <div className={css.uiAutomationLayout}>
        <section className={css.panelCard}>
          <div className={css.listHeading}>资产版本 <span>{assets.length}</span></div>
          {assets.filter(asset => asset.scenarioId === scenarioId).length === 0 ? <div className={css.apiEmpty}>当前 UI 场景还没有自动化资产。</div> : assets.filter(asset => asset.scenarioId === scenarioId).map(asset => (
            <button className={css.historyItem} type="button" key={asset.id} onClick={() => setSelectedAssetRevisionId(asset.id)}>
              <span className={css.capabilityDot} />
              <span><strong>{asset.name} · v{asset.version}</strong><small>{asset.reviewStatus} · {asset.source}</small></span>
              <span>{selectedAssetRevisionId === asset.id ? '已选' : '打开'}</span>
            </button>
          ))}
        </section>
        <section className={css.panelCard}>
          <div className={css.panelTitle}><h2>步骤编辑器</h2><span>{selectedAsset ? 'REVISION v' + selectedAsset.version : 'NEW DRAFT'}</span></div>
          <div className={css.editorGrid}>
            <div className={css.editorField}><label>Harness 模型会话</label><select value={agentId} onChange={event => setAgentId(event.target.value)}><option value="">选择模型会话</option>{agents.map(agent => <option key={agent.id} value={agent.id}>{agent.provider} · {agent.model}</option>)}</select></div>
            <div className={css.editorField}><label>起始 URL（必须在 Host 白名单内）</label><input value={targetUrl} onChange={event => setTargetUrl(event.target.value)} placeholder="https://your-authorized-site.example" /></div>
          </div>
          <div className={css.apiActions}>
            <label className={css.apiStatus}><input type="checkbox" checked={captureTextValues} onChange={event => setCaptureTextValues(event.target.checked)} /> 允许录制普通文本输入值（可能包含个人信息；默认关闭）</label>
            <label className={css.apiStatus}><input type="checkbox" checked={captureTrace} onChange={event => setCaptureTrace(event.target.checked)} /> 执行时采集 Playwright Trace（可能包含请求元数据；默认关闭）</label>
            {recording
              ? <button className={css.primaryButton} type="button" disabled={busy} onClick={() => void stopRecording()}>停止并导入步骤</button>
              : <button className={css.secondaryButton} type="button" disabled={busy || !browserStatus.available || !targetUrl.trim() || !selectedScenario || selectedScenario.reviewStatus !== 'approved'} onClick={() => void startRecording()}>启动真实浏览器录制</button>}
            <span className={css.apiStatus}>{recording ? '录制中 · ' + recordingId : '密码、OTP、Token 等敏感字段始终不记录'}</span>
          </div>
          <div className={css.editorField}><label>AI 生成要求</label><textarea rows={3} value={generationInstruction} onChange={event => setGenerationInstruction(event.target.value)} maxLength={5000} /></div>
          <div className={css.apiActions}><button className={css.secondaryButton} type="button" disabled={generating || !agentId || !selectedScenario || selectedScenario.reviewStatus !== 'approved'} onClick={() => void generateSteps()}>{generating ? '生成中…' : 'AI 生成步骤'}</button><span className={css.apiStatus}>{agents.length ? agents.length + ' 个可用 Harness 模型会话' : '请先打开已配置模型的对话'}</span></div>
          <section className={css.panelCard}>
            <div className={css.panelTitle}><h3>结构化步骤</h3><span>{editableSteps ? editableSteps.length + ' STEPS' : 'JSON INVALID'}</span></div>
            {!editableSteps && <div className={css.apiWarning} role="alert">步骤 JSON 当前无法解析为对象数组。请在高级 JSON 中修复后继续编辑。</div>}
            {editableSteps?.map((step, index) => {
              const kind = String(step.kind ?? '')
              const needsLocator = ['click', 'fill', 'select', 'check', 'uncheck'].includes(kind)
                || (kind === 'assert' && (step.assertion as Record<string, unknown> | undefined)?.operator !== 'url_matches')
              const locator = step.locator && typeof step.locator === 'object' ? step.locator as Record<string, unknown> : {}
              const assertion = step.assertion && typeof step.assertion === 'object' ? step.assertion as Record<string, unknown> : {}
              const focused = focusedFailureStepId !== '' && focusedFailureStepId === String(step.id ?? '')
              return <article className={`${css.historyItem} ${focused ? css.stepFocused : ''}`} key={String(step.id ?? index)} style={{ display: 'block', marginBottom: 12 }}>
                <div className={css.apiActions}>
                  <strong>步骤 {index + 1} · {String(step.id ?? '缺少 ID')}</strong>
                  {focused && <span className={css.executionFailed}>本次失败步骤</span>}
                  <button className={css.secondaryButton} type="button" disabled={index === 0} onClick={() => moveEditableStep(index, -1)}>上移</button>
                  <button className={css.secondaryButton} type="button" disabled={index === editableSteps.length - 1} onClick={() => moveEditableStep(index, 1)}>下移</button>
                  <button className={css.secondaryButton} type="button" onClick={() => removeEditableStep(index)}>删除</button>
                </div>
                <div className={css.editorGrid}>
                  <div className={css.editorField}><label>步骤类型</label><select value={kind} onChange={event => {
                    const nextKind = event.target.value
                    const base: Record<string, unknown> = { id: step.id ?? 'step-' + (index + 1), kind: nextKind, title: step.title ?? '新步骤' }
                    if (nextKind === 'navigate') base.url = 'https://example.test/'
                    if (['click', 'fill', 'select', 'check', 'uncheck'].includes(nextKind)) base.locator = { strategy: 'role', role: 'button', value: '提交' }
                    if (nextKind === 'fill' || nextKind === 'select') base.value = ''
                    if (nextKind === 'assert') { base.assertion = { operator: 'visible' }; base.locator = { strategy: 'role', role: 'heading', value: '页面标题' } }
                    if (nextKind === 'wait') base.timeoutMs = 1000
                    setStepsJson(JSON.stringify(editableSteps.map((item, itemIndex) => itemIndex === index ? base : item), null, 2))
                  }}>{['navigate', 'click', 'fill', 'select', 'check', 'uncheck', 'wait', 'assert', 'screenshot'].map(value => <option key={value} value={value}>{value}</option>)}</select></div>
                  <div className={css.editorField}><label>步骤标题</label><input value={String(step.title ?? '')} maxLength={240} onChange={event => updateEditableStep(index, { title: event.target.value })} /></div>
                  {kind === 'navigate' && <div className={css.editorField}><label>目标 URL</label><input value={String(step.url ?? '')} onChange={event => updateEditableStep(index, { url: event.target.value })} placeholder="https://authorized.example/" /></div>}
                  {needsLocator && <>
                    <div className={css.editorField}><label>定位策略</label><select value={String(locator.strategy ?? 'role')} onChange={event => updateEditableStep(index, { locator: { ...locator, strategy: event.target.value } })}>{['role', 'label', 'placeholder', 'text', 'test_id', 'css'].map(value => <option key={value} value={value}>{value}</option>)}</select></div>
                    {locator.strategy === 'role' && <div className={css.editorField}><label>ARIA Role</label><input value={String(locator.role ?? '')} onChange={event => updateEditableStep(index, { locator: { ...locator, role: event.target.value } })} placeholder="button / textbox / heading" /></div>}
                    <div className={css.editorField}><label>定位器值</label><input value={String(locator.value ?? '')} onChange={event => updateEditableStep(index, { locator: { ...locator, value: event.target.value } })} placeholder="可访问名称、标签、文本或 CSS" /></div>
                    <label className={css.apiStatus}><input type="checkbox" checked={locator.exact === true} onChange={event => updateEditableStep(index, { locator: { ...locator, exact: event.target.checked } })} /> 精确匹配</label>
                  </>}
                  {(kind === 'fill' || kind === 'select') && <div className={css.editorField}><label>{kind === 'fill' ? '输入值（敏感内容请改用 Secret 引用）' : '选项值'}</label><input value={String(step.value ?? '')} onChange={event => updateEditableStep(index, { value: event.target.value, ...(step.secretRef ? { secretRef: undefined } : {}) })} /></div>}
                  {kind === 'fill' && <div className={css.editorField}><label>Secret 引用 ID（可选）</label><input value={String(step.secretRef ?? '')} onChange={event => updateEditableStep(index, { secretRef: event.target.value || undefined, ...(event.target.value ? { value: undefined } : {}) })} placeholder="Host 安全存储中的引用 ID" /></div>}
                  {kind === 'assert' && <>
                    <div className={css.editorField}><label>断言类型</label><select value={String(assertion.operator ?? 'visible')} onChange={event => updateEditableStep(index, { assertion: { ...assertion, operator: event.target.value } })}>{['visible', 'hidden', 'enabled', 'disabled', 'text_equals', 'text_contains', 'value_equals', 'url_matches'].map(value => <option key={value} value={value}>{value}</option>)}</select></div>
                    {['text_equals', 'text_contains', 'value_equals', 'url_matches'].includes(String(assertion.operator)) && <div className={css.editorField}><label>预期值 / URL 模式</label><input value={String(assertion.expected ?? '')} onChange={event => updateEditableStep(index, { assertion: { ...assertion, expected: event.target.value } })} /></div>}
                  </>}
                  {kind === 'wait' && <div className={css.editorField}><label>等待时长（毫秒）</label><input type="number" min={1} max={120000} value={String(step.timeoutMs ?? 1000)} onChange={event => updateEditableStep(index, { timeoutMs: Number(event.target.value) })} /></div>}
                </div>
              </article>
            })}
            <div className={css.apiActions}><button className={css.secondaryButton} type="button" onClick={addEditableStep}>添加步骤</button><span className={css.apiStatus}>支持 9 种步骤类型；录制和 AI 生成结果进入同一编辑器。</span></div>
            <details className={css.editorField}><summary>高级 JSON 编辑（原始步骤结构）</summary><textarea rows={16} spellCheck={false} value={stepsJson} onChange={event => setStepsJson(event.target.value)} /></details>
          </section>
          <div className={css.apiActions}>
            <button className={css.primaryButton} type="button" disabled={busy || recording || !selectedScenario || selectedScenario.reviewStatus !== 'approved'} onClick={() => void saveDraft()}>保存新版本草稿</button>
            <button className={css.secondaryButton} type="button" disabled={busy || !selectedAsset || selectedAsset.reviewStatus === 'approved'} onClick={() => void reviewAsset('in_review')}>提交审核</button>
            <button className={css.secondaryButton} type="button" disabled={busy || !selectedAsset || selectedAsset.reviewStatus === 'approved'} onClick={() => void reviewAsset('approved')}>审核通过</button>
            {running
              ? <button className={css.secondaryButton} type="button" disabled={!activeRunId || cancelling} onClick={() => void cancelExecution()}>{cancelling ? '正在取消…' : '取消执行'}</button>
              : <button className={css.primaryButton} type="button" disabled={busy || !browserStatus.available || !selectedAsset || selectedAsset.reviewStatus !== 'approved' || !selectedProject?.workspacePath} onClick={() => void executeAsset()}>运行 Playwright</button>}
          </div>
          <div className={css.apiStatus}>{message}</div>
          {selectedAsset && <div className={css.apiWarning}>当前选中 v{selectedAsset.version} · {selectedAsset.reviewStatus} · 关联场景版本 v{selectedAsset.scenarioVersion}。已批准版本不可覆盖，修改会生成新的草稿版本。</div>}
        </section>
      </div>
      <section className={css.panelCard}>
        <div className={css.panelTitle}><h2>最近 UI 执行</h2><span>{runs.length} RUNS</span></div>
        {runs.length === 0 ? <div className={css.apiEmpty}>尚无 UI 执行记录。</div> : runs.map(run => (
          <div className={css.historyItem} key={run.id}>
            <span className={css.capabilityDot} />
            <span><strong>{run.status} · {run.message}</strong><small>{new Date(run.startedAt).toLocaleString()} · {run.passed}/{run.total} 通过 · {run.durationMs} ms</small></span>
            <span className={css.evidenceLinks}>
              <button className={css.secondaryButton} type="button" onClick={() => void loadRunDetail(run.id)}>查看详情</button>
              {run.evidence.filter(item => item.kind === 'screenshot').map(item => (
                <a key={item.path} href={'/api/test-studio/ui-automation/evidence?runId=' + encodeURIComponent(run.id) + '&path=' + encodeURIComponent(item.path)} target="_blank" rel="noreferrer">查看截图</a>
              ))}
              {run.evidence.filter(item => item.kind === 'trace').map(item => (
                <a key={item.path} href={'/api/test-studio/ui-automation/evidence?runId=' + encodeURIComponent(run.id) + '&path=' + encodeURIComponent(item.path)} target="_blank" rel="noreferrer">下载 Trace</a>
              ))}
              {run.evidence.length === 0 ? '无证据' : run.evidence.length + ' 份证据'}
            </span>
          </div>
        ))}
      </section>
      {selectedRunDetail && <section className={css.panelCard}>
        <div className={css.panelTitle}><h2>执行详情 · {selectedRunDetail.id}</h2><button className={css.secondaryButton} type="button" onClick={() => { setSelectedRunDetail(null); setFocusedFailureStepId('') }}>关闭</button></div>
        <div className={css.performanceMetricGrid}>
          <article><small>执行状态</small><strong>{selectedRunDetail.status}</strong></article>
          <article><small>步骤通过</small><strong>{selectedRunDetail.passed}/{selectedRunDetail.total}</strong></article>
          <article><small>失败步骤</small><strong>{selectedRunDetail.failed}</strong></article>
          <article><small>总耗时</small><strong>{selectedRunDetail.durationMs} ms</strong></article>
        </div>
        <div className={css.apiWarning}>执行资产：{selectedRunDetail.assetSnapshot?.name ?? '旧记录未保存快照'} · v{selectedRunDetail.assetVersion ?? selectedRunDetail.assetSnapshot?.version ?? '未知'} · revision {selectedRunDetail.assetRevisionId ?? '未知'}</div>
        <p className={css.apiStatus}>{selectedRunDetail.message}</p>
        <div className={css.panelTitle}><h3>步骤执行时间线</h3><span>{(selectedRunDetail.events ?? []).filter(event => typeof event.type === 'string' && String(event.type).startsWith('step_')).length} EVENTS</span></div>
        {(selectedRunDetail.events ?? []).filter(event => typeof event.type === 'string' && String(event.type).startsWith('step_')).length === 0
          ? <div className={css.apiEmpty}>此执行记录没有可展示的步骤事件。</div>
          : <div className={css.performanceHistoryList}>{(selectedRunDetail.events ?? []).filter(event => typeof event.type === 'string' && String(event.type).startsWith('step_')).map((event, eventIndex) => {
            const stepId = typeof event.stepId === 'string' ? event.stepId : ''
            const eventType = String(event.type)
            const failed = eventType === 'step_failed'
            const cancelled = eventType === 'step_cancelled'
            const startedAt = typeof event.startedAt === 'string' ? event.startedAt : ''
            const completedAt = typeof event.completedAt === 'string' ? event.completedAt : ''
            const duration = typeof event.durationMs === 'number' ? event.durationMs : null
            const stepIndex = typeof event.index === 'number' ? event.index + 1 : eventIndex + 1
            return <article className={css.executionEvent} key={`${stepId || eventIndex}-${eventType}-${eventIndex}`}>
              <div className={css.executionEventHeading}>
                <strong>步骤 {stepIndex} · {String(event.kind ?? 'step')} · {stepId || '未知 ID'}</strong>
                <span className={failed ? css.executionFailed : cancelled ? css.executionCancelled : eventType === 'step_passed' ? css.executionPassed : ''}>{failed ? '失败' : cancelled ? '已取消' : eventType === 'step_passed' ? '通过' : '开始'}</span>
              </div>
              <div className={css.executionEventMeta}>{duration === null ? '执行中' : `${duration} ms`}{startedAt ? ` · ${new Date(startedAt).toLocaleTimeString()}` : ''}{completedAt ? ` – ${new Date(completedAt).toLocaleTimeString()}` : ''}</div>
              {typeof event.message === 'string' && <p className={css.executionFailureMessage}>{event.message}</p>}
              {failed && stepId && <button className={css.secondaryButton} type="button" onClick={() => {
                const snapshotSteps = selectedRunDetail.assetSnapshot?.steps
                if (!snapshotSteps?.length) {
                  setMessage('此历史记录没有保存执行步骤快照，无法自动恢复执行版本。请从资产版本列表手动选择对应版本。')
                  return
                }
                const foundIndex = snapshotSteps.findIndex(step => step.id === stepId)
                if (foundIndex < 0) {
                  setMessage(`执行快照中找不到失败步骤 ${stepId}，记录可能已损坏。`)
                  return
                }
                const revision = assets.find(asset => asset.id === selectedRunDetail.assetRevisionId)
                if (revision) setSelectedAssetRevisionId(revision.id)
                setStepsJson(JSON.stringify(snapshotSteps, null, 2))
                setFocusedFailureStepId(stepId)
                setMessage(`已从执行快照恢复资产 v${selectedRunDetail.assetSnapshot?.version ?? selectedRunDetail.assetVersion ?? '未知'}，定位到步骤 ${foundIndex + 1}：${String(snapshotSteps[foundIndex]?.title ?? stepId)}。修复后请保存为新草稿版本。`)
              }}>在当前编辑器定位此步骤</button>}
            </article>
          })}</div>}
        <div className={css.panelTitle}><h3>执行证据</h3><span>{selectedRunDetail.evidence.length} FILES</span></div>
        <div className={css.evidenceLinks}>{selectedRunDetail.evidence.length === 0 ? '没有截图或 Trace 证据。' : selectedRunDetail.evidence.map(item => <a key={`${item.kind}-${item.path}`} href={'/api/test-studio/ui-automation/evidence?runId=' + encodeURIComponent(selectedRunDetail.id) + '&path=' + encodeURIComponent(item.path)} target="_blank" rel="noreferrer">{item.kind === 'screenshot' ? '查看截图' : item.kind === 'trace' ? '下载 Trace' : item.kind} · {item.path}</a>)}</div>
      </section>}
      <section className={css.hostPolicy}><div><strong>执行安全策略</strong><p>仅批准版本可运行。Host 按 AI_TEST_STUDIO_ALLOWED_ORIGINS 拦截未授权请求与 WebSocket；HTTP 目标还需要显式启用 AI_TEST_STUDIO_ALLOW_HTTP=true。</p><p>{browserStatus.message}</p></div><span>{browserStatus.available ? 'Chromium ready' : 'Browser setup required'}</span></section>
    </div>
  )
}

type PlanningMode = 'requirements' | 'cases'

function PlanningWorkspace({ mode }: { mode: PlanningMode }): ReactNode {
  const [projects, setProjects] = useState<Array<{ id: string; name: string; description?: string; createdAt: string; updatedAt: string }>>([])
  const [projectId, setProjectId] = useState('')
  const [requirements, setRequirements] = useState<Array<{ id: string; projectId: string; key: string; title: string; description: string; priority: string; status: string; acceptanceCriteria: string[] }>>([])
  const [scenarios, setScenarios] = useState<Array<{ id: string; projectId: string; requirementIds: string[]; title: string; description: string; scenarioType: string; version: number; reviewStatus: string; steps: Array<{ id: string; kind: string; title: string }>; assertions: unknown[]; sourceRefs: Array<{ sourceType: string; sourceId?: string; locator?: string; excerpt?: string }> }>>([])
  const [projectName, setProjectName] = useState('')
  const [projectDescription, setProjectDescription] = useState('')
  const [editingProjectId, setEditingProjectId] = useState('')
  const [editingRequirementId, setEditingRequirementId] = useState('')
  const [editingScenarioId, setEditingScenarioId] = useState('')
  const [requirementKey, setRequirementKey] = useState('')
  const [requirementTitle, setRequirementTitle] = useState('')
  const [requirementDescription, setRequirementDescription] = useState('')
  const [acceptanceCriteria, setAcceptanceCriteria] = useState('')
  const [scenarioTitle, setScenarioTitle] = useState('')
  const [scenarioDescription, setScenarioDescription] = useState('')
  const [scenarioType, setScenarioType] = useState<'api' | 'ui' | 'performance' | 'mixed'>('api')
  const [scenarioRequirementIds, setScenarioRequirementIds] = useState('')
  const [stepsJson, setStepsJson] = useState('[\\n  { "id": "step-1", "kind": "http_request", "title": "执行请求" }\\n]')
  const [assertionsJson, setAssertionsJson] = useState('[]')
  const [scenarioHistory, setScenarioHistory] = useState<Record<string, Array<{ id: string; version: number; action: string; changedAt: string; snapshot: { title: string; reviewStatus: string; steps: Array<{ id: string; title: string }>; assertions: Array<{ id: string; subject: string; operator: string; expected?: unknown }>; sourceRefs: Array<{ sourceType: string; sourceId?: string; locator?: string; excerpt?: string }> } }>>>({})
  const [historyLoadingId, setHistoryLoadingId] = useState('')
  const [compareHistoryVersion, setCompareHistoryVersion] = useState<Record<string, number>>({})
  const [pendingScenarioRestore, setPendingScenarioRestore] = useState<{ scenarioId: string; version: number } | null>(null)
  const [restoringScenarioId, setRestoringScenarioId] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [importing, setImporting] = useState(false)
  const [analysisAgents, setAnalysisAgents] = useState<Array<{ id: string; provider: string; model: string; status: string }>>([])
  const [analysisAgentId, setAnalysisAgentId] = useState('')
  const [analysisByRequirement, setAnalysisByRequirement] = useState<Record<string, { id: string; version: number; status: string; sourceRefs: Array<{ sourceType: string; sourceId?: string; locator?: string; excerpt?: string }>; result: { summary: string; businessFlows: Array<{ name: string; description: string; steps: string[] }>; businessRules: Array<{ rule: string; evidence: string; certainty: string }>; preconditions: string[]; acceptanceCriteria: Array<{ criterion: string; evidence?: string; certainty: string }>; testPoints: Array<{ category: string; priority: string; title: string; description: string; verificationMethod: string; evidence: string; certainty: string }>; ambiguities: Array<{ question: string; impact: string }> } }>>({})
  const [analysisBusyId, setAnalysisBusyId] = useState('')
  const [analysisMessage, setAnalysisMessage] = useState('')
  type GeneratedDraft = {
    title: string; description: string; scenarioType: 'api' | 'ui' | 'performance' | 'mixed'
    tags: string[]; preconditions: string[]
    steps: Array<{ id: string; kind: string; title: string; instruction?: string; target?: string; input?: unknown; timeoutMs?: number }>
    inputs: Record<string, unknown>
    assertions: Array<{ id: string; subject: string; operator: string; expected?: unknown; message?: string }>
    testPointIndexes: number[]; evidence: string; certainty: string
    requirementId: string; sourceRefs: Array<{ sourceType: string; sourceId: string; locator: string; excerpt: string }>
  }
  const [caseGenerationBusyId, setCaseGenerationBusyId] = useState('')
  const [generatedCasesByRequirement, setGeneratedCasesByRequirement] = useState<Record<string, GeneratedDraft[]>>({})

  useEffect(() => {
    let alive = true
    void fetch('/api/test-studio/projects').then(async response => {
      if (!response.ok) throw new Error(`读取项目失败：${response.status}`)
      return response.json()
    }).then((result: { projects?: typeof projects }) => {
      if (!alive) return
      const items = result.projects ?? []
      setProjects(items)
      setProjectId(current => current || items[0]?.id || '')
    }).catch(error => { if (alive) setMessage(error instanceof Error ? error.message : String(error)) })
    return () => { alive = false }
  }, [])

  useEffect(() => {
    if (!projectId) { setRequirements([]); setScenarios([]); return }
    let alive = true
    void fetch(`/api/test-studio/assets?projectId=${encodeURIComponent(projectId)}`).then(async response => {
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? '读取项目资产失败')
      return result as { requirements?: typeof requirements; scenarios?: typeof scenarios }
    }).then(result => {
      if (!alive) return
      setRequirements(result.requirements ?? [])
      setScenarios(result.scenarios ?? [])
    }).catch(error => { if (alive) setMessage(error instanceof Error ? error.message : String(error)) })
    return () => { alive = false }
  }, [projectId])

  const refreshAnalysisAgents = useCallback(async () => {
    try {
      const response = await fetch('/api/test-studio/analysis/agents')
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? '读取可用模型失败')
      const agents = (result as { agents?: Array<{ id: string; provider: string; model: string; status: string }> }).agents ?? []
      setAnalysisAgents(agents)
      setAnalysisAgentId(current => agents.some(agent => agent.id === current) ? current : agents[0]?.id || '')
      setAnalysisMessage(agents.length ? `已发现 ${agents.length} 个可用 Harness 模型会话。` : '暂未发现可用模型会话；打开已配置模型的对话后点击“刷新模型”。')
    } catch (error) { setAnalysisMessage(error instanceof Error ? error.message : String(error)) }
  }, [])

  useEffect(() => { void refreshAnalysisAgents() }, [refreshAnalysisAgents])

  const analyzeRequirement = async (item: typeof requirements[number]) => {
    if (!analysisAgentId) { setAnalysisMessage('当前没有可用的 Harness 模型会话，请先打开一个已配置模型的对话。'); return }
    setAnalysisBusyId(item.id); setAnalysisMessage(`正在分析需求 ${item.key}…`)
    try {
      const response = await fetch('/api/test-studio/requirements/analyze', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ requirementId: item.id, agentId: analysisAgentId }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? '需求分析失败')
      setAnalysisByRequirement(previous => ({ ...previous, [item.id]: result.analysis }))
      setRequirements(previous => previous.map(requirement => requirement.id === item.id ? { ...requirement, status: 'analysed' } : requirement))
      setAnalysisMessage(`需求 ${item.key} 分析完成（版本 v${result.analysis.version}），已通过证据引用校验。`)
    } catch (error) { setAnalysisMessage(error instanceof Error ? error.message : String(error)) }
    finally { setAnalysisBusyId('') }
  }

  const generateTestCases = async (item: typeof requirements[number]) => {
    const analysis = analysisByRequirement[item.id]
    if (!analysis || analysis.status !== 'reviewed') { setAnalysisMessage('请先确认最新需求分析，再生成测试用例。'); return }
    if (!analysisAgentId) { setAnalysisMessage('当前没有可用的 Harness 模型会话。'); return }
    setCaseGenerationBusyId(item.id)
    setAnalysisMessage('正在根据 ' + analysis.result.testPoints.length + ' 个已确认测试点生成用例草稿…')
    try {
      const response = await fetch('/api/test-studio/requirements/generate-cases', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ requirementId: item.id, agentId: analysisAgentId }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'AI 测试用例生成失败')
      const drafts = (result.drafts ?? []) as GeneratedDraft[]
      setGeneratedCasesByRequirement(previous => ({ ...previous, [item.id]: drafts }))
      setAnalysisMessage('已生成 ' + drafts.length + ' 条测试用例草稿。请检查步骤和断言后逐条保存。')
    } catch (error) { setAnalysisMessage(error instanceof Error ? error.message : String(error)) }
    finally { setCaseGenerationBusyId('') }
  }

  const saveGeneratedCase = async (item: typeof requirements[number], draft: GeneratedDraft) => {
    try {
      const response = await fetch('/api/test-studio/scenarios', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          projectId: item.projectId, requirementIds: [item.id], title: draft.title,
          description: draft.description, scenarioType: draft.scenarioType, tags: draft.tags,
          preconditions: draft.preconditions, steps: draft.steps, inputs: draft.inputs,
          assertions: draft.assertions, testDataRefs: [], assetRefs: [], reviewStatus: 'draft',
          sourceRefs: draft.sourceRefs,
        }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? '保存测试用例失败')
      setScenarios(previous => [result.scenario, ...previous.filter(scenario => scenario.id !== result.scenario.id)])
      setGeneratedCasesByRequirement(previous => ({ ...previous, [item.id]: (previous[item.id] ?? []).filter(candidate => candidate !== draft) }))
      setAnalysisMessage('测试用例“' + draft.title + '”已保存为草稿，可在测试用例工作台继续编辑。')
    } catch (error) { setAnalysisMessage(error instanceof Error ? error.message : String(error)) }
  }
  const loadRequirementAnalysis = async (item: typeof requirements[number]) => {
    try {
      const response = await fetch(`/api/test-studio/requirement-analyses?requirementId=${encodeURIComponent(item.id)}`)
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? '读取分析历史失败')
      const latest = result.analyses?.[0]
      if (latest) setAnalysisByRequirement(previous => ({ ...previous, [item.id]: latest }))
      else setAnalysisMessage('该需求还没有分析记录。')
    } catch (error) { setAnalysisMessage(error instanceof Error ? error.message : String(error)) }
  }

  const reviewRequirementAnalysis = async (item: typeof requirements[number], status: 'reviewed' | 'rejected') => {
    const analysis = analysisByRequirement[item.id]
    if (!analysis) return
    try {
      const response = await fetch('/api/test-studio/requirement-analyses/review', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: analysis.id, status }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? '保存审核结果失败')
      setAnalysisByRequirement(previous => ({ ...previous, [item.id]: result.analysis }))
      setAnalysisMessage(status === 'reviewed' ? '分析结果已确认。' : '分析结果已驳回，可修改需求后重新分析。')
    } catch (error) { setAnalysisMessage(error instanceof Error ? error.message : String(error)) }
  }

  const createProject = async () => {
    setBusy(true)
    try {
      const response = await fetch('/api/test-studio/projects', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...(editingProjectId ? { id: editingProjectId } : {}), name: projectName, description: projectDescription }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? '创建项目失败')
      const project = result.project as typeof projects[number]
      setProjects(previous => [...previous.filter(item => item.id !== project.id), project])
      setProjectId(project.id); setProjectName(''); setProjectDescription(''); setEditingProjectId('')
      setMessage('项目已保存到本地工作区')
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
    finally { setBusy(false) }
  }


  const importDocument = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget
    const file = input.files?.[0]
    if (!file) return
    if (!projectId) { setMessage('请先选择项目'); input.value = ''; return }
    setImporting(true)
    let imported = 0
    try {
      if (file.size > 2 * 1024 * 1024) throw new Error('需求文档不能超过 2 MiB')
      const drafts = parseRequirementDocument(await file.text(), file.name)
      if (drafts.length === 0) throw new Error('文档中没有可导入的需求章节')
      for (const [index, draft] of drafts.entries()) {
        const response = await fetch('/api/test-studio/requirements', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            projectId, key: `DOC-${Date.now()}-${index + 1}`, title: draft.title,
            description: draft.description, priority: 'medium', status: 'identified',
            acceptanceCriteria: draft.acceptanceCriteria,
            sourceRefs: [{ sourceType: 'document', sourceId: file.name, locator: draft.locator, excerpt: draft.excerpt }],
          }),
        })
        const result = await response.json()
        if (!response.ok) throw new Error(result.error ?? `导入第 ${index + 1} 条需求失败`)
        setRequirements(previous => [result.requirement, ...previous.filter(item => item.id !== result.requirement.id)])
        imported += 1
      }
      setMessage(`已从 ${file.name} 导入 ${imported} 条需求。请先审核拆分结果，再选择 Harness 模型并执行 AI 分析。`)
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      setMessage(imported > 0 ? `已导入 ${imported} 条，后续失败：${reason}` : reason)
    }
    finally { setImporting(false); input.value = '' }
  }

  const createRequirement = async () => {
    if (!projectId) return
    setBusy(true)
    try {
      const response = await fetch('/api/test-studio/requirements', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ...(editingRequirementId ? { id: editingRequirementId } : {}), projectId, key: requirementKey, title: requirementTitle, description: requirementDescription,
          priority: 'high', status: 'identified',
          acceptanceCriteria: acceptanceCriteria.split('\\n').map(value => value.trim()).filter(Boolean),
          sourceRefs: [{ sourceType: 'manual' }],
        }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? '保存需求失败')
      setRequirements(previous => [result.requirement, ...previous.filter(item => item.id !== result.requirement.id)])
      setRequirementKey(''); setRequirementTitle(''); setRequirementDescription(''); setAcceptanceCriteria(''); setEditingRequirementId('')
      setMessage('需求已保存，可继续关联测试场景')
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
    finally { setBusy(false) }
  }

  const createScenario = async () => {
    if (!projectId) return
    setBusy(true)
    try {
      const steps = JSON.parse(stepsJson) as unknown
      const assertions = JSON.parse(assertionsJson) as unknown
      if (!Array.isArray(steps)) throw new Error('测试步骤必须是 JSON 数组')
      if (!Array.isArray(assertions)) throw new Error('业务断言必须是 JSON 数组')
      for (const [index, assertion] of assertions.entries()) {
        if (!assertion || typeof assertion !== 'object' || Array.isArray(assertion)) throw new Error(`第 ${index + 1} 条断言必须是对象`)
        const item = assertion as Record<string, unknown>
        if (typeof item.id !== 'string' || !item.id.trim() || typeof item.subject !== 'string' || !item.subject.trim()
          || !['equals', 'not_equals', 'contains', 'not_contains', 'matches', 'greater_than', 'less_than', 'exists', 'is_true', 'is_false'].includes(String(item.operator))) {
          throw new Error(`第 ${index + 1} 条断言缺少有效的 id、subject 或 operator`)
        }
      }
      const response = await fetch('/api/test-studio/scenarios', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ...(editingScenarioId ? { id: editingScenarioId } : {}), projectId, title: scenarioTitle, description: scenarioDescription, scenarioType,
          requirementIds: scenarioRequirementIds.split(',').map(value => value.trim()).filter(Boolean),
          tags: [], preconditions: [], steps, inputs: {}, assertions, testDataRefs: [], assetRefs: [],
          reviewStatus: 'draft', sourceRefs: scenarios.find(item => item.id === editingScenarioId)?.sourceRefs ?? [{ sourceType: 'manual' }],
        }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? '保存测试用例失败')
      setScenarios(previous => [result.scenario, ...previous.filter(item => item.id !== result.scenario.id)])
      setScenarioTitle(''); setScenarioDescription(''); setScenarioRequirementIds(''); setAssertionsJson('[]'); setEditingScenarioId('')
      setMessage('测试场景已保存为草稿；尚未生成或执行自动化脚本')
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
    finally { setBusy(false) }
  }


  const editProject = () => {
    const project = projects.find(item => item.id === projectId)
    if (!project) return
    setEditingProjectId(project.id); setProjectName(project.name); setProjectDescription(project.description ?? '')
    setMessage('正在编辑项目；保存后会保留原有需求和用例')
  }
  const deleteProject = async () => {
    if (!projectId) return
    try {
      const response = await fetch('/api/test-studio/projects/delete', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: projectId }) })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? '删除项目失败')
      const remaining = projects.filter(item => item.id !== projectId)
      setProjects(remaining); setProjectId(remaining[0]?.id ?? '')
      setMessage('项目已删除')
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
  }
  const editRequirement = (item: typeof requirements[number]) => {
    setEditingRequirementId(item.id); setRequirementKey(item.key); setRequirementTitle(item.title)
    setRequirementDescription(item.description); setAcceptanceCriteria(item.acceptanceCriteria.join('\\n'))
    setMessage(`正在编辑需求 ${item.key}`)
  }
  const editScenario = (item: typeof scenarios[number]) => {
    setEditingScenarioId(item.id); setScenarioTitle(item.title); setScenarioDescription(item.description)
    setScenarioType(item.scenarioType as typeof scenarioType); setScenarioRequirementIds(item.requirementIds.join(', '))
    setStepsJson(JSON.stringify(item.steps, null, 2)); setAssertionsJson(JSON.stringify(item.assertions, null, 2)); setMessage(`正在编辑测试场景 ${item.title}`)
  }

  const deleteRequirement = async (id: string) => {
    try {
      const response = await fetch('/api/test-studio/requirements/delete', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id }) })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? '删除需求失败')
      setRequirements(previous => previous.filter(item => item.id !== id))
      setMessage('需求已删除')
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
  }

  const reviewScenario = async (item: typeof scenarios[number], reviewStatus: 'in_review' | 'approved' | 'rejected') => {
    try {
      const response = await fetch('/api/test-studio/scenarios/review', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: item.id, expectedVersion: item.version, reviewStatus }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? '审核测试场景失败')
      setScenarios(previous => previous.map(scenario => scenario.id === item.id ? result.scenario : scenario))
      setMessage(reviewStatus === 'approved' ? '测试场景已批准；可用于生成和审核 UI 自动化资产。' : reviewStatus === 'in_review' ? '测试场景已提交评审。' : '测试场景已驳回，关联的旧 UI 自动化资产将不能继续执行。')
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
  }

  const loadScenarioHistory = async (item: typeof scenarios[number]) => {
    setHistoryLoadingId(item.id)
    try {
      const response = await fetch(`/api/test-studio/scenarios/history?projectId=${encodeURIComponent(item.projectId)}&scenarioId=${encodeURIComponent(item.id)}`)
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? '读取测试用例版本历史失败')
      setScenarioHistory(previous => ({ ...previous, [item.id]: result.history ?? [] }))
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
    finally { setHistoryLoadingId('') }
  }

  const restoreScenarioRevision = async (item: typeof scenarios[number], targetVersion: number) => {
    setRestoringScenarioId(item.id)
    try {
      const response = await fetch('/api/test-studio/scenarios/restore', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: item.id, projectId: item.projectId, expectedVersion: item.version, targetVersion }) })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? '恢复历史版本失败')
      setScenarios(previous => previous.map(scenario => scenario.id === item.id ? result.scenario : scenario))
      setPendingScenarioRestore(null)
      setMessage(`已将 v${targetVersion} 的内容恢复为新草稿 v${result.scenario.version}；历史版本未被覆盖。`)
      await loadScenarioHistory(result.scenario)
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
    finally { setRestoringScenarioId('') }
  }

  const deleteScenario = async (id: string) => {
    try {
      const response = await fetch('/api/test-studio/scenarios/delete', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id }) })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? '删除测试场景失败')
      setScenarios(previous => previous.filter(item => item.id !== id))
      setMessage('测试场景已删除')
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
  }

  return <div className={css.content}>
    <section className={css.panelCard}>
      <div className={css.panelTitle}><h2>测试项目</h2><span>{projects.length} PROJECTS</span></div>
      <div className={css.editorGrid}>
        <div className={css.editorField}><label>当前项目</label><select value={projectId} onChange={event => setProjectId(event.target.value)}><option value="">选择项目</option>{projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}</select></div>
        <div className={css.editorField}><label>新建项目名称</label><input value={projectName} onChange={event => setProjectName(event.target.value)} placeholder="例如：集中支付系统" /></div>
        <div className={css.editorField}><label>项目描述</label><input value={projectDescription} onChange={event => setProjectDescription(event.target.value)} placeholder="项目范围或被测系统说明" /></div>
        <div className={css.apiActions}>
          <button className={css.primaryButton} type="button" disabled={busy || !projectName.trim()} onClick={() => void createProject()}>{busy ? '保存中…' : editingProjectId ? '保存项目修改' : '创建项目'}</button>
          <button className={css.secondaryButton} type="button" disabled={!projectId} onClick={editProject}>编辑当前项目</button>
          <button className={css.secondaryButton} type="button" disabled={!projectId} onClick={() => void deleteProject()}>删除当前项目</button>
          {editingProjectId && <button className={css.secondaryButton} type="button" onClick={() => { setEditingProjectId(''); setProjectName(''); setProjectDescription('') }}>取消编辑</button>}
        </div>
      </div>
    </section>
    {!projectId ? <section className={css.panelCard}><div className={css.apiEmpty}>请先创建一个测试项目，再添加需求和用例。</div></section> : mode === 'requirements' ? <>
      <section className={css.panelCard}>
        <div className={css.panelTitle}><h2>新增需求</h2><span>REQUIREMENT INTAKE</span></div>
        <div className={css.apiActions}><label className={css.secondaryButton}>导入 Markdown / TXT<input type="file" accept=".md,.txt,text/markdown,text/plain" disabled={importing || busy} onChange={event => void importDocument(event)} /></label><span>{importing ? '正在拆分文档…' : '按二级标题拆分，提取列表验收标准'}</span></div>
        <div className={css.apiActions}>
          <label>分析模型</label>
          <select value={analysisAgentId} onChange={event => setAnalysisAgentId(event.target.value)} disabled={analysisBusyId !== ''}>
            <option value="">选择当前 Harness 模型会话</option>
            {analysisAgents.map(agent => <option key={agent.id} value={agent.id}>{agent.provider} / {agent.model} · {agent.status}</option>)}
          </select>
          <button className={css.secondaryButton} type="button" onClick={() => void refreshAnalysisAgents()} disabled={analysisBusyId !== ''}>刷新模型</button>
          <span>复用已有模型配置，不需要单独填写 API Key</span>
        </div>
        <div className={css.editorGrid}>
          <div className={css.editorField}><label>需求编号</label><input value={requirementKey} onChange={event => setRequirementKey(event.target.value)} placeholder="例如：PAY-001" /></div>
          <div className={css.editorField}><label>需求标题</label><input value={requirementTitle} onChange={event => setRequirementTitle(event.target.value)} placeholder="简明描述业务需求" /></div>
          <div className={css.editorField}><label>需求描述</label><textarea rows={4} value={requirementDescription} onChange={event => setRequirementDescription(event.target.value)} /></div>
          <div className={css.editorField}><label>验收标准（每行一条）</label><textarea rows={4} value={acceptanceCriteria} onChange={event => setAcceptanceCriteria(event.target.value)} /></div>
          <div className={css.apiActions}><button className={css.primaryButton} type="button" disabled={busy || !requirementKey.trim() || !requirementTitle.trim()} onClick={() => void createRequirement()}>{busy ? '保存中…' : editingRequirementId ? '保存需求修改' : '保存需求'}</button>
            {editingRequirementId && <button className={css.secondaryButton} type="button" onClick={() => { setEditingRequirementId(''); setRequirementKey(''); setRequirementTitle(''); setRequirementDescription(''); setAcceptanceCriteria('') }}>取消编辑</button>}</div>
        </div>
      </section>
      <section className={css.panelCard}>
        <div className={css.panelTitle}><h2>需求清单</h2><span>{requirements.length} REQUIREMENTS</span></div>
        {requirements.length === 0 ? <p>当前项目还没有需求记录。</p> : (
          <div className={css.capabilityList}>
            {requirements.map(item => (
              <article className={css.historyItem} key={item.id}>
                <span className={css.capabilityDot} />
                <span>
                  <strong>{item.key} · {item.title}</strong>
                  <small>{item.status} · {item.priority} · {item.acceptanceCriteria.length} 条验收标准</small>
                </span>
                <button className={css.secondaryButton} type="button" onClick={() => editRequirement(item)}>编辑</button>
                <button className={css.secondaryButton} type="button" disabled={analysisBusyId === item.id || !analysisAgentId} onClick={() => void analyzeRequirement(item)}>
                  {analysisBusyId === item.id ? '分析中…' : 'AI 分析'}
                </button>
                <button className={css.secondaryButton} type="button" onClick={() => void loadRequirementAnalysis(item)}>分析记录</button>
                <button className={css.secondaryButton} type="button" onClick={() => void deleteRequirement(item.id)}>删除</button>
                {analysisByRequirement[item.id] && (
                  <div className={css.editorField}>
                    <strong>分析 v{analysisByRequirement[item.id]!.version} · {analysisByRequirement[item.id]!.status}</strong>
                    <p>{analysisByRequirement[item.id]!.result.summary}</p>
                    {analysisByRequirement[item.id]!.result.businessFlows.length > 0 && (
                      <>
                        <strong>业务流程</strong>
                        {analysisByRequirement[item.id]!.result.businessFlows.map((flow, index) => (
                          <p key={index}><b>{flow.name}</b>：{flow.description}<br />{flow.steps.join(' → ')}</p>
                        ))}
                      </>
                    )}
                    {analysisByRequirement[item.id]!.result.businessRules.length > 0 && (
                      <>
                        <strong>业务规则</strong>
                        {analysisByRequirement[item.id]!.result.businessRules.map((rule, index) => (
                          <p key={index}>{rule.rule}（{rule.certainty}；证据：{rule.evidence}）</p>
                        ))}
                      </>
                    )}
                    {analysisByRequirement[item.id]!.result.preconditions.length > 0 && (
                      <>
                        <strong>前置条件</strong>
                        {analysisByRequirement[item.id]!.result.preconditions.map((condition, index) => <p key={index}>{condition}</p>)}
                      </>
                    )}
                    {analysisByRequirement[item.id]!.result.acceptanceCriteria.length > 0 && (
                      <>
                        <strong>验收标准</strong>
                        {analysisByRequirement[item.id]!.result.acceptanceCriteria.map((criterion, index) => (
                          <p key={index}>{criterion.criterion}（{criterion.certainty}{criterion.evidence ? `；证据：${criterion.evidence}` : ''}）</p>
                        ))}
                      </>
                    )}
                    {analysisByRequirement[item.id]!.sourceRefs.length > 0 && (
                      <>
                        <strong>原始来源</strong>
                        {analysisByRequirement[item.id]!.sourceRefs.map((source, index) => (
                          <p key={index}>
                            {source.sourceType}{source.sourceId ? ` · ${source.sourceId}` : ''}{source.locator ? ` · ${source.locator}` : ''}
                            {source.excerpt ? <><br /><small>{source.excerpt}</small></> : null}
                          </p>
                        ))}
                      </>
                    )}
                    <strong>测试点（{analysisByRequirement[item.id]!.result.testPoints.length}）</strong>
                    {analysisByRequirement[item.id]!.result.testPoints.map((point, index) => (
                      <p key={index}>
                        <b>[{point.category} / {point.priority}] {point.title}</b><br />
                        {point.description}<br />
                        <small>验证：{point.verificationMethod}；证据：{point.evidence}；{point.certainty}</small>
                      </p>
                    ))}
                    {analysisByRequirement[item.id]!.result.ambiguities.length > 0 && (
                      <>
                        <strong>待澄清问题</strong>
                        {analysisByRequirement[item.id]!.result.ambiguities.map((question, index) => (
                          <p key={index}>{question.question}（影响：{question.impact}）</p>
                        ))}
                      </>
                    )}
                    <div className={css.apiActions}>
                      <button className={css.secondaryButton} type="button" disabled={analysisByRequirement[item.id]!.status === 'reviewed'} onClick={() => void reviewRequirementAnalysis(item, 'reviewed')}>确认分析</button>
                      <button className={css.secondaryButton} type="button" disabled={analysisByRequirement[item.id]!.status === 'rejected'} onClick={() => void reviewRequirementAnalysis(item, 'rejected')}>驳回</button>
                      <button className={css.primaryButton} type="button" disabled={analysisByRequirement[item.id]!.status !== 'reviewed' || !analysisAgentId || caseGenerationBusyId === item.id} onClick={() => void generateTestCases(item)}>
                        {caseGenerationBusyId === item.id ? '生成中…' : 'AI 生成测试用例'}
                      </button>
                    </div>
                  </div>
                )}
                {(generatedCasesByRequirement[item.id] ?? []).length > 0 && (
                  <div className={css.editorField}>
                    <strong>AI 生成的测试用例草稿（{(generatedCasesByRequirement[item.id] ?? []).length}）</strong>
                    {(generatedCasesByRequirement[item.id] ?? []).map((draft, index) => (
                      <div className={css.historyItem} key={index}>
                        <strong>{draft.title}</strong>
                        <p>{draft.description}</p>
                        <small>{draft.scenarioType} · {draft.steps.length} 步 · {draft.assertions.length} 条断言 · {draft.certainty}</small>
                        <p>前置条件：{draft.preconditions.join('；')}</p>
                        {draft.steps.map(step => <p key={step.id}>{step.id}. {step.title} — {step.instruction ?? step.target ?? ''}</p>)}
                        {draft.assertions.map(assertion => (
                          <p key={assertion.id}>断言：{assertion.subject} {assertion.operator} {assertion.expected === undefined ? '' : JSON.stringify(assertion.expected)}</p>
                        ))}
                        <small>来源证据：{draft.evidence} · 覆盖测试点：{draft.testPointIndexes.map(value => value + 1).join(', ')}</small>
                        <div className={css.apiActions}>
                          <button className={css.primaryButton} type="button" onClick={() => void saveGeneratedCase(item, draft)}>审核并保存为草稿</button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </article>
            ))}
          </div>
        )}
      </section>
    </> : <>
      <section className={css.panelCard}>
        <div className={css.panelTitle}><h2>新增测试场景</h2><span>TEST SCENARIO</span></div>
        <div className={css.editorGrid}>
          <div className={css.editorField}><label>场景标题</label><input value={scenarioTitle} onChange={event => setScenarioTitle(event.target.value)} placeholder="例如：成功创建支付单" /></div>
          <div className={css.editorField}><label>场景类型</label><select value={scenarioType} onChange={event => setScenarioType(event.target.value as typeof scenarioType)}><option value="api">API</option><option value="ui">UI</option><option value="performance">性能</option><option value="mixed">混合</option></select></div>
          <div className={css.editorField}><label>场景描述</label><textarea rows={3} value={scenarioDescription} onChange={event => setScenarioDescription(event.target.value)} /></div>
          <div className={css.editorField}><label>关联需求 ID（多个用逗号分隔）</label><input value={scenarioRequirementIds} onChange={event => setScenarioRequirementIds(event.target.value)} placeholder={requirements.map(item => item.id).slice(0, 2).join(', ')} /></div>
          <div className={css.editorField}><label>测试步骤 JSON</label><textarea rows={7} spellCheck={false} value={stepsJson} onChange={event => setStepsJson(event.target.value)} /></div>
          <div className={css.editorField}><label>业务断言 JSON</label><textarea aria-label="业务断言 JSON" rows={6} spellCheck={false} value={assertionsJson} onChange={event => setAssertionsJson(event.target.value)} placeholder={'[{"id":"assert-1","subject":"response.status","operator":"equals","expected":200}]'} /></div>
          <div className={css.apiActions}><button className={css.primaryButton} type="button" disabled={busy || !scenarioTitle.trim()} onClick={() => void createScenario()}>{busy ? '保存中…' : editingScenarioId ? '保存场景修改' : '保存为草稿'}</button>
            {editingScenarioId && <button className={css.secondaryButton} type="button" onClick={() => { setEditingScenarioId(''); setScenarioTitle(''); setScenarioDescription(''); setScenarioRequirementIds('') }}>取消编辑</button>}</div>
        </div>
      </section>
      <section className={css.panelCard}>
        <div className={css.panelTitle}><h2>测试场景</h2><span>{scenarios.length} SCENARIOS</span></div>
        {scenarios.length === 0 ? <p>当前项目还没有测试场景。</p> : <div className={css.capabilityList}>{scenarios.map(item => <article className={css.historyItem} key={item.id}><span className={css.capabilityDot} /><span><strong>{item.title}</strong><small>{item.scenarioType} · v{item.version} · {item.reviewStatus} · {item.steps.length} 步 · {item.assertions.length} 条断言</small>{item.sourceRefs.length > 0 && <small>来源证据：{item.sourceRefs.map(source => [source.sourceType, source.sourceId, source.locator].filter(Boolean).join(' · ')).join('；')}</small>}{item.sourceRefs.some(source => source.sourceType === 'agent' && source.sourceId?.startsWith('coverage-')) && item.sourceRefs.some(source => source.sourceType === 'agent' && source.excerpt) && <small>白盒建议仍需人工补充业务断言并评审；当前不代表已具备可执行断言。</small>}{item.sourceRefs.filter(source => source.excerpt).map((source, index) => <small key={`${item.id}-source-${index}`}>证据摘要：{source.excerpt}</small>)}</span><button className={css.secondaryButton} type="button" onClick={() => editScenario(item)}>编辑</button><button className={css.secondaryButton} type="button" disabled={historyLoadingId === item.id} onClick={() => void loadScenarioHistory(item)}>{historyLoadingId === item.id ? '读取历史…' : '版本历史'}</button>{item.reviewStatus === 'draft' || item.reviewStatus === 'rejected' ? <button className={css.secondaryButton} type="button" disabled={item.sourceRefs.some(source => source.sourceType === 'agent' && source.sourceId?.startsWith('coverage-')) && item.assertions.length === 0} onClick={() => void reviewScenario(item, 'in_review')}>提交评审</button> : item.reviewStatus === 'in_review' ? <button className={css.secondaryButton} type="button" disabled={item.sourceRefs.some(source => source.sourceType === 'agent' && source.sourceId?.startsWith('coverage-')) && item.assertions.length === 0} onClick={() => void reviewScenario(item, 'approved')}>审核通过</button> : <button className={css.secondaryButton} type="button" onClick={() => void reviewScenario(item, 'rejected')}>撤销批准</button>}<button className={css.secondaryButton} type="button" onClick={() => void deleteScenario(item.id)}>删除</button>{(scenarioHistory[item.id] ?? []).length > 0 && <div className={css.historyItem}><strong>版本记录（{(scenarioHistory[item.id] ?? []).length}）</strong>{(scenarioHistory[item.id] ?? []).map(revision => <div key={revision.id}><small>v{revision.version} · {revision.action} · {new Date(revision.changedAt).toLocaleString()}</small><small>{revision.snapshot.title} · {revision.snapshot.reviewStatus} · {revision.snapshot.steps.length} 步 · {revision.snapshot.assertions.length} 条断言</small>{revision.snapshot.sourceRefs.map((source, index) => <small key={`${revision.id}-source-${index}`}>来源：{[source.sourceType, source.sourceId, source.locator, source.excerpt].filter(Boolean).join(' · ')}</small>)}<div className={css.apiActions}><button className={css.secondaryButton} type="button" onClick={() => setCompareHistoryVersion(previous => ({ ...previous, [item.id]: revision.version }))}>与当前版本比较</button><button className={css.secondaryButton} type="button" onClick={() => setPendingScenarioRestore({ scenarioId: item.id, version: revision.version })}>选择恢复此版本</button>{pendingScenarioRestore?.scenarioId === item.id && pendingScenarioRestore.version === revision.version && <button className={css.primaryButton} type="button" disabled={restoringScenarioId === item.id} onClick={() => void restoreScenarioRevision(item, revision.version)}>{restoringScenarioId === item.id ? '恢复中…' : `确认恢复 v${revision.version} 为新草稿`}</button>}</div></div>)}{(() => { const selected = (scenarioHistory[item.id] ?? []).find(revision => revision.version === compareHistoryVersion[item.id]); if (!selected) return null; const fields = [{ key: 'steps', label: '步骤', current: item.steps, historical: selected.snapshot.steps }, { key: 'assertions', label: '断言', current: item.assertions, historical: selected.snapshot.assertions }, { key: 'sourceRefs', label: '来源证据', current: item.sourceRefs, historical: selected.snapshot.sourceRefs }]; const changed = fields.filter(field => JSON.stringify(field.current) !== JSON.stringify(field.historical)); return <div><strong>v{selected.version} 与当前 v{item.version} 对比</strong>{changed.length === 0 ? <small>步骤、断言和来源证据均无变化。</small> : changed.map(field => <div key={field.key}><small>{field.label}有变化</small><small>历史版本：{JSON.stringify(field.historical)}</small><small>当前版本：{JSON.stringify(field.current)}</small></div>)}</div> })()}</div>}</article>)}</div>}
      </section>
    </>}
    {analysisMessage && <p className={css.apiStatus}>{analysisMessage}</p>}
    {message && <p className={css.apiStatus}>{message}</p>}
  </div>
}


type PerformanceRuntimeOption = { engine: 'k6' | 'jmeter'; available: boolean; executablePath?: string; version?: string; verification: string; message: string }
type PerformanceRunResult = { id: string; status: string; durationMs: number; exitCode: number | null; stdout: string; stderr: string; message: string; artifacts: Record<string, string> }
type PerformanceMetricsView = { sampleCount: number; successfulRequests: number; failedRequests: number; errorRate: number; avgResponseTimeMs: number; minResponseTimeMs: number; maxResponseTimeMs: number; p50ResponseTimeMs: number; p90ResponseTimeMs: number; p95ResponseTimeMs: number; p99ResponseTimeMs: number; throughputPerSecond: number; receivedBytes: number; sentBytes: number }

const performanceMetricLabels: Record<keyof PerformanceMetricsView, string> = {
  sampleCount: '请求样本数',
  successfulRequests: '成功请求数',
  failedRequests: '失败请求数',
  errorRate: '错误率',
  avgResponseTimeMs: '平均响应时间',
  minResponseTimeMs: '最小响应时间',
  maxResponseTimeMs: '最大响应时间',
  p50ResponseTimeMs: 'P50 响应时间',
  p90ResponseTimeMs: 'P90 响应时间',
  p95ResponseTimeMs: 'P95 响应时间',
  p99ResponseTimeMs: 'P99 响应时间',
  throughputPerSecond: '吞吐量',
  receivedBytes: '接收数据量',
  sentBytes: '发送数据量',
}

function formatPerformanceMetric(key: string, value: number): string {
  const formatted = value.toLocaleString(undefined, { maximumFractionDigits: 2 })
  if (key === 'errorRate') return `${(value * 100).toFixed(2)}%`
  if (key.endsWith('ResponseTimeMs')) return `${formatted} ms`
  if (key === 'throughputPerSecond') return `${formatted} req/s`
  if (key === 'receivedBytes' || key === 'sentBytes') return `${formatted} B`
  return formatted
}
type PerformanceLogEvent = { id: number; stream: 'stdout' | 'stderr' | 'system'; text: string; at: string }
type PerformanceQualityGateView = { status: 'passed' | 'failed' | 'not_evaluated'; evaluatedAt: string; checks: Array<{ metric: string; operator: 'less_than_or_equal' | 'greater_than_or_equal'; expected: number; actual: number; passed: boolean }>; failures: string[] }
type PerformanceReportView = { schemaVersion: number; projectId: string; projectName: string; scenarioId: string; scenarioName: string; engine: 'k6' | 'jmeter'; run: { id: string; status: string; startedAt: string; finishedAt: string; durationMs: number; message: string }; metrics: PerformanceMetricsView | null; qualityGate?: PerformanceQualityGateView; outcome?: string; warnings: string[]; savedAt: string }

function PerformanceWorkspace(): ReactNode {
  const [projects, setProjects] = useState<Array<{ id: string; name: string }>>([])
  const [projectId, setProjectId] = useState('')
  const [engine, setEngine] = useState<'k6' | 'jmeter'>('k6')
  const [runtimes, setRuntimes] = useState<PerformanceRuntimeOption[]>([])
  const [executablePath, setExecutablePath] = useState('')
  const [scenarioJson, setScenarioJson] = useState(JSON.stringify({
    id: 'smoke-performance', name: 'Authorized smoke performance test', baseUrl: 'https://example.com',
    requests: [{ id: 'home', name: 'Home page', method: 'GET', url: 'https://example.com/', expectedStatus: 200 }],
    load: { virtualUsers: 1, duration: '30s', rampUp: '5s' },
    qualityGate: { maxP95ResponseTimeMs: 500, maxErrorRate: 0.01, minThroughputPerSecond: 1 },
  }, null, 2))
  const [approved, setApproved] = useState(false)
  const [busy, setBusy] = useState(false)
  const [runId, setRunId] = useState('')
  const [message, setMessage] = useState('检查运行时、目标地址和负载配置；确认授权后再启动。')
  const [result, setResult] = useState<PerformanceRunResult | null>(null)
  const [warnings, setWarnings] = useState<string[]>([])
  const [qualityGate, setQualityGate] = useState<PerformanceQualityGateView | null>(null)
  const [outcome, setOutcome] = useState('')
  const [liveLogs, setLiveLogs] = useState<PerformanceLogEvent[]>([])
  const [runtimeMessage, setRuntimeMessage] = useState('尚未检测')
  const [historyReports, setHistoryReports] = useState<PerformanceReportView[]>([])
  const [currentMetrics, setCurrentMetrics] = useState<PerformanceMetricsView | null>(null)
  const [selectedBaselineId, setSelectedBaselineId] = useState('')
  const [selectedCompareId, setSelectedCompareId] = useState('')
  const [historyLoading, setHistoryLoading] = useState(false)
  const refresh = useCallback(async () => {
    try {
      const [projectsResponse, runtimesResponse] = await Promise.all([fetch('/api/test-studio/projects'), fetch('/api/test-studio/performance/runtimes')])
      const [projectState, runtimeState] = await Promise.all([projectsResponse.json(), runtimesResponse.json()])
      if (!projectsResponse.ok) throw new Error(projectState.error ?? '无法读取测试项目')
      if (!runtimesResponse.ok) throw new Error(runtimeState.error ?? '无法检测性能运行时')
      const items = (projectState.projects ?? []) as Array<{ id: string; name: string }>
      const found = (runtimeState.runtimes ?? []) as PerformanceRuntimeOption[]
      setProjects(items); setProjectId(current => current || items[0]?.id || '')
      setRuntimes(found); setRuntimeMessage(found.map(item => `${item.engine}: ${item.message}`).join(' · '))
      const selected = found.find(item => item.engine === engine && item.available && item.executablePath)
      if (selected?.executablePath) setExecutablePath(current => current || selected.executablePath!)
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
  }, [engine])
  const loadHistory = useCallback(async () => {
    if (!projectId) { setHistoryReports([]); return }
    setHistoryLoading(true)
    try {
      const response = await fetch(`/api/test-studio/performance/runs/history?projectId=${encodeURIComponent(projectId)}`)
      const payload = await response.json()
      if (!response.ok) throw new Error(payload.error ?? '无法读取性能测试历史')
      setHistoryReports(Array.isArray(payload.reports) ? payload.reports as PerformanceReportView[] : [])
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
    finally { setHistoryLoading(false) }
  }, [projectId])
  useEffect(() => { void refresh() }, [refresh])
  useEffect(() => { setSelectedBaselineId(''); setSelectedCompareId(''); setCurrentMetrics(null); void loadHistory() }, [loadHistory])
  useEffect(() => {
    if (!runId) return
    let stopped = false
    let cursor = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const poll = async () => {
      try {
        const response = await fetch(`/api/test-studio/performance/runs/logs?runId=${encodeURIComponent(runId)}&after=${cursor}`)
        if (response.ok) {
          const payload = await response.json() as { events?: PerformanceLogEvent[]; nextCursor?: number; active?: boolean }
          const events = Array.isArray(payload.events) ? payload.events : []
          if (events.length) { cursor = Number(payload.nextCursor) || events[events.length - 1]!.id; setLiveLogs(current => [...current, ...events].slice(-500)) }
          if (!payload.active && events.length === 0) return
        }
      } catch { /* transient polling errors are retried while the run is active */ }
      if (!stopped) timer = setTimeout(() => { void poll() }, 700)
    }
    void poll()
    return () => { stopped = true; if (timer) clearTimeout(timer) }
  }, [runId])
  const run = async () => {
    setBusy(true); setResult(null); setCurrentMetrics(null); setWarnings([]); setQualityGate(null); setOutcome(''); setLiveLogs([])
    const id = `perf-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`
    setRunId(id); setMessage('正在通过 Desktop Host 校验并启动本地执行器…')
    try {
      const scenario: unknown = JSON.parse(scenarioJson)
      const response = await fetch('/api/test-studio/performance/runs', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId, engine, executablePath, runId: id, approved, scenario }),
      })
      const payload = await response.json()
      if (!response.ok) throw new Error(payload.error ?? `Host returned HTTP ${response.status}`)
      setResult(payload.run as PerformanceRunResult)
      setCurrentMetrics(payload.metrics as PerformanceMetricsView | null)
      setWarnings(Array.isArray(payload.warnings) ? payload.warnings : [])
      setQualityGate(payload.qualityGate as PerformanceQualityGateView | null)
      setOutcome(typeof payload.outcome === 'string' ? payload.outcome : payload.run?.status ?? '')
      await loadHistory()
      setMessage(payload.run?.message ?? '性能测试已完成')
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
    finally { setBusy(false) }
  }
  const cancel = async () => {
    if (!runId) return
    try {
      const response = await fetch('/api/test-studio/performance/runs/cancel', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ runId }),
      })
      const payload = await response.json()
      if (!response.ok) throw new Error(payload.error ?? '取消请求失败')
      setMessage('已发送取消请求，等待执行器退出…')
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
  }
  const selectedRuntime = runtimes.find(item => item.engine === engine)
  return <div className={css.content}>
    <section className={css.panelCard}>
      <div className={css.panelTitle}><h2>本地性能测试执行器</h2><span>K6 · JMETER</span></div>
      <div className={css.editorGrid}>
        <div className={css.editorField}><label>测试项目</label><select value={projectId} onChange={event => setProjectId(event.target.value)}><option value="">选择已授权工作区项目</option>{projects.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></div>
        <div className={css.editorField}><label>执行引擎</label><select value={engine} onChange={event => { setEngine(event.target.value as 'k6' | 'jmeter'); setExecutablePath(''); setApproved(false) }}><option value="k6">k6</option><option value="jmeter">Apache JMeter</option></select></div>
        <div className={css.editorField}><label>本地可执行文件绝对路径</label><input value={executablePath} onChange={event => setExecutablePath(event.target.value)} placeholder={selectedRuntime?.executablePath ?? '例如 /opt/homebrew/bin/k6'} /></div>
        <div className={css.apiActions}><button className={css.secondaryButton} type="button" disabled={busy} onClick={() => void refresh()}>重新检测</button><span>{selectedRuntime?.verification ?? 'not_verified'} · {selectedRuntime?.message ?? runtimeMessage}</span></div>
      </div>
    </section>
    <section className={css.panelCard}>
      <div className={css.panelTitle}><h2>场景与负载配置</h2><span>REVIEW BEFORE RUN</span></div>
      <div className={css.editorField}><label>性能场景 JSON（请求目标必须在 Host 允许的 Origin 中）</label><textarea rows={16} spellCheck={false} value={scenarioJson} onChange={event => { setScenarioJson(event.target.value); setApproved(false) }} /></div>
      <label className={css.performanceApproval}><input type="checkbox" checked={approved} onChange={event => setApproved(event.target.checked)} /> 我已确认测试目标归我方所有或已获得授权，并理解最多 500 VU、最长 10 分钟的限制。</label>
      <div className={css.apiActions}>
        <button className={css.primaryButton} type="button" disabled={busy || !projectId || !executablePath.trim() || !approved} onClick={() => void run()}>{busy ? '执行中…' : '确认并启动性能测试'}</button>
        <button className={css.secondaryButton} type="button" disabled={!busy || !runId} onClick={() => void cancel()}>取消执行</button>
        <span className={css.apiStatus}>{message}</span>
      </div>
    </section>
    {(busy || liveLogs.length > 0) && <section className={css.panelCard}>
      <div className={css.panelTitle}><h2>实时执行日志</h2><span>{busy ? 'LIVE' : 'COMPLETED'} · {liveLogs.length} EVENTS</span></div>
      <pre className={css.performanceOutput}>{liveLogs.length ? liveLogs.map(event => `[${new Date(event.at).toLocaleTimeString()}] [${event.stream}] ${event.text}`).join('\\n') : '等待执行器输出…'}</pre>
    </section>}
    {result && qualityGate && <section className={css.panelCard}>
      <div className={css.panelTitle}><h2>性能质量门禁</h2><span>{qualityGate.status === 'passed' ? 'PASSED' : qualityGate.status === 'failed' ? 'FAILED' : 'NOT EVALUATED'}</span></div>
      {qualityGate.status === 'not_evaluated' ? <p className={css.apiStatus}>未执行门禁判定：未配置阈值或没有可用的标准化指标。缺少指标不会被视为通过。</p> : <>
        <div className={css.performanceHistoryList}>
          {qualityGate.checks.map((check, index) => <article className={css.historyItem} key={`${check.metric}-${index}`}>
            <span className={css.capabilityDot} />
            <span><strong>{check.metric} · {check.passed ? '通过' : '未通过'}</strong><small>实际值 {check.actual.toFixed(3)} · 目标 {check.operator === 'less_than_or_equal' ? '≤' : '≥'} {check.expected}</small></span>
          </article>)}
        </div>
        {qualityGate.failures.map((failure, index) => <p key={index}>{failure}</p>)}
      </>}
      <p className={css.apiStatus}>质量结论：{outcome === 'failed' ? '失败（质量阈值未满足）' : qualityGate.status === 'passed' ? '通过' : '未判定'}</p>
    </section>}
    {result && currentMetrics && <section className={css.panelCard}>
      <div className={css.panelTitle}><h2>标准化性能指标</h2><span>{currentMetrics.sampleCount} SAMPLES</span></div>
      <div className={css.performanceMetricGrid}>
        <article><small>平均响应时间</small><strong>{currentMetrics.avgResponseTimeMs.toFixed(1)} ms</strong></article>
        <article><small>P95 响应时间</small><strong>{currentMetrics.p95ResponseTimeMs.toFixed(1)} ms</strong></article>
        <article><small>P99 响应时间</small><strong>{currentMetrics.p99ResponseTimeMs.toFixed(1)} ms</strong></article>
        <article><small>吞吐量</small><strong>{currentMetrics.throughputPerSecond.toFixed(2)} req/s</strong></article>
        <article><small>错误率</small><strong>{(currentMetrics.errorRate * 100).toFixed(2)}%</strong></article>
        <article><small>成功 / 失败</small><strong>{currentMetrics.successfulRequests} / {currentMetrics.failedRequests}</strong></article>
      </div>
    </section>}
    <section className={css.panelCard}>
      <div className={css.panelTitle}><h2>性能执行历史</h2><span>{historyLoading ? 'LOADING…' : `${historyReports.length} REPORTS`}</span></div>
      {historyReports.length === 0 ? <p className={css.apiStatus}>当前项目还没有可读取的性能报告。完成一次 k6 或 JMeter 执行后，报告会保存在项目工作区。</p> : <>
        <div className={css.performanceHistoryList}>
          {historyReports.map(report => <article className={css.historyItem} key={report.run.id}>
            <span className={css.capabilityDot} />
            <span><strong>{report.scenarioName} · {report.engine.toUpperCase()} · {report.outcome ?? report.run.status} · 门禁 {report.qualityGate?.status ?? '未配置'}</strong><small>{new Date(report.run.startedAt).toLocaleString()} · {report.metrics ? `P95 ${report.metrics.p95ResponseTimeMs.toFixed(1)} ms · ${report.metrics.throughputPerSecond.toFixed(2)} req/s` : '缺少可解析的指标文件'}</small></span>
            <button className={css.secondaryButton} type="button" onClick={() => setSelectedBaselineId(report.run.id)}>{selectedBaselineId === report.run.id ? '当前基线' : '设为基线'}</button>
            <button className={css.secondaryButton} type="button" onClick={() => { setCurrentMetrics(null); setSelectedCompareId(report.run.id) }}>{selectedCompareId === report.run.id ? '对比对象' : '选为对比'}</button>
          </article>)}
        </div>
        {selectedBaselineId && <div className={css.performanceCompare}>
          <div className={css.panelTitle}><h3>与基线比较</h3><button className={css.secondaryButton} type="button" onClick={() => setSelectedBaselineId('')}>清除基线</button></div>
          {(() => {
            const baseline = historyReports.find(report => report.run.id === selectedBaselineId)
            if (!baseline?.metrics) return <p className={css.apiStatus}>所选基线没有可比较的指标。</p>
            const comparison = currentMetrics ?? historyReports.find(report => report.run.id === selectedCompareId)?.metrics ?? null
            if (!comparison) return <p className={css.apiStatus}>请选择一条历史记录作为对比对象，或先完成一次新执行。</p>
            const pairs: Array<[string, keyof PerformanceMetricsView, boolean]> = [
              ['平均响应时间', 'avgResponseTimeMs', true], ['P95 响应时间', 'p95ResponseTimeMs', true],
              ['P99 响应时间', 'p99ResponseTimeMs', true], ['吞吐量', 'throughputPerSecond', false],
              ['错误率', 'errorRate', true],
            ]
            return <table className={css.performanceCompareTable}><thead><tr><th>指标</th><th>基线</th><th>对比对象</th><th>变化</th></tr></thead><tbody>
              {pairs.map(([label, key, lowerBetter]) => {
                const current = comparison[key]
                const before = baseline.metrics![key]
                const delta = before === 0 ? null : ((current - before) / Math.abs(before)) * 100
                const improved = current === before ? null : lowerBetter ? current < before : current > before
                return <tr key={key}><td>{label}</td><td>{before.toFixed(2)}</td><td>{current.toFixed(2)}</td><td>{delta === null ? '—' : `${delta > 0 ? '+' : ''}${delta.toFixed(1)}%`} {improved === null ? '' : improved ? '改善' : '退化'}</td></tr>
              })}
            </tbody></table>
          })()}
        </div>}
      </>}
    </section>
    {result && <section className={css.panelCard}>
      <div className={css.panelTitle}><h2>执行结果</h2><span>{result.status.toUpperCase()} · {result.durationMs} MS</span></div>
      <p>{result.message} · Exit code: {String(result.exitCode)}</p>
      {warnings.map((warning, index) => <p key={index}>{warning}</p>)}
      <div className={css.editorField}><label>标准输出</label><pre className={css.performanceOutput}>{result.stdout || '（无标准输出）'}</pre></div>
      <div className={css.editorField}><label>错误输出</label><pre className={css.performanceOutput}>{result.stderr || '（无错误输出）'}</pre></div>
      <div className={css.editorField}><label>结果产物路径</label><pre className={css.performanceOutput}>{JSON.stringify(result.artifacts, null, 2)}</pre></div>
    </section>}
  </div>
}


type JavaAnalysisProject = { id: string; name: string; workspacePath?: string }
type JavaCoverageCounterView = { missed: number; covered: number; total: number; percentage: number | null }
type JavaCoverageReportView = {
  totals: {
    lines: JavaCoverageCounterView | null
    branches: JavaCoverageCounterView | null
    instructions: JavaCoverageCounterView | null
    methods: JavaCoverageCounterView | null
    classes: JavaCoverageCounterView | null
  }
  packages: Array<{ name: string; classes: Array<{ classId: string | null; name: string; sourceFile: string | null; methods: Array<{ name: string; descriptor: string; firstLine: number | null; counters: Array<{ type: string; missed: number; covered: number; total: number; percentage: number | null }> }> }> }>
  uncovered: {
    methods: Array<{ className: string; methodName: string; descriptor: string }>
    lines: Array<{ className: string | null; sourceFile: string; line: number }>
    branches: Array<{ className: string | null; sourceFile: string; line: number; missed: number }>
  }
}
type JavaClassVerificationResult = {
  reportId: string
  reportFingerprint: string | null
  scannedAt: string
  classInventoryFingerprint: string
  buildDirectory: string
  classFileCount: number
  totalBytes: number
  diagnostics: Array<{ path: string; reason: string }>
  matches: Array<{
    className: string; reportClassId: string | null; classFileId: string | null
    classFileSha256: string | null
    status: 'missing-class-id' | 'missing-class-file' | 'ambiguous-class-file' | 'class-id-mismatch' | 'matched'
    paths: string[]
    methods: Array<{
      name: string; descriptor: string; firstLine: number | null
      status: 'matched' | 'missing-method' | 'missing-class-id' | 'missing-class-file' | 'ambiguous-class-file' | 'class-id-mismatch'
      accessFlags: number | null
      kind: 'constructor' | 'static-initializer' | 'method' | null
      isBridge: boolean | null
      isSynthetic: boolean | null
    }>
  }>
  summary: { matched: number; missingClassId: number; missingClassFile: number; ambiguous: number; mismatched: number }
  verificationLevel: 'bytecode-identity-only'
  sourceIdentity: 'unverified'
  buildIdentity: 'unverified'
}
type JavaCoverageReportRecord = {
  id: string; projectId: string; reportName: string; importedAt: string; reportFingerprint: string | null
  provenance: { format: 'jacoco-xml'; buildIdentity: 'unverified'; sourceIdentity: 'unverified' }
  report: JavaCoverageReportView
}
type JavaAnalysisResult = {
  projectId: string
  parser: { id: string; grammarVersion: string }
  sourceFingerprint: string
  files: Array<{
    path: string; packageName: string | null
    imports: Array<{ name: string; isStatic: boolean; isWildcard: boolean }>
    declarations: Array<{ id: string; kind: string; name: string; ownerId: string | null; qualifiedName: string; signature: string | null; parameterTypes?: string[]; parameterTypesComplete: boolean; range: { startLine: number; endLine: number }; annotations: string[] }>
    callSites: Array<{ id: string; kind: string; name: string; receiver: string | null; range: { startLine: number; endLine: number } }>
    diagnostics: Array<{ code: string; message: string; range?: { startLine: number; endLine: number } }>
  }>
  diagnostics: Array<{ code: string; path: string | null; message: string }>
  totalBytes: number
  callGraph: {
    nodes: Array<{ id: string; path: string; kind: string; name: string; qualifiedName: string; signature: string | null }>
    edges: Array<{ id: string; sourceId: string; callSiteId: string; targetId: string | null; resolution: 'resolved' | 'unresolved' | 'ambiguous'; reason: string }>
    resolvedCount: number; unresolvedCount: number; ambiguousCount: number
  }
  endpoints?: Array<{
    id: string; httpMethod: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH' | 'ANY'
    path: string; qualifiedName: string; declarationId: string; sourcePath: string
    startLine: number; endLine: number; evidence: string[]
    callChain?: {
      root: { id: string; qualifiedName: string } | null
      nodes: Array<{ id: string; path: string; name: string; qualifiedName: string }>
      edges: Array<{ id: string; sourceId: string; targetId: string | null; resolution: string }>
      unresolvedEdges: Array<{ id: string; sourceId: string; resolution: string; reason: string }>
      parameterFlows: Array<{
        confidence: 'resolved' | 'candidate'
        edgeId: string; sourceQualifiedName: string; targetQualifiedName: string
        bindings: Array<{ index: number; parameterName: string | null; parameterType: string | null; argumentExpression: string | null; argumentType: string | null; evidence: 'source-expression' | 'argument-position-only' }>
      }>
      dataFlowRelations?: Array<{
        id: string; kind: 'variable-initializer' | 'variable-assignment' | 'return-value'
        targetIdentifier: string | null; sourceIdentifiers: string[]; expression: string
        sourcePath: string; startLine: number; endLine: number; evidence: 'tree-sitter-syntax'
      }>
      crossMethodDataFlows?: Array<{
        id: string; confidence: 'resolved' | 'candidate'
        caller: string; callee: string; parameterName: string; argumentExpression: string | null
        targetIdentifier: string | null; sourceIdentifiers: string[]; sourcePath: string
        startLine: number; endLine: number
      }>
      crossMethodReturnFlows?: Array<{
        id: string; confidence: 'resolved' | 'candidate'
        caller: string; callee: string; receiverVariable: string
        returnedExpression: string; returnedIdentifiers: string[]
        callerPath: string; callerLine: number; calleePath: string; calleeLine: number
      }>
      fieldAccessFacts?: Array<{
        id: string; ownerQualifiedName: string | null; receiverExpression: string; fieldName: string
        access: 'read' | 'write' | 'read-write'; sourcePath: string; startLine: number; endLine: number
        receiverType?: string; objectInstanceId?: string
        confidence: 'syntax-only' | 'declared-on-current-class' | 'resolved-local-object-instance'
      }>
      fieldStateFlows?: Array<{
        id: string; ownerQualifiedName: string; fieldName: string; objectInstanceId?: string
        writerMethod: string; writerPath: string; writerLine: number
        readerMethod: string; readerPath: string; readerLine: number
        confidence: 'candidate'
        evidence: 'same-owner-and-field-name' | 'same-local-allocation-site-and-field'
        limitation: 'instance-identity-and-control-flow-unresolved' | 'aliasing-and-control-flow-unresolved'
      }>
      objectInstanceFacts?: Array<{
        id: string; variableName: string; declaredType: string; allocatedType: string
        methodName: string; sourcePath: string; startLine: number; endLine: number
        bindingKind: 'allocation' | 'alias' | 'parameter'
        confidence: 'resolved-local-constructor-binding' | 'resolved-local-alias-binding' | 'resolved-cross-method-parameter-binding'
      }>
      springDependencyFacts?: Array<{
        id: string; ownerQualifiedName: string; dependencyName: string; dependencyType: string
        injectionKind: 'field' | 'constructor' | 'resource'; injectionAnnotation: string
        sourcePath: string; startLine: number; endLine: number
        resolution: 'resolved' | 'ambiguous' | 'unresolved'
        targetTypeQualifiedName?: string; implementationDeclarationIds: string[]; evidence: string
        qualifierName?: string; beanCandidateDeclarationIds: string[]; selectedBeanDeclarationId?: string
        beanResolution: 'resolved' | 'ambiguous' | 'unresolved'
      }>
    }
  }>
}

function JavaAnalysisWorkspace(): ReactNode {
  const [projects, setProjects] = useState<JavaAnalysisProject[]>([])
  const [projectId, setProjectId] = useState('')
  const [pathsText, setPathsText] = useState('src/main/java/com/example/Application.java')
  const [result, setResult] = useState<JavaAnalysisResult | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('选择项目并授权工作区，输入项目内 Java 源文件的相对路径后即可分析。')
  const [coverageReports, setCoverageReports] = useState<JavaCoverageReportRecord[]>([])
  const [selectedCoverage, setSelectedCoverage] = useState<JavaCoverageReportRecord | null>(null)
  const [coverageStatus, setCoverageStatus] = useState('覆盖率来自真实 JaCoCo 运行时报告；静态分析不会生成覆盖率。')
  const [classBuildDirectory, setClassBuildDirectory] = useState('target/classes')
  const [classVerification, setClassVerification] = useState<JavaClassVerificationResult | null>(null)
  const [classVerificationBusy, setClassVerificationBusy] = useState(false)
  const [classVerificationStatus, setClassVerificationStatus] = useState('选择报告和编译产物目录后，可核对 JaCoCo class ID。')
  const [savingRecommendationId, setSavingRecommendationId] = useState('')
  const [savedRecommendationIds, setSavedRecommendationIds] = useState<string[]>([])
  const [recommendationSaveStatus, setRecommendationSaveStatus] = useState('')
  const [exportingRecommendationId, setExportingRecommendationId] = useState('')
  const [draftExportStatus, setDraftExportStatus] = useState('')

  const selectedProject = projects.find(item => item.id === projectId)

  useEffect(() => {
    if (!projectId) { setCoverageReports([]); setSelectedCoverage(null); return }
    setCoverageReports([])
    setSelectedCoverage(null)
    setCoverageStatus('正在读取当前项目已导入的 JaCoCo 报告…')
    let alive = true
    void fetch(`/api/test-studio/projects/java-coverage?projectId=${encodeURIComponent(projectId)}`)
      .then(async response => {
        const payload = await response.json()
        if (!response.ok) throw new Error(payload.error ?? '读取 JaCoCo 报告失败')
        return payload as { reports?: JavaCoverageReportRecord[] }
      })
      .then(payload => {
        if (!alive) return
        const reports = payload.reports ?? []
        setCoverageReports(reports)
        setSelectedCoverage(reports[0] ?? null)
        setCoverageStatus(reports.length ? `已加载 ${reports.length} 份当前项目 JaCoCo 报告。` : '当前项目尚未导入 JaCoCo 运行时报告。')
      })
      .catch(error => { if (alive) setCoverageStatus(error instanceof Error ? error.message : String(error)) })
    return () => { alive = false }
  }, [projectId])

  useEffect(() => {
    let alive = true
    void fetch('/api/test-studio/projects').then(async response => {
      const payload = await response.json()
      if (!response.ok) throw new Error(payload.error ?? '读取测试项目失败')
      return payload as { projects?: JavaAnalysisProject[] }
    }).then(payload => {
      if (!alive) return
      const items = payload.projects ?? []
      setProjects(items)
      setProjectId(current => current || items[0]?.id || '')
    }).catch(error => { if (alive) setMessage(error instanceof Error ? error.message : String(error)) })
    return () => { alive = false }
  }, [])

  const chooseWorkspace = async () => {
    if (!projectId) { setMessage('请先选择一个测试项目。'); return }
    try {
      const picker = window.__DSH_DIRECTORY_PICKER__
      if (!picker) throw new Error('目录选择器仅在 AI-Test-Studio Desktop 版中可用。')
      const workspacePath = await picker.pick()
      if (!workspacePath) return
      setBusy(true)
      const response = await fetch('/api/test-studio/projects/workspace', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId, workspacePath }),
      })
      const payload = await response.json()
      if (!response.ok) throw new Error(payload.error ?? '授权项目工作区失败')
      setProjects(previous => previous.map(item => item.id === projectId ? payload.project : item))
      setMessage('工作区已由 Desktop 原生目录选择器授权。')
      setResult(null)
      setClassVerification(null)
      setClassVerificationStatus('工作区授权已更新，请重新执行 class 文件核验。')
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
    finally { setBusy(false) }
  }

  const verifyClassFiles = async () => {
    if (!projectId || !selectedCoverage || !classBuildDirectory.trim()) {
      setClassVerificationStatus('请先选择项目、JaCoCo 报告和编译产物目录。')
      return
    }
    setClassVerificationBusy(true)
    setClassVerification(null)
    setClassVerificationStatus('正在重新扫描编译产物并核对 class ID…')
    try {
      const response = await fetch('/api/test-studio/projects/java-class-files/verify', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId, reportId: selectedCoverage.id, relativeDirectory: classBuildDirectory.trim() }),
      })
      const payload = await response.json()
      if (!response.ok) throw new Error(payload.error ?? 'class 文件核验失败')
      setClassVerification(payload as JavaClassVerificationResult)
      setClassVerificationStatus('核验完成。结果仅表示 JaCoCo class ID 与当前扫描到的字节码身份一致，不证明源码或构建来源可信。')
    } catch (error) {
      setClassVerificationStatus(error instanceof Error ? error.message : String(error))
    } finally {
      setClassVerificationBusy(false)
    }
  }

  const importCoverage = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget
    const file = input.files?.[0]
    if (!file) return
    if (!projectId) { setCoverageStatus('请先选择测试项目。'); input.value = ''; return }
    if (file.size > 20 * 1024 * 1024) { setCoverageStatus('JaCoCo XML 超过 20 MiB 导入上限。'); input.value = ''; return }
    setBusy(true)
    setCoverageStatus(`正在导入 ${file.name}…`)
    try {
      const xml = await file.text()
      const response = await fetch('/api/test-studio/projects/java-coverage', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId, xml }),
      })
      const payload = await response.json()
      if (!response.ok) throw new Error(payload.error ?? `JaCoCo 导入失败（HTTP ${response.status}）`)
      const record = payload.report as JavaCoverageReportRecord
      setCoverageReports(previous => [record, ...previous])
      setSelectedCoverage(record)
      setClassVerification(null)
      setClassVerificationStatus('新报告已导入，请重新执行 class 文件核验。')
      setCoverageStatus(`已导入真实运行时报告：${record.reportName} · ${record.report.totals.lines?.covered ?? 0}/${record.report.totals.lines?.total ?? 0} 行覆盖；构建身份与源码身份未验证`)
    } catch (error) {
      setCoverageStatus(`导入失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setBusy(false)
      input.value = ''
    }
  }

  const saveRecommendationAsScenario = async (item: ReturnType<typeof buildJavaTestGapRecommendations>[number]) => {
    if (!selectedProject || !selectedCoverage || savedRecommendationIds.includes(item.id)) return
    setSavingRecommendationId(item.id)
    setRecommendationSaveStatus('正在保存测试用例草稿…')
    try {
      const response = await fetch('/api/test-studio/scenarios', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          projectId: selectedProject.id,
          title: `Java 白盒缺口：${item.target}`,
          description: item.objective + ' 本场景由白盒证据生成，需人工补充业务预期与可执行断言。',
          scenarioType: 'mixed',
          tags: ['java-whitebox', 'coverage-gap', 'review-required'],
          preconditions: ['已导入关联的 JaCoCo 运行时报告；执行前需确认测试环境、输入数据及业务规则。'],
          steps: item.suggestedChecks.map((instruction, index) => ({
            id: `java-check-${index + 1}`, kind: 'custom', title: `验证建议 ${index + 1}`, instruction,
          })),
          inputs: {}, assertions: [], testDataRefs: [], assetRefs: [],
          sourceRefs: [{ sourceType: 'agent', sourceId: selectedCoverage.id,
            locator: `${item.target} · ${item.id}`, excerpt: [...item.evidence, item.rationale].join('；').slice(0, 4000) }],
        }),
      })
      const payload = await response.json()
      if (!response.ok) throw new Error(payload.error ?? '保存测试用例草稿失败')
      setSavedRecommendationIds(previous => [...previous, item.id])
      setRecommendationSaveStatus(`已保存为测试用例草稿：${payload.scenario?.title ?? item.target}（待人工评审）`)
    } catch (error) {
      setRecommendationSaveStatus(`保存失败：${error instanceof Error ? error.message : String(error)}`)
    } finally { setSavingRecommendationId('') }
  }

  const generateAndExportJavaDraft = async (item: ReturnType<typeof buildJavaTestGapRecommendations>[number]) => {
    if (!selectedProject?.workspacePath || !result || exportingRecommendationId) return
    const paths = pathsText.split(/\r?\n/).map(path => path.trim()).filter(Boolean)
    setExportingRecommendationId(item.id)
    setDraftExportStatus(`正在为 ${item.target} 生成 JUnit 5 草稿…`)
    try {
      const generatedResponse = await fetch('/api/test-studio/java/test-drafts/generate', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId: selectedProject.id, paths, sourceFingerprint: result.sourceFingerprint, recommendation: item }),
      })
      const generated = await generatedResponse.json()
      if (!generatedResponse.ok) throw new Error(generated.error ?? 'JUnit 草稿生成失败')
      if (!Array.isArray(generated.drafts) || generated.drafts.length === 0) throw new Error('没有生成可导出的 JUnit 草稿')
      const exportResponse = await fetch('/api/test-studio/java/test-drafts/export', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId: selectedProject.id, drafts: generated.drafts.map(draft => ({ fileName: draft.fileName, source: draft.source })) }),
      })
      const exported = await exportResponse.json()
      if (!exportResponse.ok) throw new Error(exported.error ?? 'JUnit 草稿导出失败')
      const files = (exported.files ?? []).map(file => file.path).join('；')
      const warnings = generated.drafts.flatMap(draft => draft.warnings ?? [])
      setDraftExportStatus(`已导出 ${exported.files?.length ?? 0} 个待审核 JUnit 草稿：${files}${warnings.length ? '。注意：' + [...new Set(warnings)].join('；') : ''}`)
    } catch (error) {
      setDraftExportStatus(`生成 / 导出失败：${error instanceof Error ? error.message : String(error)}`)
    } finally { setExportingRecommendationId('') }
  }

  const analyze = async () => {
    const paths = pathsText.split(/\r?\n/).map(path => path.trim()).filter(Boolean)
    if (!projectId) { setMessage('请选择测试项目。'); return }
    if (!selectedProject?.workspacePath) { setMessage('请先通过 Desktop 原生目录选择器授权项目工作区。'); return }
    if (!paths.length) { setMessage('至少输入一个项目工作区内的 Java 相对路径。'); return }
    setBusy(true); setResult(null); setMessage('正在读取选定源码并构建调用图…')
    try {
      const response = await fetch('/api/test-studio/projects/java-analysis', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId, paths }),
      })
      const payload = await response.json()
      if (!response.ok) throw new Error(payload.error ?? `Java 分析失败（HTTP ${response.status}）`)
      setResult(payload as JavaAnalysisResult)
      const graph = payload.callGraph as JavaAnalysisResult['callGraph']
      setMessage(`分析完成：${payload.files?.length ?? 0} 个文件，${graph.nodes.length} 个声明，${graph.resolvedCount} 条已解析调用，${graph.unresolvedCount} 条未解析，${graph.ambiguousCount} 条存在歧义。`)
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
    finally { setBusy(false) }
  }

  const declarations = result?.callGraph.nodes ?? []
  const declarationById = new Map(declarations.map(node => [node.id, node]))
  const callSiteById = new Map((result?.files ?? []).flatMap(file => file.callSites.map(call => [call.id, { ...call, path: file.path }] as const)))
  const lineForCall = (edgeId: string) => {
    const callSiteId = result?.callGraph.edges.find(edge => edge.id === edgeId)?.callSiteId
    const call = callSiteId ? callSiteById.get(callSiteId) : undefined
    return call ? `${call.path}:${call.range.startLine}` : ''
  }

  return <div className={css.content}>
    <section className={css.panelCard}>
      <div className={css.panelTitle}><h2>Java 源码分析</h2><span>STATIC ANALYSIS · LOCAL ONLY</span></div>
      <p>分析器只读取授权工作区内指定的 .java 文件，不运行 Maven / Gradle，不执行项目代码。路径必须是工作区相对路径；单次最多 100 个文件。</p>
      <div className={css.editorGrid}>
        <div className={css.editorField}><label>测试项目</label><select value={projectId} disabled={busy || savingRecommendationId !== '' || exportingRecommendationId !== ''} onChange={event => { setProjectId(event.target.value); setResult(null); setClassVerification(null); setClassVerificationStatus('项目已切换，请重新执行 class 文件核验。') }}><option value="">选择测试项目</option>{projects.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></div>
        <div className={css.editorField}><label>项目工作区</label><div className={css.apiActions}><button className={css.secondaryButton} type="button" disabled={busy || savingRecommendationId !== '' || exportingRecommendationId !== '' || !projectId} onClick={() => void chooseWorkspace()}>选择 / 重新授权工作区</button><span className={css.apiStatus}>{selectedProject?.workspacePath ?? '尚未授权'}</span></div></div>
        <div className={css.editorField}><label>Java 文件相对路径（每行一个）</label><textarea rows={6} spellCheck={false} disabled={busy || savingRecommendationId !== '' || exportingRecommendationId !== ''} value={pathsText} onChange={event => setPathsText(event.target.value)} placeholder="src/main/java/com/example/OrderController.java" /></div>
      </div>
      <div className={css.apiActions}><button className={css.primaryButton} type="button" disabled={busy || savingRecommendationId !== '' || exportingRecommendationId !== '' || !selectedProject?.workspacePath || !pathsText.trim()} onClick={() => void analyze()}>{busy ? '分析中…' : '分析源码并生成调用图'}</button><span className={css.apiStatus}>{message}</span></div>
    </section>
    <section className={css.panelCard}>
      <div className={css.panelTitle}><h2>JaCoCo 运行时覆盖率</h2><span>IMPORTED RUNTIME EVIDENCE</span></div>
      <p>导入测试执行后生成的 JaCoCo XML。报告会关联到当前测试项目并保存在本地项目数据中；静态源码分析不等于运行覆盖率。注意：标准 XML 导入本身不能证明报告对应当前源码或构建产物，除非另有可验证的构建身份；当前版本会将这两项身份明确标记为未验证。</p>
      <div className={css.editorGrid}>
        <div className={css.editorField}><label>导入 JaCoCo XML（最大 20 MiB）</label><input type="file" aria-label="导入 JaCoCo XML（最大 20 MiB）" accept=".xml,application/xml,text/xml" disabled={busy || !projectId} onChange={event => void importCoverage(event)} /></div>
        <div className={css.editorField}><label>已关联报告</label><select value={selectedCoverage?.id ?? ''} onChange={event => { setSelectedCoverage(coverageReports.find(item => item.id === event.target.value) ?? null); setClassVerification(null); setClassVerificationStatus('报告已切换，请重新执行 class 文件核验。') }}><option value="">选择已导入报告</option>{coverageReports.map(item => <option key={item.id} value={item.id}>{item.reportName} · {new Date(item.importedAt).toLocaleString()}</option>)}</select></div>
      </div>
      <p className={css.apiStatus}>{coverageStatus}</p>
      {selectedCoverage && <>
        <p className={css.apiStatus} role="note">来源边界：此报告确实来自导入的 JaCoCo XML，但未携带可验证的构建 / 源码身份。方法名、描述符和源码位置匹配仅表示结构性关联，不足以证明覆盖率是在当前这份源码上执行得到。生成的缺口建议必须人工核对构建版本。</p>
        <div className={css.editorGrid}>
          <div className={css.editorField}><label>编译产物目录（工作区相对路径）</label><input value={classBuildDirectory} onChange={event => { setClassBuildDirectory(event.target.value); setClassVerification(null) }} placeholder="target/classes 或 build/classes" /></div>
          <div className={css.editorField}><label>Class 文件核验</label><div className={css.apiActions}><button className={css.secondaryButton} type="button" disabled={classVerificationBusy || busy || !selectedProject?.workspacePath || !selectedCoverage} onClick={() => void verifyClassFiles()}>{classVerificationBusy ? '核验中…' : '扫描并核验 class ID'}</button><span className={css.apiStatus}>{classVerificationStatus}</span></div></div>
        </div>
        {classVerification && <>
          <p className={css.apiStatus}>本次扫描：{classVerification.buildDirectory} · class 文件 {classVerification.classFileCount} 个 · {classVerification.totalBytes.toLocaleString()} bytes · 匹配 {classVerification.summary.matched} · 缺少 class ID {classVerification.summary.missingClassId} · 缺少 class 文件 {classVerification.summary.missingClassFile} · 重复歧义 {classVerification.summary.ambiguous} · ID 不匹配 {classVerification.summary.mismatched}</p>
          <p className={css.apiStatus} role="note">核验级别：bytecode identity only。扫描时间：{new Date(classVerification.scannedAt).toLocaleString()}。编译产物清单 SHA-256：{classVerification.classInventoryFingerprint}。报告指纹：{classVerification.reportFingerprint ?? '不可用'}。源码身份和构建身份仍未验证；文件变化后必须重新扫描。</p>
          <div><table><thead><tr><th>类</th><th>状态</th><th>JaCoCo class ID</th><th>class 文件路径</th><th>class SHA-256</th></tr></thead><tbody>
            {classVerification.matches.map((item, index) => <Fragment key={item.className + ':' + index}><tr><td>{item.className}</td><td>{({ matched: '匹配', 'missing-class-id': '报告缺少 ID', 'missing-class-file': '缺少 class 文件', 'ambiguous-class-file': '重复类歧义', 'class-id-mismatch': 'ID 不匹配' } as const)[item.status]}</td><td>{item.reportClassId ?? '—'}</td><td>{item.paths.join(', ') || '—'}</td><td>{item.classFileSha256 ?? '—'}</td></tr>{item.methods.map((method, methodIndex) => <tr key={item.className + ':' + method.name + method.descriptor + ':' + methodIndex}><td>↳ {method.name}{method.descriptor} · L{method.firstLine ?? '—'}</td><td>{method.status === 'matched' ? '方法签名匹配' : method.status === 'missing-method' ? '字节码中未找到方法' : ({ 'missing-class-id': '类 ID 缺失', 'missing-class-file': 'class 文件缺失', 'ambiguous-class-file': '类文件有歧义', 'class-id-mismatch': '类 ID 不匹配' } as const)[method.status]}</td><td>{method.kind === 'constructor' ? '构造方法' : method.kind === 'static-initializer' ? '静态初始化' : '普通方法'}{method.isBridge ? ' · bridge' : ''}{method.isSynthetic ? ' · synthetic' : ''} · ACC {method.accessFlags == null ? '—' : method.accessFlags.toString(16).padStart(4, '0')}</td><td colSpan={2}>方法签名匹配不代表源码行映射已验证</td></tr>)}</Fragment>)}
          </tbody></table></div>
          {classVerification.diagnostics.length > 0 && <div className={css.apiStatus}>扫描诊断：{classVerification.diagnostics.map(item => `${item.path}: ${item.reason}`).join('；')}</div>}
        </>}
        <p className={css.apiStatus}>报告 SHA-256：{selectedCoverage.reportFingerprint ?? '历史报告未保存原始 XML 指纹'} · 含 class ID 的类：{selectedCoverage.report.packages.flatMap(pkg => pkg.classes).filter(item => typeof item.classId === 'string').length} / {selectedCoverage.report.packages.flatMap(pkg => pkg.classes).length}。Class ID 可用于与相同 JaCoCo / class 文件证据交叉核对，但不是源码指纹。</p>
        <div className={css.performanceMetricGrid}>
          <article><small>行覆盖率</small><strong>{selectedCoverage.report.totals.lines?.percentage == null ? (selectedCoverage.report.totals.lines ? '—' : '未提供') : `${selectedCoverage.report.totals.lines.percentage.toFixed(1)}%`}</strong><small>{selectedCoverage.report.totals.lines ? `覆盖 ${selectedCoverage.report.totals.lines.covered} / ${selectedCoverage.report.totals.lines.total}` : '报告未包含行计数器'}</small></article>
          <article><small>分支覆盖率</small><strong>{selectedCoverage.report.totals.branches?.percentage == null ? (selectedCoverage.report.totals.branches ? '—' : '未提供') : `${selectedCoverage.report.totals.branches.percentage.toFixed(1)}%`}</strong><small>{selectedCoverage.report.totals.branches ? `覆盖 ${selectedCoverage.report.totals.branches.covered} / ${selectedCoverage.report.totals.branches.total}` : '报告未包含分支计数器'}</small></article>
          <article><small>指令覆盖率</small><strong>{selectedCoverage.report.totals.instructions?.percentage == null ? (selectedCoverage.report.totals.instructions ? '—' : '未提供') : `${selectedCoverage.report.totals.instructions.percentage.toFixed(1)}%`}</strong><small>{selectedCoverage.report.totals.instructions ? `覆盖 ${selectedCoverage.report.totals.instructions.covered} / ${selectedCoverage.report.totals.instructions.total}` : '报告未包含指令计数器'}</small></article>
          <article><small>方法覆盖率</small><strong>{selectedCoverage.report.totals.methods?.percentage == null ? (selectedCoverage.report.totals.methods ? '—' : '未提供') : `${selectedCoverage.report.totals.methods.percentage.toFixed(1)}%`}</strong></article>
          <article><small>类覆盖率</small><strong>{selectedCoverage.report.totals.classes?.percentage == null ? (selectedCoverage.report.totals.classes ? '—' : '未提供') : `${selectedCoverage.report.totals.classes.percentage.toFixed(1)}%`}</strong></article>
          <article><small>未覆盖方法</small><strong>{selectedCoverage.report.uncovered.methods.length}</strong></article>
        </div>
        <div className={css.editorField}>
          <strong>未覆盖方法（最多展示 20 项）</strong>
          {selectedCoverage.report.uncovered.methods.length === 0 ? <p className={css.apiStatus}>报告中没有未覆盖方法记录。</p> : selectedCoverage.report.uncovered.methods.slice(0, 20).map((item, index) => <p key={`${item.className}:${item.methodName}:${item.descriptor}:${index}`}><b>{item.className.replaceAll('/', '.')}</b> · {item.methodName}{item.descriptor}</p>)}
        </div>
        <div className={css.editorField}>
          <strong>未覆盖源码行（最多展示 20 项）</strong>
          {selectedCoverage.report.uncovered.lines.length === 0 ? <p className={css.apiStatus}>报告中没有未覆盖行记录。</p> : selectedCoverage.report.uncovered.lines.slice(0, 20).map((item, index) => <p key={`${item.sourceFile}:${item.line}:${index}`}>{item.className?.replaceAll('/', '.') ?? item.sourceFile} · 第 {item.line} 行</p>)}
        </div>
        <div className={css.editorField}>
          <strong>未覆盖源码行定位</strong>
          {!result ? <p className={css.apiStatus}>执行 Java 源码分析后，可将 JaCoCo 未覆盖行关联到具体方法声明。</p> : (() => {
            const lineMappings = mapUncoveredJavaLinesToDeclarations(selectedCoverage.report.uncovered.lines, result.files)
            return lineMappings.length === 0
              ? <p className={css.apiStatus}>报告中没有未覆盖源码行。</p>
              : lineMappings.slice(0, 100).map(item => <article className={css.historyItem} key={item.id}>
                <span className={css.capabilityDot} />
                <span>
                  <strong>{(item.sourcePath ?? item.sourceFile) + ':' + item.line} · {item.status === 'matched' ? '方法已定位' : item.status === 'ambiguous' ? '定位有歧义' : '未定位到方法'}</strong>
                  <small>{item.declaration ? item.declaration.qualifiedName + ' · 方法行 ' + item.declaration.range.startLine + '–' + item.declaration.range.endLine : item.reason}</small>
                  {item.status === 'ambiguous' && <small>候选方法：{item.candidates.map(candidate => candidate.qualifiedName).join('；') || '多个源码文件'}</small>}
                </span>
              </article>)
          })()}
        </div>
        <div className={css.editorField}>
          <strong>未覆盖方法与静态调用链</strong>
          {!result ? <p className={css.apiStatus}>请先执行上方 Java 源码分析，再关联 JaCoCo 方法与静态调用图。</p> : (() => {
            const mappings = mapJavaCoverageToDeclarations(selectedCoverage.report, result.files)
            const correlated = correlateJavaCoverageWithCallGraph(mappings, result.callGraph,
              result.files.flatMap(file => file.callSites.map(call => ({ ...call, path: file.path }))))
            const uncovered = correlated.filter(item => item.coverageState === 'uncovered' || item.coverageState === 'partial')
            const visible = uncovered.length ? uncovered : correlated
            return visible.length === 0
              ? <p className={css.apiStatus}>当前 JaCoCo 报告没有可关联的方法记录。</p>
              : <>
                <p className={css.apiStatus}>未覆盖 / 部分覆盖 {uncovered.length} 个方法；展示最多 100 项。调用图仅显示静态分析可确认的关系。</p>
                {visible.slice(0, 100).map(item => <article className={css.historyItem} key={item.id}>
                  <span className={css.capabilityDot} />
                  <span>
                    <strong>{item.className}.{item.methodName}{item.descriptor} · {item.coverageState === 'uncovered' ? '未覆盖' : item.coverageState === 'partial' ? '部分覆盖' : item.coverageState === 'covered' ? '已覆盖' : '覆盖数据未知'} · {item.status === 'matched' ? '源码已匹配' : item.status === 'ambiguous' ? '源码匹配有歧义' : '源码未匹配'}</strong>
                    <small>{item.declaration ? item.declaration.qualifiedName + ' · ' + item.declaration.range.startLine + '–' + item.declaration.range.endLine + ' 行 · ' + (item.methodCounter ? '方法计数 ' + item.methodCounter.covered + '/' + item.methodCounter.total : '无运行时方法计数') : item.reason}</small>
                    <small>JaCoCo class ID：{item.classId ?? '报告未提供'}（类身份线索，不代表源码构建已验证）</small>
                    <small>调用者：{item.callers.length ? item.callers.map(caller => caller.name + '（' + caller.callSite + '）').join('；') : item.graphState === 'entry-or-isolated' ? '无已解析入边（可能是入口 / 孤立方法）' : '无法建立可靠关联'}</small>
                    <small>被调用：{item.callees.length ? item.callees.map(callee => callee.name + '（' + callee.callSite + ' · ' + callee.resolution + '）').join('；') : item.graphState === 'entry-or-isolated' ? '无已识别出边' : '无法建立可靠关联'}</small>
                  </span>
                </article>)}
              </>
          })()}
        </div>
        <div className={css.editorField}>
          <strong>测试缺口建议（草稿）</strong>
          {!result ? <p className={css.apiStatus}>需要源码分析与真实 JaCoCo 方法计数，才会生成有证据的建议。</p> : (() => {
            const mappings = mapJavaCoverageToDeclarations(selectedCoverage.report, result.files)
            const correlated = correlateJavaCoverageWithCallGraph(mappings, result.callGraph,
              result.files.flatMap(file => file.callSites.map(call => ({ ...call, path: file.path }))))
            const recommendations = buildJavaTestGapRecommendations(correlated)
            return recommendations.length === 0
              ? <p className={css.apiStatus}>当前没有满足条件的测试缺口：需有未覆盖 / 部分覆盖的真实方法计数，且源码声明必须唯一匹配。歧义、未匹配或无运行时计数不会生成建议。</p>
              : <>
                <p className={css.apiStatus}>生成 {recommendations.length} 条待评审建议。它们是测试设计草稿，不是已生成或已执行的测试用例；业务预期需结合需求确认。</p>
                {recommendationSaveStatus && <p className={css.apiStatus} role="status">{recommendationSaveStatus}</p>}
                {draftExportStatus && <p className={css.apiStatus} role="status">{draftExportStatus}</p>}
                {recommendations.slice(0, 100).map(item => <article className={css.historyItem} key={item.id}>
                  <span className={css.capabilityDot} />
                  <span>
                    <strong>{item.target} · 待评审草稿</strong>
                    <small>{item.objective}</small>
                    {item.suggestedChecks.map((check, index) => <small key={index}>{index + 1}. {check}</small>)}
                    <small>证据：{item.evidence.join('；')}</small>
                    <small>{item.rationale}</small>
                    <button className={css.secondaryButton} type="button" disabled={savingRecommendationId !== '' || savedRecommendationIds.includes(item.id)} onClick={() => void saveRecommendationAsScenario(item)}>{savedRecommendationIds.includes(item.id) ? '已保存为测试用例草稿' : savingRecommendationId === item.id ? '保存中…' : '保存为测试用例草稿'}</button>
                    <button className={css.secondaryButton} type="button" disabled={busy || exportingRecommendationId !== '' || !selectedProject?.workspacePath} onClick={() => void generateAndExportJavaDraft(item)}>{exportingRecommendationId === item.id ? '生成 / 导出中…' : '生成 JUnit 5 并导出到项目'}</button>
                  </span>
                </article>)}
              </>
          })()}
        </div>
      </>}
    </section>
    {result && <>
      <section className={css.panelCard}>
        <div className={css.panelTitle}><h2>分析摘要</h2><span>{result.parser.id} · {result.parser.grammarVersion}</span></div>
        <div className={css.performanceMetricGrid}>
          <article><small>源码文件</small><strong>{result.files.length}</strong></article>
          <article><small>类 / 方法 / 字段声明</small><strong>{result.callGraph.nodes.length}</strong></article>
          <article><small>已解析调用</small><strong>{result.callGraph.resolvedCount}</strong></article>
          <article><small>未解析 / 歧义</small><strong>{result.callGraph.unresolvedCount} / {result.callGraph.ambiguousCount}</strong></article>
        </div>
        <p className={css.apiStatus}>读取 {result.totalBytes.toLocaleString()} bytes。调用图采用保守静态解析，未解析或歧义调用不代表运行时一定失败。</p>
      </section>
      <section className={css.panelCard}>
        <div className={css.panelTitle}><h2>类、方法与字段</h2><span>{declarations.length} DECLARATIONS</span></div>
        {result.files.map(file => <div className={css.editorField} key={file.path}>
          <strong>{file.path}</strong><small>{file.packageName ? `package ${file.packageName}` : '未声明 package'}</small>
          {file.declarations.map(declaration => <p key={declaration.id}><b>{declaration.kind}</b> · {declaration.qualifiedName}{declaration.signature ? ` · ${declaration.signature}` : ''} <small>行 {declaration.range.startLine}–{declaration.range.endLine}</small>{declaration.annotations.length ? ` · ${declaration.annotations.join(' ')}` : ''}</p>)}
          {file.diagnostics.map((diagnostic, index) => <p key={index}>{diagnostic.code}：{diagnostic.message}</p>)}
        </div>)}
      </section>
      <section className={css.panelCard}>
        <div className={css.panelTitle}><h2>Spring 接口映射</h2><span>{result.endpoints?.length ?? 0} ENDPOINTS</span></div>
        {!result.endpoints?.length ? <p className={css.apiStatus}>当前所选源码未识别到明确的 Spring MVC 路由注解；自定义组合注解和其他 Web 框架暂不推断。</p> : <div className={css.capabilityList}>
          {result.endpoints.map(endpoint => <article className={css.historyItem} key={endpoint.id}>
            <span className={css.capabilityDot} />
            <span><strong>{endpoint.httpMethod} {endpoint.path}</strong><small>{endpoint.qualifiedName} · {endpoint.sourcePath}:{endpoint.startLine}-{endpoint.endLine}</small><small>{endpoint.evidence.join(' · ')}</small>
              {endpoint.callChain?.nodes.length ? <small>可达调用链：{endpoint.callChain.nodes.map(item => item.qualifiedName).join(' → ')}</small> : <small>尚无已解析的下游本地调用</small>}
              {!!endpoint.callChain?.parameterFlows.length && endpoint.callChain.parameterFlows.map(flow => <small key={flow.edgeId}>{flow.confidence === 'resolved' ? '参数传递：' : '候选参数映射（实参类型证据不足）：'}{flow.sourceQualifiedName} → {flow.targetQualifiedName} · {flow.bindings.map(binding => `${binding.argumentExpression ?? `参数 #${binding.index + 1}`} → ${binding.parameterName ?? `参数 #${binding.index + 1}`}`).join('；')}</small>)}
              {!!endpoint.callChain?.dataFlowRelations?.length && endpoint.callChain.dataFlowRelations.map(relation => <small key={relation.id}>数据依赖（{relation.kind === 'variable-initializer' ? '变量初始化' : relation.kind === 'variable-assignment' ? '变量赋值' : '返回值'}）：{relation.targetIdentifier ? `${relation.targetIdentifier} ← ` : 'return ← '}{relation.sourceIdentifiers.join('、') || '无可识别变量引用'} · {relation.sourcePath}:{relation.startLine}-{relation.endLine}</small>)}
              {!!endpoint.callChain?.fieldStateFlows?.length && endpoint.callChain.fieldStateFlows.map(flow => <small key={flow.id}>候选字段状态关联：{flow.ownerQualifiedName}.{flow.fieldName}{flow.objectInstanceId ? '（同一局部构造分配点）' : ''} · {flow.writerMethod}（{flow.writerPath}:{flow.writerLine}）→ {flow.readerMethod}（{flow.readerPath}:{flow.readerLine}）· {flow.limitation === 'aliasing-and-control-flow-unresolved' ? '变量别名、重赋值及执行顺序尚未确认' : '同一对象实例及执行顺序尚未确认'}</small>)}
              {!!endpoint.callChain?.objectInstanceFacts?.length && endpoint.callChain.objectInstanceFacts.map(fact => <small key={fact.id}>对象变量绑定：{fact.methodName} · {fact.variableName} : {fact.declaredType} = {fact.bindingKind === 'allocation' ? `new ${fact.allocatedType}` : fact.bindingKind === 'alias' ? `别名引用 ${fact.allocatedType}` : `方法参数接收 ${fact.allocatedType}`} · {fact.sourcePath}:{fact.startLine}-{fact.endLine} · {fact.bindingKind === 'alias' ? '局部简单赋值别名已关联；后续重赋值按位置失效' : fact.bindingKind === 'parameter' ? '已解析调用实参与目标方法形参；复用调用方对象身份' : '构造分配点已定位'}</small>)}
              {!!endpoint.callChain?.springDependencyFacts?.length && endpoint.callChain.springDependencyFacts.map(fact => <small key={fact.id}>Spring 依赖注入：{fact.ownerQualifiedName}.{fact.dependencyName} : {fact.dependencyType} · {fact.injectionKind === 'constructor' ? '构造器注入' : fact.injectionKind === 'resource' ? '@Resource 字段注入' : '字段注入'}（{fact.injectionAnnotation}）· {fact.resolution === 'resolved' ? `目标类型已定位：${fact.targetTypeQualifiedName}` : fact.resolution === 'ambiguous' ? '目标类型存在歧义' : '目标类型未在当前分析文件中找到'} · ${fact.implementationDeclarationIds.length} 个实现类候选 · ${fact.qualifierName ? `限定 Bean：${fact.qualifierName}` : '未指定 Qualifier'} · ${fact.beanResolution === 'resolved' ? `Bean 已定位：${fact.selectedBeanDeclarationId}` : fact.beanResolution === 'ambiguous' ? `Bean 存在歧义（${fact.beanCandidateDeclarationIds.length} 个候选）` : '未找到匹配 Bean'} · ${fact.sourcePath}:${fact.startLine}-${fact.endLine}</small>)}
              {!!endpoint.callChain?.fieldAccessFacts?.length && endpoint.callChain.fieldAccessFacts.map(fact => <small key={fact.id}>字段{fact.access === 'read' ? '读取' : fact.access === 'write' ? '写入' : '读写'}：{fact.ownerQualifiedName ?? '未知所属类'}.{fact.receiverExpression}.{fact.fieldName} · {fact.confidence === 'declared-on-current-class' ? '当前类声明已匹配' : fact.confidence === 'resolved-local-object-instance' ? `接收对象已定位：${fact.receiverType ?? '未知类型'}` : '仅语法证据'} · {fact.sourcePath}:{fact.startLine}-{fact.endLine}</small>)}
              {!!endpoint.callChain?.crossMethodReturnFlows?.length && endpoint.callChain.crossMethodReturnFlows.map(flow => <small key={flow.id}>{flow.confidence === 'resolved' ? '跨方法返回值：' : '候选返回值关联：'}{flow.callee} return {flow.returnedExpression} → {flow.caller}.{flow.receiverVariable} · {flow.calleePath}:{flow.calleeLine} → {flow.callerPath}:{flow.callerLine}</small>)}
              {!!endpoint.callChain?.crossMethodDataFlows?.length && endpoint.callChain.crossMethodDataFlows.map(flow => <small key={flow.id}>{flow.confidence === 'resolved' ? '跨方法数据依赖：' : '候选跨方法数据依赖：'}{flow.caller} 实参 {flow.argumentExpression ?? '未知'} → {flow.callee}.{flow.parameterName} → {flow.targetIdentifier ?? 'return'} ← {flow.sourceIdentifiers.join('、') || '无可识别变量引用'} · {flow.sourcePath}:{flow.startLine}-{flow.endLine}</small>)}
              {!!endpoint.callChain?.unresolvedEdges.length && <small>未解析调用：{endpoint.callChain.unresolvedEdges.length}（不计入可达链路）</small>}
            </span>
          </article>)}
        </div>}
      </section>
      <section className={css.panelCard}>
        <div className={css.panelTitle}><h2>方法调用关系</h2><span>{result.callGraph.edges.length} EDGES</span></div>
        {result.callGraph.edges.length === 0 ? <p className={css.apiStatus}>所选文件中没有可识别的方法或构造器调用。</p> : <div className={css.capabilityList}>
          {result.callGraph.edges.map(edge => {
            const source = declarationById.get(edge.sourceId)
            const target = edge.targetId ? declarationById.get(edge.targetId) : undefined
            const call = callSiteById.get(edge.callSiteId)
            return <article className={css.historyItem} key={edge.id}>
              <span className={css.capabilityDot} />
              <span><strong>{source?.qualifiedName ?? '未知调用方'} → {target?.qualifiedName ?? call?.name ?? '外部 / 未解析目标'}</strong><small>{lineForCall(edge.callSiteId)} · {edge.resolution} · {edge.reason}{call?.receiver ? ` · receiver: ${call.receiver}` : ''}</small></span>
            </article>
          })}
        </div>}
      </section>
      {(result.diagnostics.length > 0 || result.files.some(file => file.diagnostics.length > 0)) && <section className={css.panelCard}>
        <div className={css.panelTitle}><h2>解析与文件诊断</h2><span>WARNINGS</span></div>
        {[...result.diagnostics.map(item => `${item.path ?? 'workspace'} · ${item.code}: ${item.message}`), ...result.files.flatMap(file => file.diagnostics.map(item => `${file.path} · ${item.code}: ${item.message}`))].map((item, index) => <p key={index}>{item}</p>)}
      </section>}
    </>}
  </div>
}
