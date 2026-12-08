import type { JavaCallSite, JavaDeclaration, JavaParsedSource } from './parser.js';

export type JavaCallResolution = 'resolved' | 'unresolved' | 'ambiguous';

export interface JavaCallGraphNode {
  id: string;
  path: string;
  kind: JavaDeclaration['kind'];
  name: string;
  qualifiedName: string;
  signature: string | null;
}

export interface JavaCallGraphEdge {
  id: string;
  sourceId: string;
  callSiteId: string;
  targetId: string | null;
  resolution: JavaCallResolution;
  reason: 'same-type-match' | 'cross-file-type-match' | 'no-local-target' | 'multiple-overloads' | 'external-or-dynamic-receiver' | 'ambiguous-type-receiver' | 'unsupported-super-dispatch' | 'cross-file-constructor-match' | 'superclass-declaration-match';
}

export interface JavaCallGraph {
  nodes: JavaCallGraphNode[];
  edges: JavaCallGraphEdge[];
  resolvedCount: number;
  unresolvedCount: number;
  ambiguousCount: number;
}

function enclosingType(declaration: JavaDeclaration, byId: Map<string, JavaDeclaration>): JavaDeclaration | null {
  let ownerId = declaration.ownerId;
  while (ownerId) {
    const owner = byId.get(ownerId);
    if (!owner) return null;
    if (owner.kind === 'classDeclaration' || owner.kind === 'interfaceDeclaration'
      || owner.kind === 'enumDeclaration' || owner.kind === 'recordDeclaration'
      || owner.kind === 'annotationDeclaration') return owner;
    ownerId = owner.ownerId;
  }
  return null;
}

function signatureArity(signature: string | null): number | null {
  if (signature === null) return null;
  const open = signature.indexOf('(');
  const close = signature.lastIndexOf(')');
  if (open < 0 || close < open) return null;
  const parameters = signature.slice(open + 1, close).trim();
  if (!parameters) return 0;
  let depth = 0;
  let count = 1;
  for (const character of parameters) {
    if (character === '<') depth += 1;
    else if (character === '>') depth = Math.max(0, depth - 1);
    else if (character === ',' && depth === 0) count += 1;
  }
  return count;
}

function resolveReceiverType(source: JavaParsedSource, receiver: string, sources: readonly JavaParsedSource[]): { type: JavaDeclaration | null; ambiguous: boolean } {
  const normalized = receiver.trim();
  if (!/^[A-Za-z_$][\\w$]*(?:\\.[A-Za-z_$][\\w$]*)*$/.test(normalized)) return { type: null, ambiguous: false };
  const simpleName = normalized.split('.').at(-1) ?? normalized;
  const explicitImports = source.imports.filter(item => !item.isStatic && !item.isWildcard && item.name.endsWith('.' + simpleName));
  const wildcardImports = source.imports.filter(item => !item.isStatic && item.isWildcard);
  const candidates = sources.flatMap(candidateSource => candidateSource.declarations
    .filter(declaration => ['classDeclaration', 'interfaceDeclaration', 'enumDeclaration', 'recordDeclaration'].includes(declaration.kind))
    .filter(declaration => {
      if (normalized.includes('.')) return declaration.qualifiedName === normalized
        || declaration.qualifiedName === (source.packageName ? source.packageName + '.' : '') + normalized;
      if (declaration.name !== simpleName) return false;
      if (candidateSource.packageName === source.packageName) return true;
      if (explicitImports.some(item => item.name === declaration.qualifiedName)) return true;
      return wildcardImports.some(item => {
        const packageName = item.name.slice(0, -1);
        return declaration.qualifiedName.startsWith(packageName + '.');
      });
    }));
  const unique = new Map(candidates.map(type => [type.id, type]));
  if (unique.size === 1) return { type: [...unique.values()][0] ?? null, ambiguous: false };
  return { type: null, ambiguous: unique.size > 1 };
}

function candidateMethods(sources: readonly JavaParsedSource[], source: JavaParsedSource, caller: JavaDeclaration, call: JavaCallSite, byId: Map<string, JavaDeclaration>): { candidates: JavaDeclaration[]; reason: JavaCallGraphEdge['reason'] } {
  const receiver = call.receiver?.trim();
  let targetType: JavaDeclaration | null = null;
  let crossFile = false;
  if (receiver === 'super') {
    const owner = enclosingType(caller, byId);
    if (!owner?.superClass) return { candidates: [], reason: 'unsupported-super-dispatch' };
    const resolvedParent = resolveReceiverType(source, owner.superClass, sources);
    if (resolvedParent.ambiguous) return { candidates: [], reason: 'ambiguous-type-receiver' };
    if (!resolvedParent.type) return { candidates: [], reason: 'unsupported-super-dispatch' };
    targetType = resolvedParent.type;
    const candidates = sources.flatMap(candidateSource => candidateSource.declarations.filter(candidate =>
      candidate.kind === 'methodDeclaration' && candidate.name === call.name && candidate.ownerId === targetType?.id
      && (call.argumentCount === null || signatureArity(candidate.signature) === call.argumentCount)));
    return {
      candidates,
      reason: candidates.length > 1 ? 'multiple-overloads'
        : candidates.length === 1 ? 'superclass-declaration-match' : 'no-local-target',
    };
  }
  if (!receiver || receiver === 'this') targetType = enclosingType(caller, byId);
  else {
    const resolved = resolveReceiverType(source, receiver, sources);
    if (resolved.ambiguous) return { candidates: [], reason: 'ambiguous-type-receiver' };
    targetType = resolved.type;
    crossFile = !!targetType && !source.declarations.some(declaration => declaration.id === targetType?.id);
    if (!targetType) return { candidates: [], reason: 'external-or-dynamic-receiver' };
  }
  if (!targetType) return { candidates: [], reason: 'no-local-target' };
  const targetTypeId = targetType.id;
  const candidates = sources.flatMap(candidateSource => candidateSource.declarations.filter(candidate =>
    candidate.kind === 'methodDeclaration' && candidate.name === call.name && candidate.ownerId === targetTypeId
    && (call.argumentCount === null || signatureArity(candidate.signature) === call.argumentCount)));
  return { candidates, reason: candidates.length > 1 ? 'multiple-overloads' : candidates.length === 1 ? (crossFile ? 'cross-file-type-match' : 'same-type-match') : 'no-local-target' };
}

/**
 * Builds a deliberately conservative call graph over the selected source set.
 * It resolves unique same-type calls and type-qualified receiver calls when the
 * selected declarations and package/import metadata identify one candidate.
 * It does not perform Java compiler symbol binding, infer variable receiver types,
 * or model inherited lookup beyond an explicit direct `super.method()` call, virtual dispatch,
 * reflection, or external dependencies.
 */
export function buildJavaCallGraph(sources: readonly JavaParsedSource[]): JavaCallGraph {
  const declarations = sources.flatMap((source) => source.declarations);
  const byId = new Map(declarations.map((declaration) => [declaration.id, declaration]));
  const sourceByDeclarationId = new Map(sources.flatMap(source => source.declarations.map(declaration => [declaration.id, source.path] as const)));
  const nodes: JavaCallGraphNode[] = declarations
    .filter((declaration) => declaration.kind === 'methodDeclaration' || declaration.kind === 'constructorDeclaration')
    .map((declaration) => ({
      id: declaration.id, path: sourceByDeclarationId.get(declaration.id) ?? '',
      kind: declaration.kind, name: declaration.name, qualifiedName: declaration.qualifiedName,
      signature: declaration.signature,
    }));
  const edges: JavaCallGraphEdge[] = [];

  for (const source of sources) {
    for (const call of source.callSites) {
      if (!call.callerDeclarationId) continue;
      const caller = byId.get(call.callerDeclarationId);
      if (!caller || (caller.kind !== 'methodDeclaration' && caller.kind !== 'constructorDeclaration')) continue;
      let candidates: JavaDeclaration[] = [];
      let reason: JavaCallGraphEdge['reason'] = 'no-local-target';

      if (call.kind === 'methodInvocation') {
        const match = candidateMethods(sources, source, caller, call, byId);
        candidates = match.candidates;
        reason = match.reason;
      } else {
        // Resolve object creation through the same package/import-aware type index
        // as type-qualified method calls. Never infer a constructor from name alone.
        const resolved = resolveReceiverType(source, call.name, sources);
        if (resolved.ambiguous) {
          reason = 'ambiguous-type-receiver';
        } else if (resolved.type) {
          const targetType = resolved.type;
          candidates = sources.flatMap(candidateSource => candidateSource.declarations.filter(declaration =>
            declaration.kind === 'constructorDeclaration' && declaration.ownerId === targetType.id
            && (call.argumentCount === null || signatureArity(declaration.signature) === call.argumentCount)));
          if (candidates.length > 1) reason = 'multiple-overloads';
          else if (candidates.length === 1) {
            const crossFile = !source.declarations.some(declaration => declaration.id === targetType.id);
            reason = crossFile ? 'cross-file-constructor-match' : 'same-type-match';
          }
        }
      }

      const resolution: JavaCallResolution = reason === 'ambiguous-type-receiver' || candidates.length > 1 ? 'ambiguous' : candidates.length === 1 ? 'resolved' : 'unresolved';
      const target = resolution === 'resolved' ? candidates[0] : undefined;
      edges.push({
        id: call.id, sourceId: caller.id, callSiteId: call.id,
        targetId: target?.id ?? null,
        resolution, reason,
      });
    }
  }

  return {
    nodes, edges,
    resolvedCount: edges.filter((edge) => edge.resolution === 'resolved').length,
    unresolvedCount: edges.filter((edge) => edge.resolution === 'unresolved').length,
    ambiguousCount: edges.filter((edge) => edge.resolution === 'ambiguous').length,
  };
}
