import { useEffect, useMemo, useState, type ChangeEvent, type ReactNode } from 'react'
import {
  analyzeJavaClassFile,
  analyzeJavaSource,
  analyzeSpringJavaBytecode,
  buildJavaBytecodeCallGraph,
  importJaCoCoXml,
  inspectJavaArchive,
  linkApiCasesToSpringJavaCoverage,
  linkJavaBytecodeMethodsToSource,
  linkUncoveredJaCoCoMethods,
} from '@ai-test-studio/java-coverage'
import type { ApiRequestCase } from '@ai-test-studio/api-import'
import type { JavaCoverageReport, JavaBytecodeAnalysis, JavaSourceAnalysis } from '@ai-test-studio/java-coverage'
import { compareCoverageSnapshots } from './java-coverage-delta.js'
import css from './TestStudioPage.module.css'

type Project = { id: string; name: string }
type ApiLink = ReturnType<typeof linkApiCasesToSpringJavaCoverage>[number]
type SavedSnapshot = {
  id: string
  reportName: string
  importedAt: string
  counters: Array<{ type: string; missed: number; covered: number; total: number; percentage: number | null }>
  uncoveredMethodCount: number
}
type SavedComparison = {
  id: string
  beforeReportName: string
  afterReportName: string
  createdAt: string
  beforeUncoveredMethodCount: number
  afterUncoveredMethodCount: number
  counters: Array<{ type: string; percentagePointDelta: number | null }>
}

function percent(value: number | null | undefined): string {
  return value === null || value === undefined ? '—' : value.toFixed(1) + '%'
}

function readError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Browser-side white-box analysis. Imported evidence remains in memory until this view is closed. */
export function JavaCoverageWorkspace({ apiRequests }: { apiRequests: ApiRequestCase[] }): ReactNode {
  const [projects, setProjects] = useState<Project[]>([])
  const [projectId, setProjectId] = useState('')
  const [report, setReport] = useState<JavaCoverageReport | null>(null)
  const [archive, setArchive] = useState<JavaArchiveInventory | null>(null)
  const [bytecode, setBytecode] = useState<JavaBytecodeAnalysis[]>([])
  const [sources, setSources] = useState<JavaSourceAnalysis[]>([])
  const [message, setMessage] = useState('请选择项目并导入 JaCoCo XML、Java 源码或 class 文件。')
  const [busy, setBusy] = useState(false)
  const [savedSnapshots, setSavedSnapshots] = useState<SavedSnapshot[]>([])
  const [savedComparisons, setSavedComparisons] = useState<SavedComparison[]>([])
  const [beforeSnapshotId, setBeforeSnapshotId] = useState('')
  const [afterSnapshotId, setAfterSnapshotId] = useState('')

  useEffect(() => {
    let alive = true
    void fetch('/api/test-studio/projects').then(async response => {
      if (!response.ok) throw new Error('无法读取测试项目')
      return response.json() as Promise<{ projects?: Project[] }>
    }).then(payload => { if (alive) setProjects(payload.projects ?? []) })
      .catch(error => { if (alive) setMessage('项目列表读取失败：' + readError(error)) })
    return () => { alive = false }
  }, [])

  useEffect(() => {
    setBeforeSnapshotId('')
    setAfterSnapshotId('')
    if (!projectId) { setSavedSnapshots([]); setSavedComparisons([]); return }
    let alive = true
    void fetch('/api/test-studio/java-coverage/snapshots?projectId=' + encodeURIComponent(projectId))
      .then(async response => {
        if (!response.ok) throw new Error('无法读取已保存的白盒分析快照')
        return response.json() as Promise<{ snapshots?: SavedSnapshot[] }>
      })
      .then(payload => { if (alive) setSavedSnapshots(payload.snapshots ?? []) })
      .catch(() => { if (alive) setSavedSnapshots([]) })
    void fetch('/api/test-studio/java-coverage/comparisons?projectId=' + encodeURIComponent(projectId))
      .then(async response => {
        if (!response.ok) throw new Error('无法读取已保存的覆盖率对比报告')
        return response.json() as Promise<{ comparisons?: SavedComparison[] }>
      })
      .then(payload => { if (alive) setSavedComparisons(payload.comparisons ?? []) })
      .catch(() => { if (alive) setSavedComparisons([]) })
    return () => { alive = false }
  }, [projectId])

  const graph = useMemo(() => buildJavaBytecodeCallGraph(bytecode), [bytecode])
  const framework = useMemo(() => analyzeSpringJavaBytecode(bytecode, graph), [bytecode, graph])
  const apiLinks = useMemo<ApiLink[]>(() => linkApiCasesToSpringJavaCoverage(
    apiRequests.map(item => ({ id: item.id, name: item.name, method: item.method, url: item.url })),
    framework,
    report ?? undefined,
  ), [apiRequests, framework, report])
  const uncoveredLinks = useMemo(
    () => report ? linkUncoveredJaCoCoMethods(report, sources).map(link => {
      const source = sources.flatMap(item => item.methods).find(method => method.id === link.sourceMethodId)
      return { ...link, line: source?.line ?? null }
    }) : [],
    [report, sources],
  )
  const bytecodeSourceLinks = useMemo(
    () => linkJavaBytecodeMethodsToSource(bytecode, sources),
    [bytecode, sources],
  )

  const importCoverage = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget
    const file = input.files?.[0]
    if (!file) return
    setBusy(true)
    try {
      if (file.size > 20 * 1024 * 1024) throw new Error('JaCoCo XML exceeds the 20 MiB file-size limit')
      const xml = await file.text()
      const parsed = importJaCoCoXml(xml)
      setReport(parsed)
      setMessage('JaCoCo 报告已导入：' + file.name + '。覆盖率仅代表报告中的运行时采集结果。')
    } catch (error) { setMessage('JaCoCo 导入失败：' + readError(error)) }
    finally { input.value = ''; setBusy(false) }
  }

  const importArchive = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget
    const file = input.files?.[0]
    if (!file) return
    setBusy(true)
    try {
      if (file.size > 128 * 1024 * 1024) throw new Error('WAR/JAR exceeds the 128 MiB archive-size limit')
      const bytes = new Uint8Array(await file.arrayBuffer())
      const result = inspectJavaArchive(bytes, { fileName: file.name })
      setArchive(result)
      setMessage(file.name + ' 清单分析完成。当前只读取 ZIP 元数据，不解压、不加载或执行归档内容。')
    } catch (error) { setMessage('WAR/JAR 分析失败：' + readError(error)) }
    finally { input.value = ''; setBusy(false) }
  }

  const importClasses = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget
    const files = Array.from(input.files ?? [])
    if (!files.length) return
    setBusy(true)
    try {
      if (files.length > 500) throw new Error('At most 500 class files can be imported at once')
      if (files.some(file => file.size > 64 * 1024 * 1024)) throw new Error('A class file exceeds the 64 MiB per-file limit')
      if (files.reduce((total, file) => total + file.size, 0) > 256 * 1024 * 1024) throw new Error('Class file batch exceeds the 256 MiB total limit')
      const parsed: JavaBytecodeAnalysis[] = []
      for (const file of files) parsed.push(analyzeJavaClassFile(new Uint8Array(await file.arrayBuffer())))
      setBytecode(previous => [...previous, ...parsed])
      setMessage('已分析 ' + parsed.length + ' 个 class 文件；调用图和 Spring 接口索引已更新。')
    } catch (error) { setMessage('class 文件分析失败：' + readError(error)) }
    finally { event.currentTarget.value = ''; setBusy(false) }
  }

  const importSources = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget
    const files = Array.from(input.files ?? [])
    if (!files.length) return
    setBusy(true)
    try {
      if (files.length > 500) throw new Error('At most 500 Java source files can be imported at once')
      if (files.some(file => file.size > 4 * 1024 * 1024)) throw new Error('A Java source file exceeds the 4 MiB per-file limit')
      if (files.reduce((total, file) => total + file.size, 0) > 64 * 1024 * 1024) throw new Error('Java source batch exceeds the 64 MiB total limit')
      const parsed: JavaSourceAnalysis[] = []
      for (const file of files) parsed.push(analyzeJavaSource(await file.text(), file.name))
      setSources(previous => [...previous, ...parsed])
      setMessage('已索引 ' + parsed.length + ' 个 Java 源文件。源码解析是词法级分析，不能替代 javac AST。')
    } catch (error) { setMessage('Java 源码分析失败：' + readError(error)) }
    finally { event.currentTarget.value = ''; setBusy(false) }
  }

  const saveSnapshot = async () => {
    if (!projectId) { setMessage('请先选择一个测试项目。'); return }
    setBusy(true)
    try {
      const allowedStatuses = new Set(['matched', 'ambiguous', 'method_unknown', 'unmatched'])
      const statusCounts = new Map<string, number>()
      for (const link of apiLinks) {
        const status = allowedStatuses.has(link.status) ? link.status : 'unmatched'
        statusCounts.set(status, (statusCounts.get(status) ?? 0) + 1)
      }
      const response = await fetch('/api/test-studio/java-coverage/snapshots', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          projectId,
          reportName: (report?.reportName?.trim() || 'Java white-box analysis').slice(0, 240),
          counters: report?.counters ?? [],
          uncoveredMethodCount: report?.uncovered.methods.length ?? 0,
          uncoveredMethods: report?.uncovered.methods.slice(0, 200) ?? [],
          sourceFileCount: sources.length,
          classFileCount: bytecode.length,
          archiveEntryCount: archive?.entryCount ?? 0,
          endpointCount: framework.endpoints.length,
          apiCaseCount: apiRequests.length,
          apiLinkStatusCounts: [...statusCounts].map(([status, count]) => ({ status, count })),
        }),
      })
      if (!response.ok) throw new Error('保存失败：' + response.status)
      const payload = await response.json() as { snapshot?: SavedSnapshot }
      if (payload.snapshot) setSavedSnapshots(previous => [payload.snapshot!, ...previous].slice(0, 50))
      setMessage('Java 白盒分析快照已保存到当前项目，并已纳入统一报告中心。原始源码、class 字节和归档内容未上传。')
    } catch (error) {
      setMessage('保存白盒分析快照失败：' + readError(error))
    } finally { setBusy(false) }
  }

  const saveComparison = async () => {
    if (!projectId || !beforeSnapshot || !afterSnapshot || beforeSnapshot.id === afterSnapshot.id) return
    setBusy(true)
    try {
      const response = await fetch('/api/test-studio/java-coverage/comparisons', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId, beforeSnapshotId: beforeSnapshot.id, afterSnapshotId: afterSnapshot.id }),
      })
      if (!response.ok) throw new Error('保存对比报告失败：' + response.status)
      const payload = await response.json() as { comparison?: SavedComparison }
      if (payload.comparison) setSavedComparisons(previous => [payload.comparison!, ...previous].slice(0, 50))
      setMessage('JaCoCo 覆盖率对比报告已保存，并已纳入统一报告中心。')
    } catch (error) {
      setMessage('保存覆盖率对比报告失败：' + readError(error))
    } finally { setBusy(false) }
  }

  const clearEvidence = () => {
    setReport(null); setArchive(null); setBytecode([]); setSources([])
    setMessage('当前会话的白盒分析数据已清空。')
  }

  const beforeSnapshot = savedSnapshots.find(snapshot => snapshot.id === beforeSnapshotId)
  const afterSnapshot = savedSnapshots.find(snapshot => snapshot.id === afterSnapshotId)
  const snapshotDelta = beforeSnapshot && afterSnapshot && beforeSnapshot.id !== afterSnapshot.id
    ? compareCoverageSnapshots(beforeSnapshot, afterSnapshot)
    : []
  const totalCounters = report?.totals
  return <div className={css.content}>
    <section className={css.apiToolbar}>
      <div><span className={css.sectionKicker}>JAVA WHITE-BOX</span><h2>Java 白盒分析工作台</h2><p>关联项目、接口用例、Spring 调用链与 JaCoCo 运行时覆盖率</p></div>
      <div className={css.apiActions}>
        <button type="button" className={css.secondaryButton} onClick={() => void saveSnapshot()} disabled={!projectId || busy || !(report || archive || bytecode.length || sources.length)}>保存分析快照</button><button type="button" className={css.secondaryButton} onClick={clearEvidence}>清空本次分析</button>
      </div>
    </section>
    <section className={css.panelCard}>
      <div className={css.editorGrid}>
        <div className={css.editorField}><label>关联测试项目</label><select value={projectId} onChange={event => setProjectId(event.target.value)}><option value="">选择项目（当前仅用于工作区上下文）</option>{projects.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></div>
        <div className={css.editorField}><label>JaCoCo XML 报告（最大 20 MiB）</label><label className={css.secondaryButton}>导入覆盖率报告<input type="file" accept=".xml,text/xml,application/xml" onChange={event => void importCoverage(event)} /></label></div>
        <div className={css.editorField}><label>WAR / JAR（最大 128 MiB）</label><label className={css.secondaryButton}>分析归档清单<input type="file" accept=".war,.jar,.zip,application/java-archive,application/zip" onChange={event => void importArchive(event)} /></label></div>
        <div className={css.editorField}><label>Java class 文件（多选）</label><label className={css.secondaryButton}>导入 class 文件<input type="file" accept=".class,application/octet-stream" multiple onChange={event => void importClasses(event)} /></label></div>
        <div className={css.editorField}><label>Java 源码（多选）</label><label className={css.secondaryButton}>索引源码文件<input type="file" accept=".java,text/x-java-source" multiple onChange={event => void importSources(event)} /></label></div>
      </div>
      <p className={css.apiStatus} role="status">{busy ? '正在分析文件… ' : ''}{message}</p>
      <p className={css.whiteboxNotice}>安全边界：文件在当前界面内存中解析，不上传到服务器；WAR/JAR 只读取中央目录元数据，不解压；class 文件只解析字节，不加载或执行 Java 类。原始文件仍只在当前页面内存解析；可将受限的覆盖率与关联摘要保存到项目并在报告中心查看。</p>
    </section>

    <section className={css.panelCard}>
      <div className={css.panelTitle}><h2>已保存的白盒分析快照</h2><span>{savedSnapshots.length} SNAPSHOTS</span></div>
      {!projectId ? <p className={css.apiStatus}>选择项目后查看该项目已保存的分析快照。</p> : savedSnapshots.length === 0 ? <p className={css.apiStatus}>当前项目尚无已保存的 Java 白盒快照。</p> :
        <div className={css.performanceHistoryList}>{savedSnapshots.map(snapshot => {
          const line = snapshot.counters.find(counter => counter.type === 'LINE')
          const branch = snapshot.counters.find(counter => counter.type === 'BRANCH')
          const method = snapshot.counters.find(counter => counter.type === 'METHOD')
          return <article className={css.historyItem} key={snapshot.id}><span className={css.capabilityDot}/><span><strong>{snapshot.reportName}</strong><small>{new Date(snapshot.importedAt).toLocaleString()} · 未覆盖方法 {snapshot.uncoveredMethodCount}</small><small>行 {percent(line?.percentage)} · 分支 {percent(branch?.percentage)} · 方法 {percent(method?.percentage)}</small></span></article>
        })}</div>}
    </section>

    <section className={css.panelCard}>
      <div className={css.panelTitle}><h2>JaCoCo 快照前后对比</h2><span>RUNTIME COUNTER DELTA</span></div>
      <p className={css.apiStatus}>选择同一项目下的两份已导入报告。变化表示报告之间的差异，不代表某次 API 执行造成了覆盖率变化。</p>
      <div className={css.editorGrid}>
        <div className={css.editorField}><label>对比基线（之前）</label><select value={beforeSnapshotId} onChange={event => setBeforeSnapshotId(event.target.value)} disabled={!projectId}><option value="">选择较早快照</option>{savedSnapshots.map(snapshot => <option key={snapshot.id} value={snapshot.id}>{snapshot.reportName} · {new Date(snapshot.importedAt).toLocaleString()}</option>)}</select></div>
        <div className={css.editorField}><label>对比结果（之后）</label><select value={afterSnapshotId} onChange={event => setAfterSnapshotId(event.target.value)} disabled={!projectId}><option value="">选择较新快照</option>{savedSnapshots.map(snapshot => <option key={snapshot.id} value={snapshot.id}>{snapshot.reportName} · {new Date(snapshot.importedAt).toLocaleString()}</option>)}</select></div>
      </div>
      {!beforeSnapshot || !afterSnapshot ? <p className={css.apiStatus}>请选择两份快照以计算覆盖率变化。</p> : beforeSnapshot.id === afterSnapshot.id ? <p className={css.apiStatus}>基线和对比结果不能是同一份快照。</p> : snapshotDelta.length === 0 ? <p className={css.apiStatus}>两份报告没有可比较的共同 JaCoCo 计数器。</p> : <>
        <div className={css.performanceHistoryList}>{snapshotDelta.map(delta => <article className={css.historyItem} key={delta.type}><span className={css.capabilityDot}/><span><strong>{delta.type}</strong><small>覆盖项变化：{delta.coveredDelta === null ? '不可比较' : (delta.coveredDelta > 0 ? '+' : '') + delta.coveredDelta} · 总项变化：{delta.totalDelta === null ? '不可比较' : (delta.totalDelta > 0 ? '+' : '') + delta.totalDelta}</small><small>覆盖率变化：{delta.percentagePointDelta === null ? '—（报告缺失或覆盖率为空）' : (delta.percentagePointDelta > 0 ? '+' : '') + delta.percentagePointDelta.toFixed(1) + ' 个百分点'}</small></span></article>)}</div>
        <p className={css.apiStatus}>未覆盖方法数量：{beforeSnapshot.uncoveredMethodCount} → {afterSnapshot.uncoveredMethodCount}（数量差 {(afterSnapshot.uncoveredMethodCount - beforeSnapshot.uncoveredMethodCount) > 0 ? '+' : ''}{afterSnapshot.uncoveredMethodCount - beforeSnapshot.uncoveredMethodCount}）。该数量来自报告摘要；由于快照只保留最多 200 个未覆盖方法标识，本阶段不推断完整方法级变化。</p>
        <button type="button" className={css.secondaryButton} onClick={() => void saveComparison()} disabled={busy || !projectId || !beforeSnapshot || !afterSnapshot || beforeSnapshot.id === afterSnapshot.id}>保存对比报告</button>
      </>}
      <div className={css.panelTitle}><h3>已保存的对比报告</h3><span>{savedComparisons.length} REPORTS</span></div>
      {savedComparisons.length === 0 ? <p className={css.apiStatus}>当前项目还没有保存的覆盖率对比报告。</p> : <div className={css.performanceHistoryList}>{savedComparisons.map(comparison => {
        const line = comparison.counters.find(counter => counter.type === 'LINE')
        const branch = comparison.counters.find(counter => counter.type === 'BRANCH')
        const method = comparison.counters.find(counter => counter.type === 'METHOD')
        return <article className={css.historyItem} key={comparison.id}><span className={css.capabilityDot}/><span><strong>{comparison.beforeReportName} → {comparison.afterReportName}</strong><small>{new Date(comparison.createdAt).toLocaleString()}</small><small>行 {line?.percentagePointDelta == null ? '—' : (line.percentagePointDelta > 0 ? '+' : '') + line.percentagePointDelta.toFixed(1) + ' pp'} · 分支 {branch?.percentagePointDelta == null ? '—' : (branch.percentagePointDelta > 0 ? '+' : '') + branch.percentagePointDelta.toFixed(1) + ' pp'} · 方法 {method?.percentagePointDelta == null ? '—' : (method.percentagePointDelta > 0 ? '+' : '') + method.percentagePointDelta.toFixed(1) + ' pp'}</small></span></article>
      })}</div>}
    </section>

    <section className={css.performanceMetricGrid}>
      <article><small>行覆盖率</small><strong>{percent(totalCounters?.lines?.percentage)}</strong><small>{totalCounters?.lines ? totalCounters.lines.covered + ' / ' + totalCounters.lines.total : '等待 JaCoCo 报告'}</small></article>
      <article><small>分支覆盖率</small><strong>{percent(totalCounters?.branches?.percentage)}</strong><small>{totalCounters?.branches ? totalCounters.branches.covered + ' / ' + totalCounters.branches.total : '等待 JaCoCo 报告'}</small></article>
      <article><small>方法覆盖率</small><strong>{percent(totalCounters?.methods?.percentage)}</strong><small>{totalCounters?.methods ? totalCounters.methods.covered + ' / ' + totalCounters.methods.total : '等待 JaCoCo 报告'}</small></article>
      <article><small>未覆盖方法</small><strong>{report?.uncovered.methods.length ?? '—'}</strong><small>来自 JaCoCo XML</small></article>
    </section>

    <section className={css.whiteboxGrid}>
      <div className={css.panelCard}>
        <div className={css.panelTitle}><h2>Spring 接口与调用链</h2><span>{framework.endpoints.length} ENDPOINTS</span></div>
        {framework.endpoints.length === 0 ? <p className={css.apiStatus}>尚未识别到 Spring 接口。请导入 Controller 对应的 .class 文件；仅导入 WAR/JAR 清单不会自动解压或分析其中的 class。</p> :
          <div className={css.performanceHistoryList}>{framework.endpoints.map(endpoint => <article className={css.historyItem} key={endpoint.id}><span className={css.capabilityDot}/><span><strong>{endpoint.httpMethods.join('|') || 'METHOD ?'} {endpoint.path}</strong><small>{endpoint.controllerClass}.{endpoint.methodName} · 可达方法 {endpoint.reachableMethodIds.length} · 下游组件 {endpoint.downstreamComponents.length} · 未解析调用 {endpoint.unresolvedCalls.length}</small><small>{endpoint.downstreamComponents.join(' → ') || '未识别 Service / Repository'}</small></span></article>)}</div>}
        {framework.diagnostics.length > 0 && <p className={css.apiStatus}>{framework.diagnostics.join('；')}</p>}
      </div>
      <div className={css.panelCard}>
        <div className={css.panelTitle}><h2>归档清单</h2><span>{archive ? archive.entryCount + ' ENTRIES' : 'NO ARCHIVE'}</span></div>
        {archive ? <><div className={css.performanceMetricGrid}><article><small>格式</small><strong>{archive.format.toUpperCase()}</strong></article><article><small>压缩数据</small><strong>{(archive.totalCompressedSize / 1024 / 1024).toFixed(1)} MiB</strong></article><article><small>声明解压大小</small><strong>{(archive.totalUncompressedSize / 1024 / 1024).toFixed(1)} MiB</strong></article></div><pre className={css.performanceOutput}>{archive.entries.slice(0, 100).map(entry => entry.kind + ' · ' + entry.path + (entry.safePath ? '' : ' [UNSAFE]')).join('\n')}{archive.entries.length > 100 ? '\n… 仅展示前 100 项' : ''}{archive.diagnostics.length ? '\n诊断：' + archive.diagnostics.join('\n') : ''}</pre></> : <p className={css.apiStatus}>导入 WAR/JAR 查看应用类、依赖 JAR、web.xml 和风险路径清单。</p>}
      </div>
    </section>

    <section className={css.panelCard}>
      <div className={css.panelTitle}><h2>API 用例 → Controller → Service / Repository → JaCoCo</h2><span>{apiLinks.length} API CASES</span></div>
      {apiRequests.length === 0 ? <p className={css.apiStatus}>请先在 API 自动化模块导入 HAR 或 OpenAPI 用例；此处会读取当前会话中的 API 请求集合。</p> :
        <div className={css.performanceHistoryList}>{apiLinks.map(link => <article className={css.historyItem} key={link.caseId}><span className={css.capabilityDot}/><span><strong>{link.method} {link.path ?? '无效 URL'} · {link.status}</strong><small>{link.caseName ?? link.caseId} · {link.downstreamComponents.join(' → ') || '暂无确定下游组件'}</small><small>覆盖状态：{link.coverage.status} · 已报告方法 {link.coverage.reportedMethodCount}/{link.coverage.reachableMethodCount} · 未覆盖 {link.coverage.uncoveredMethods.length}</small>{link.diagnostics.map(item => <small key={item}>{item}</small>)}</span></article>)}</div>}
    </section>

    <section className={css.panelCard}>
      <div className={css.panelTitle}><h2>未覆盖方法与源码定位</h2><span>{uncoveredLinks.length} LINKS</span></div>
      {!report ? <p className={css.apiStatus}>导入 JaCoCo XML 后显示未覆盖方法。</p> : uncoveredLinks.length === 0 ? <p className={css.apiStatus}>没有未覆盖方法，或当前源码未能建立唯一映射。</p> :
        <div className={css.performanceHistoryList}>{uncoveredLinks.map((item, index) => <article className={css.historyItem} key={index}><span className={css.capabilityDot}/><span><strong>{item.className}.{item.methodName}</strong><small>{item.status} · {item.sourceMethodId ?? '未定位源码'}{item.line === null ? '' : ':' + item.line}</small></span></article>)}</div>}
      <p className={css.apiStatus}>已索引源码 {sources.length} 个文件 · class 文件 {bytecode.length} 个 · 字节码到源码候选映射 {bytecodeSourceLinks.length} 条</p>
    </section>
  </div>
}
