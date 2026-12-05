import { useEffect, useRef, useState, type ChangeEvent, type ReactNode } from 'react'
import { importHar, importOpenApi } from '@ai-test-studio/api-import'
import type { ApiRequestCase } from '@ai-test-studio/api-import'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import css from './TestStudioPage.module.css'

type SectionId = 'overview' | 'requirements' | 'cases' | 'ui' | 'api' | 'performance' | 'runs' | 'reports' | 'extensions'

const sections: readonly { id: SectionId; label: string; title: string; description: string; detail: string }[] = [
  { id: 'overview', label: '工作台', title: '测试工作台', description: '从需求理解到自动化执行，统一管理测试资产与质量结果。', detail: '项目概览、最近活动与质量趋势将在接入项目数据后展示。' },
  { id: 'requirements', label: '需求分析', title: '需求分析', description: '导入需求文档，提取业务流程、验收标准和可验证的测试点。', detail: '下一阶段接入 PDF、Word、Markdown 和需求链接解析，并保留原文引用与人工确认。' },
  { id: 'cases', label: '测试用例', title: '测试用例', description: '把需求拆解为可追踪、可评审、可版本化的测试场景。', detail: '统一场景模型将关联需求、前置条件、步骤、数据、断言与执行资产。' },
  { id: 'ui', label: 'UI 自动化', title: 'UI 自动化', description: '通过浏览器录制、自然语言生成和 Playwright 执行验证用户流程。', detail: '将复用 Harness 的浏览器操作与 Playwright MCP 能力，补齐录制、回放、截图和 Trace 管理。' },
  { id: 'api', label: 'API 自动化', title: 'API 自动化', description: '从 HAR、OpenAPI 或请求样例生成接口用例，并支持本地回放。', detail: '计划支持请求编辑、环境变量、凭据引用、断言、关联提取和批量执行。' },
  { id: 'performance', label: '性能测试', title: '性能测试', description: '将业务场景转换为 k6 或 JMeter 脚本，配置负载模型并执行。', detail: '执行器将以插件方式接入 k6、JMeter，后续可扩展 Locust。' },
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
  const currentRequest = apiRequests[selectedRequest]
  const current = sections.find(section => section.id === active) ?? sections[0]!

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
            <Metric label="测试项目" value="—" note="尚未创建项目" />
            <Metric label="测试用例" value="—" note="等待需求导入" />
            <Metric label="最近执行" value="—" note="暂无执行记录" />
            <Metric label="需求覆盖率" value="—" note="需要真实执行与追踪数据" />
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
              <div className={css.emptyActivity}><span className={css.emptyIcon}>◷</span><strong>还没有活动记录</strong><p>导入需求或创建项目后，相关操作会显示在这里。</p></div>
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
            const next: ApiRequestCase = { id: `manual-${Date.now()}`, name: 'GET /get', method: 'GET', url: 'https://httpbin.org/get', headers: [], query: [], source: { format: 'har', entryIndex: -1 }, reviewRequired: true, warnings: [] }
            setApiRequests(previous => [...previous, next])
            setSelectedRequest(apiRequests.length)
            setApiStatus('已创建请求草稿；执行前请确认目标地址和授权范围')
            setApiResponse('')
          }}
          onSelect={setSelectedRequest}
          onChange={(updated) => setApiRequests(previous => previous.map((item, index) => index === selectedRequest ? updated : item))}
          onRun={async () => {
            if (!currentRequest) return
            setApiBusy(true); setApiResponse(''); setApiStatus('正在通过 Desktop Host 执行请求…')
            try {
              const response = await fetch('/api/test-studio/replay', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
                id: currentRequest.id, method: currentRequest.method, url: currentRequest.url,
                headers: Object.fromEntries(currentRequest.headers.filter(item => !item.redacted).map(item => [item.name, item.value])),
                body: currentRequest.body?.text, expectedStatus: currentRequest.expectedResponse?.status,
              }) })
              const result = await response.json()
              if (!response.ok) throw new Error(result.error ?? `Host returned HTTP ${response.status}`)
              setApiResponse(JSON.stringify(result, null, 2)); setApiStatus(result.passed ? '请求完成：断言通过' : '请求完成：断言未通过')
            } catch (error) { setApiStatus(`执行未完成：${error instanceof Error ? error.message : String(error)}`) }
            finally { setApiBusy(false) }
          }}
        />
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

function Metric({ label, value, note }: { label: string; value: string; note: string }): ReactNode {
  return <article className={css.metric}><span>{label}</span><strong>{value}</strong><small>{note}</small></article>
}

function Capability({ label, value }: { label: string; value: string }): ReactNode {
  return <div className={css.capability}><span className={css.capabilityDot} /><div><strong>{label}</strong><small>{value}</small></div><span className={css.capabilityArrow}>↗</span></div>
}


function ApiWorkspace(props: {
  requests: ApiRequestCase[]; selectedIndex: number; status: string; busy: boolean; response: string
  onImport(event: ChangeEvent<HTMLInputElement>): void; onNew(): void; onSelect(index: number): void
  onChange(request: ApiRequestCase): void; onRun(): void
}): ReactNode {
  const request = props.requests[props.selectedIndex]
  const [environments, setEnvironments] = useState<Array<{ id: string; name: string; baseUrl: string; variables: Record<string, unknown> }>>([])
  const [secrets, setSecrets] = useState<Array<{ id: string; name: string }>>([])
  const [history, setHistory] = useState<Array<{ id: string; status: string; startedAt: string; durationMs: number; total: number; passed: number; failed: number; message: string }>>([])
  const [environmentId, setEnvironmentId] = useState('')
  const [environmentName, setEnvironmentName] = useState('开发环境')
  const [baseUrl, setBaseUrl] = useState('')
  const [environmentVariables, setEnvironmentVariables] = useState('{}')
  const [secretName, setSecretName] = useState('API Token')
  const [secretValue, setSecretValue] = useState('')
  const [workflowJson, setWorkflowJson] = useState('[]')
  const [workflowBusy, setWorkflowBusy] = useState(false)
  const workflowAbortRef = useRef<AbortController | null>(null)
  const [workflowOutput, setWorkflowOutput] = useState('')
  const [historyDetail, setHistoryDetail] = useState('')
  const [settingsMessage, setSettingsMessage] = useState('')

  useEffect(() => {
    let alive = true
    void fetch('/api/test-studio/state').then(async response => {
      if (!response.ok) throw new Error(`读取工作区失败：${response.status}`)
      return response.json()
    }).then((state: { environments?: typeof environments; secrets?: typeof secrets; history?: typeof history }) => {
      if (!alive) return
      setEnvironments(state.environments ?? [])
      setSecrets(state.secrets ?? [])
      setHistory(state.history ?? [])
      const first = state.environments?.[0]
      if (first) {
        setEnvironmentId(first.id); setEnvironmentName(first.name); setBaseUrl(first.baseUrl ?? '')
        setEnvironmentVariables(JSON.stringify(first.variables ?? {}, null, 2))
      }
    }).catch(error => { if (alive) setSettingsMessage(error instanceof Error ? error.message : String(error)) })
    return () => { alive = false }
  }, [])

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
    try {
      const response = await fetch(`/api/test-studio/history?id=${encodeURIComponent(id)}`)
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? '读取执行详情失败')
      setHistoryDetail(JSON.stringify(result, null, 2))
    } catch (error) { setHistoryDetail(error instanceof Error ? error.message : String(error)) }
  }

  const runWorkflow = async () => {
    setWorkflowBusy(true); setWorkflowOutput('工作流执行中…')
    const controller = new AbortController()
    workflowAbortRef.current = controller
    try {
      const steps = JSON.parse(workflowJson) as unknown
      const response = await fetch('/api/test-studio/workflow', { method: 'POST', signal: controller.signal, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'API 工作流', environmentId: environmentId || undefined, steps }) })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? `Host returned HTTP ${response.status}`)
      setWorkflowOutput(JSON.stringify(result, null, 2))
      const refreshed = await fetch('/api/test-studio/state').then(value => value.json()) as { history?: typeof history }
      setHistory(refreshed.history ?? [])
    } catch (error) { setWorkflowOutput(error instanceof DOMException && error.name === 'AbortError' ? '已发送取消请求；Host 正在结束当前请求并保存执行状态。' : `执行失败：${error instanceof Error ? error.message : String(error)}`) }
    finally { workflowAbortRef.current = null; setWorkflowBusy(false) }
  }
  const update = (patch: Partial<ApiRequestCase>) => { if (request) props.onChange({ ...request, ...patch }) }
  return <div className={css.content}>
    <section className={css.apiToolbar}>
      <div><span className={css.sectionKicker}>API WORKSPACE</span><h2>请求集合</h2><p>HAR 导入、请求编辑与 Host 侧安全回放</p></div>
      <div className={css.apiActions}>
        <label className={css.secondaryButton}>导入 HAR / OpenAPI JSON<input type="file" accept=".har,.json,application/json" onChange={props.onImport} /></label>
        <button className={css.secondaryButton} type="button" onClick={props.onNew}>新建请求</button>
        <button className={css.primaryButton} type="button" disabled={!request || props.busy} onClick={props.onRun}>{props.busy ? '执行中…' : '执行请求'}</button>
      </div>
    </section>
    <section className={css.apiWorkspace}>
      <aside className={css.requestList}>
        <div className={css.listHeading}>请求列表 <span>{props.requests.length}</span></div>
        {props.requests.length === 0 ? <div className={css.apiEmpty}>尚无请求<br/>导入 HAR 或新建请求</div> : props.requests.map((item, index) =>
          <button type="button" key={item.id} onClick={() => props.onSelect(index)} className={`${css.requestItem} ${index === props.selectedIndex ? css.requestSelected : ''}`}>
            <strong>{item.method}</strong><span>{item.name}</span>{item.reviewRequired && <i title="需要人工检查">!</i>}
          </button>)}
      </aside>
      <div className={css.requestEditor}>
        {!request ? <div className={css.apiEmpty}>选择一个请求开始编辑</div> : <>
          <div className={css.requestName}>{request.name}</div>
          <div className={css.urlRow}>
            <select aria-label="HTTP Method" value={request.method} onChange={event => update({ method: event.target.value })}>{['GET','POST','PUT','PATCH','DELETE','HEAD','OPTIONS'].map(method => <option key={method}>{method}</option>)}</select>
            <input aria-label="Request URL" value={request.url} onChange={event => update({ url: event.target.value })} />
          </div>
          <div className={css.editorField}><label>Headers（每行一个 Name: Value）</label>
            <textarea rows={5} value={request.headers.map(header => `${header.name}: ${header.value}`).join('\n')} onChange={event => update({ headers: event.target.value.split('\n').filter(Boolean).map(line => { const split = line.indexOf(':'); return split < 0 ? { name: line.trim(), value: '' } : { name: line.slice(0, split).trim(), value: line.slice(split + 1).trim() } }) })} />
          </div>
          <div className={css.editorField}><label>Request Body</label><textarea rows={7} value={request.body?.text ?? ''} placeholder="JSON / text request body" onChange={event => update({ body: { mimeType: 'application/json', text: event.target.value, redacted: false } })} /></div>
          <div className={css.editorField}><label>预期 HTTP 状态码</label><input type="number" min="100" max="599" value={request.expectedResponse?.status ?? 200} onChange={event => update({ expectedResponse: { status: Number(event.target.value) } })} /></div>
          {request.warnings.length > 0 && <div className={css.apiWarning}>{request.warnings.join('；')}。敏感字段已脱敏，请人工检查并重新填写。</div>}
        </>}
      </div>
      <aside className={css.responsePane}><div className={css.listHeading}>执行结果</div><div className={css.apiStatus}>{props.status}</div><pre>{props.response || '尚无响应。请求将在 Desktop Host 进程执行；只有 Host 管理员配置了允许访问的 Origin 才会放行。'}</pre></aside>
    </section>
    <section className={css.panelCard}>
      <div className={css.panelTitle}><h2>环境与凭据</h2><span>HOST-SECURED</span></div>
      <div className={css.editorGrid}>
        <div className={css.editorField}><label>当前环境</label><select value={environmentId} onChange={event => {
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
      <div className={css.editorField}><label>工作流步骤 JSON</label><textarea rows={12} spellCheck={false} value={workflowJson} onChange={event => setWorkflowJson(event.target.value)} /></div>
      <div className={css.apiActions}><button className={css.primaryButton} type="button" disabled={workflowBusy || !props.requests.length} onClick={() => void runWorkflow()}>{workflowBusy ? '工作流执行中…' : `执行工作流（${props.requests.length} 步）`}</button><button className={css.secondaryButton} type="button" disabled={!workflowBusy} onClick={() => workflowAbortRef.current?.abort()}>取消执行</button><span>顺序执行 · 变量提取 · JSON 断言 · Host 网络策略</span></div>
      <pre>{workflowOutput || '工作流执行事件和逐步断言结果将在此展示。'}</pre>
    </section>
    <section className={css.panelCard}>
      <div className={css.panelTitle}><h2>执行历史</h2><span>{history.length} RECORDS</span></div>
      {history.length === 0 ? <p>暂无工作流执行记录。</p> : <div className={css.capabilityList}>{history.map(item => <button className={css.historyItem} type="button" key={item.id} onClick={() => void loadHistoryDetail(item.id)}><span className={css.capabilityDot} /><span><strong>{item.status} · {item.message}</strong><small>{new Date(item.startedAt).toLocaleString()} · {item.passed}/{item.total} 通过 · {item.durationMs} ms</small></span><span>查看详情 ↗</span></button>)}</div>}
      {historyDetail && <div className={css.editorField}><label>执行详情（脱敏后的事件、响应和断言）</label><pre>{historyDetail}</pre></div>}
    </section>
    <section className={css.hostPolicy}><div><strong>Host 网络授权</strong><p>执行目标由 Desktop Host 的 AI_TEST_STUDIO_ALLOWED_ORIGINS 配置控制，Renderer 无权自行扩大白名单。内网、loopback 和特殊用途 IP 仍默认拒绝。</p></div><span>Host-owned policy · default deny</span></section>
  </div>
}
