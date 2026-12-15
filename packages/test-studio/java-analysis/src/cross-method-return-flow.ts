import type { JavaCallSite } from './parser.js'
import type { JavaDataFlowRelation } from './data-flow.js'
import type { JavaParameterFlow } from './parameter-flow.js'

export interface JavaCrossMethodReturnFlow {
  id: string
  edgeId: string
  callSiteId: string
  caller: string
  callee: string
  receiverVariable: string
  callExpression: string
  returnedExpression: string
  returnedIdentifiers: string[]
  callerPath: string
  callerLine: number
  calleePath: string
  calleeLine: number
  confidence: 'resolved' | 'candidate'
  evidence: 'enclosing-assignment-and-callee-return-syntax'
}

/**
 * Correlates a call nested in a caller-side variable initializer/assignment
 * with explicit return statements in the resolved target declaration.
 * This is syntax-level evidence; it does not prove runtime path reachability.
 */
function containsUniqueCallExpression(expression: string, call: JavaCallSite): boolean {
  const invocations = [...expression.matchAll(/([A-Za-z_$][\\w$]*)\\s*\\(/g)]
  const matches = invocations.filter(match => match[1] === call.name)
  if (matches.length !== 1) return false
  if (!call.receiver) return true
  const index = matches[0]?.index ?? -1
  if (index < 0) return false
  const receiverPrefix = expression.slice(0, index).trimEnd()
  const receiver = call.receiver.replace(/^this\\./, '')
  return receiverPrefix.endsWith(receiver)
}

export function traceJavaCrossMethodReturnFlows(')
  const pattern = new RegExp('\\b' + escapedName + '\\s*\\(', 'g')
  const matches = [...expression.matchAll(pattern)]
  if (matches.length !== 1) return false
  if (!call.receiver) return true
  const index = matches[0]?.index ?? -1
  if (index < 0) return false
  const receiverPrefix = expression.slice(0, index).trimEnd()
  const escapedReceiver = call.receiver.replace(/^this\\./, '')
  return receiverPrefix.endsWith(escapedReceiver)
}

export function traceJavaCrossMethodReturnFlows(
  parameterFlows: readonly JavaParameterFlow[],
  callSites: readonly JavaCallSite[],
  relations: readonly JavaDataFlowRelation[],
): JavaCrossMethodReturnFlow[] {
  const calls = new Map(callSites.map(call => [call.id, call]))
  const byDeclaration = new Map<string, JavaDataFlowRelation[]>()
  for (const relation of relations) {
    const values = byDeclaration.get(relation.declarationId) ?? []
    values.push(relation)
    byDeclaration.set(relation.declarationId, values)
  }

  const result: JavaCrossMethodReturnFlow[] = []
  for (const flow of parameterFlows) {
    const call = calls.get(flow.callSiteId)
    if (!call) continue
    const callerFacts = byDeclaration.get(flow.sourceDeclarationId) ?? []
    const calleeReturns = (byDeclaration.get(flow.targetDeclarationId) ?? [])
      .filter(relation => relation.kind === 'return-value')
    if (calleeReturns.length === 0) continue

    for (const callerFact of callerFacts) {
      if (callerFact.kind === 'return-value'
        || callerFact.startLine > call.range.startLine
        || callerFact.endLine < call.range.endLine
        || !callerFact.targetIdentifier) continue
      if (!containsUniqueCallExpression(callerFact.expression, call)) continue

      for (const returned of calleeReturns) {
        result.push({
          id: `${flow.edgeId}:${callerFact.id}:${returned.id}`,
          edgeId: flow.edgeId,
          callSiteId: call.id,
          caller: flow.sourceQualifiedName,
          callee: flow.targetQualifiedName,
          receiverVariable: callerFact.targetIdentifier,
          callExpression: callerFact.expression,
          returnedExpression: returned.expression,
          returnedIdentifiers: [...returned.sourceIdentifiers],
          callerPath: callerFact.sourcePath,
          callerLine: callerFact.startLine,
          calleePath: returned.sourcePath,
          calleeLine: returned.startLine,
          confidence: flow.confidence,
          evidence: 'enclosing-assignment-and-callee-return-syntax',
        })
      }
    }
  }
  return result
}
