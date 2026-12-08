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
  reason: 'same-type-match' | 'no-local-target' | 'multiple-overloads' | 'external-or-dynamic-receiver';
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

function candidateMethods(
  source: JavaParsedSource,
  caller: JavaDeclaration,
  call: JavaCallSite,
  byId: Map<string, JavaDeclaration>,
): JavaDeclaration[] {
  const type = enclosingType(caller, byId);
  if (!type) return [];
  const receiver = call.receiver?.trim();
  if (receiver && receiver !== 'this' && receiver !== 'super') return [];
  return source.declarations.filter((candidate) =>
    candidate.kind === 'methodDeclaration'
    && candidate.name === call.name
    && candidate.ownerId === type.id
    && (call.argumentCount === null || signatureArity(candidate.signature) === call.argumentCount));
}

/**
 * Builds a deliberately conservative, source-local call graph.
 * It resolves only unqualified/this/super calls to a unique same-type method
 * and constructor expressions to a unique same-compilation-unit type constructor.
 * Cross-type dispatch, imports, inheritance, reflection, and dynamic receivers
 * remain unresolved rather than being guessed.
 */
export function buildJavaCallGraph(sources: readonly JavaParsedSource[]): JavaCallGraph {
  const declarations = sources.flatMap((source) => source.declarations);
  const byId = new Map(declarations.map((declaration) => [declaration.id, declaration]));
  const nodes: JavaCallGraphNode[] = declarations
    .filter((declaration) => declaration.kind === 'methodDeclaration' || declaration.kind === 'constructorDeclaration')
    .map((declaration) => ({
      id: declaration.id, path: sources.find((source) => source.declarations.includes(declaration))?.path ?? '',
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
        candidates = candidateMethods(source, caller, call, byId);
        const receiver = call.receiver?.trim();
        if (receiver && receiver !== 'this' && receiver !== 'super') reason = 'external-or-dynamic-receiver';
        else if (candidates.length > 1) reason = 'multiple-overloads';
        else if (candidates.length === 1) reason = 'same-type-match';
      } else {
        const typeName = call.name.split('.').at(-1) ?? call.name;
        const typeDeclarations = source.declarations.filter((declaration) =>
          ['classDeclaration', 'recordDeclaration', 'enumDeclaration'].includes(declaration.kind)
          && declaration.name === typeName);
        const constructors = typeDeclarations.flatMap((type) => source.declarations.filter((declaration) =>
          declaration.kind === 'constructorDeclaration' && declaration.ownerId === type.id
          && (call.argumentCount === null || signatureArity(declaration.signature) === call.argumentCount)));
        candidates = constructors;
        if (candidates.length > 1) reason = 'multiple-overloads';
        else if (candidates.length === 1) reason = 'same-type-match';
      }

      const resolution: JavaCallResolution = candidates.length === 1 ? 'resolved' : candidates.length > 1 ? 'ambiguous' : 'unresolved';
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
