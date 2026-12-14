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
  /** Unique arity-compatible target retained when type evidence is insufficient to confirm dispatch. */
  candidateTargetId?: string | null;
  resolution: JavaCallResolution;
  reason: 'same-type-match' | 'cross-file-type-match' | 'no-local-target' | 'multiple-overloads' | 'external-or-dynamic-receiver' | 'ambiguous-type-receiver' | 'unsupported-super-dispatch' | 'cross-file-constructor-match' | 'superclass-declaration-match' | 'insufficient-argument-type-information';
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

function signatureParameterTypes(signature: string | null): string[] | null {
  if (signature === null) return null;
  const open = signature.indexOf('(');
  const close = signature.lastIndexOf(')');
  if (open < 0 || close < open) return null;
  const parameters = signature.slice(open + 1, close).trim();
  if (!parameters) return [];
  const result: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < parameters.length; index += 1) {
    const character = parameters[index];
    if (character === '<') depth += 1;
    else if (character === '>') depth = Math.max(0, depth - 1);
    else if (character === ',' && depth === 0) {
      result.push(parameters.slice(start, index).trim());
      start = index + 1;
    }
  }
  result.push(parameters.slice(start).trim());
  return result;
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

function normalizeTypeName(type: string): string {
  return type.trim().replace(/\s+/g, '').replace(/<.*>$/, '').replace(/\[\]$/, '[]');
}

const PRIMITIVE_TYPES = new Set(['boolean', 'byte', 'short', 'char', 'int', 'long', 'float', 'double']);
const BOXED_TYPES: Record<string, string> = {
  'java.lang.Boolean': 'boolean', Boolean: 'boolean',
  'java.lang.Byte': 'byte', Byte: 'byte',
  'java.lang.Short': 'short', Short: 'short',
  'java.lang.Character': 'char', Character: 'char',
  'java.lang.Integer': 'int', Integer: 'int',
  'java.lang.Long': 'long', Long: 'long',
  'java.lang.Float': 'float', Float: 'float',
  'java.lang.Double': 'double', Double: 'double',
};
const NUMERIC_WIDENING: Record<string, string[]> = {
  byte: ['short', 'int', 'long', 'float', 'double'],
  short: ['int', 'long', 'float', 'double'],
  char: ['int', 'long', 'float', 'double'],
  int: ['long', 'float', 'double'],
  long: ['float', 'double'],
  float: ['double'],
};

function definitelyIncompatibleArgument(actualValue: string, expectedValue: string): boolean {
  const actual = normalizeTypeName(actualValue);
  const expected = normalizeTypeName(expectedValue);
  if (!actual || !expected) return false;
  if (actual === 'null') return PRIMITIVE_TYPES.has(expected);

  const actualPrimitive = BOXED_TYPES[actual] ?? actual;
  const expectedPrimitive = BOXED_TYPES[expected] ?? expected;
  const actualIsPrimitive = PRIMITIVE_TYPES.has(actualPrimitive);
  const expectedIsPrimitive = PRIMITIVE_TYPES.has(expectedPrimitive);
  const finalReferenceTypes = new Set([
    'String', 'java.lang.String', 'Boolean', 'java.lang.Boolean', 'Byte', 'java.lang.Byte',
    'Short', 'java.lang.Short', 'Character', 'java.lang.Character', 'Integer', 'java.lang.Integer',
    'Long', 'java.lang.Long', 'Float', 'java.lang.Float', 'Double', 'java.lang.Double',
  ]);

  if (actualIsPrimitive && expectedIsPrimitive) {
    return actualPrimitive !== expectedPrimitive
      && !(NUMERIC_WIDENING[actualPrimitive] ?? []).includes(expectedPrimitive);
  }

  // Keep reference/primitive conversions conservative: Java boxing, unboxing,
  // and widening-reference conversions mean most mixed pairs need symbol data.
  if (actualIsPrimitive !== expectedIsPrimitive) {
    return actualIsPrimitive
      ? finalReferenceTypes.has(expected)
      : finalReferenceTypes.has(actual);
  }

  const simpleActual = actual.split('.').at(-1) ?? actual;
  const simpleExpected = expected.split('.').at(-1) ?? expected;
  return actual !== expected && finalReferenceTypes.has(actual) && finalReferenceTypes.has(expected)
    && simpleActual !== simpleExpected;
}

function hasCompleteArgumentTypeEvidence(call: JavaCallSite): boolean {
  return call.argumentCount !== null
    && call.argumentTypes !== undefined
    && call.argumentTypes.length === call.argumentCount
    && call.argumentTypes.every(type => type !== null);
}

function argumentTypesAreCompatible(call: JavaCallSite, signature: string | null): boolean {
  if (!call.argumentTypes) return true;
  const parameters = signatureParameterTypes(signature);
  if (!parameters || parameters.length !== call.argumentTypes.length) return true;
  return call.argumentTypes.every((actual, index) => {
    if (actual === null) return true;
    const expected = parameters[index];
    return expected === undefined || !definitelyIncompatibleArgument(actual, expected);
  });
}

function resolveReceiverType(source: JavaParsedSource, receiver: string, sources: readonly JavaParsedSource[]): { type: JavaDeclaration | null; ambiguous: boolean } {
  const normalized = receiver.trim();
  if (!/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(normalized)) return { type: null, ambiguous: false };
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
        const packageName = item.name.slice(0, -2);
        return declaration.qualifiedName.startsWith(packageName + '.');
      });
    }));
  const unique = new Map(candidates.map(type => [type.id, type]));
  if (unique.size === 1) return { type: [...unique.values()][0] ?? null, ambiguous: false };
  return { type: null, ambiguous: unique.size > 1 };
}

function resolveInjectedFieldType(
  source: JavaParsedSource,
  caller: JavaDeclaration,
  receiver: string,
  sources: readonly JavaParsedSource[],
  byId: Map<string, JavaDeclaration>,
): { type: JavaDeclaration | null; ambiguous: boolean } {
  const owner = enclosingType(caller, byId)
  if (!owner) return { type: null, ambiguous: false }
  const fieldName = receiver.startsWith('this.') ? receiver.slice(5) : receiver
  if (!/^[A-Za-z_$][\w$]*$/.test(fieldName)) return { type: null, ambiguous: false }
  const fields = source.declarations.filter(item =>
    item.kind === 'fieldDeclaration' && item.ownerId === owner.id && item.name === fieldName && !!item.type)
  if (fields.length !== 1) return { type: null, ambiguous: fields.length > 1 }
  const field = fields[0]!
  const explicitlyInjected = (field.annotationSources ?? []).some(value =>
    ['Autowired', 'Resource', 'Inject'].includes(value.trim().replace(/^@/, '').split(/[ (]/, 1)[0]!.split('.').at(-1)!))
  const constructors = source.declarations.filter(item => item.kind === 'constructorDeclaration' && item.ownerId === owner.id)
  const ownerIsSpringComponent = (owner.annotationSources ?? []).some(value =>
    ['Component', 'Service', 'Controller', 'RestController', 'Repository'].includes(
      value.trim().replace(/^@/, '').split(/[ (]/, 1)[0]!.split('.').at(-1)!))
  const constructorAssignment = constructors.some(constructor => {
    const parameterIndex = (constructor.parameterNames ?? []).findIndex((name, index) =>
      name === fieldName && constructor.parameterTypes?.[index] === field.type)
    if (parameterIndex < 0) return false
    const annotationInjected = (constructor.annotationSources ?? []).some(value =>
      ['Autowired', 'Inject'].includes(value.trim().replace(/^@/, '').split(/[ (]/, 1)[0]!.split('.').at(-1)!))
    const implicitInjected = constructors.length === 1 && ownerIsSpringComponent
    if (!annotationInjected && !implicitInjected) return false
    const parameterName = constructor.parameterNames?.[parameterIndex]
    return (source.dataFlowFacts ?? []).some(fact =>
      fact.declarationId === constructor.id && fact.kind === 'assignment'
      && new RegExp('^(?:this\\\\.)?' + fieldName + '\\\\s*=\\\\s*' + parameterName + '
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
      && (call.argumentCount === null || signatureArity(candidate.signature) === call.argumentCount)
      && argumentTypesAreCompatible(call, candidate.signature)));
    return {
      candidates,
      reason: candidates.length > 1 ? 'multiple-overloads'
        : candidates.length === 1 ? 'superclass-declaration-match' : 'no-local-target',
    };
  }
  if (!receiver || receiver === 'this') targetType = enclosingType(caller, byId);
  else {
    const resolved = resolveReceiverType(source, receiver, sources);
    const injected = resolved.type || resolved.ambiguous
      ? { type: null, ambiguous: false }
      : resolveInjectedFieldType(source, caller, receiver, sources, byId);
    if (resolved.ambiguous || injected.ambiguous) return { candidates: [], reason: 'ambiguous-type-receiver' };
    targetType = resolved.type ?? injected.type;
    crossFile = !!targetType && !source.declarations.some(declaration => declaration.id === targetType?.id);
    if (!targetType) return { candidates: [], reason: 'external-or-dynamic-receiver' };
  }
  if (!targetType) return { candidates: [], reason: 'no-local-target' };
  const targetTypeId = targetType.id;
  const candidates = sources.flatMap(candidateSource => candidateSource.declarations.filter(candidate =>
    candidate.kind === 'methodDeclaration' && candidate.name === call.name && candidate.ownerId === targetTypeId
    && (call.argumentCount === null || signatureArity(candidate.signature) === call.argumentCount)
    && argumentTypesAreCompatible(call, candidate.signature)));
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
        if (candidates.length === 1 && !hasCompleteArgumentTypeEvidence(call)) {
          reason = 'insufficient-argument-type-information';
        }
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
            && (call.argumentCount === null || signatureArity(declaration.signature) === call.argumentCount)
            && argumentTypesAreCompatible(call, declaration.signature)));
          if (candidates.length > 1) reason = 'multiple-overloads';
          else if (candidates.length === 1) {
            if (!hasCompleteArgumentTypeEvidence(call)) {
              reason = 'insufficient-argument-type-information';
            } else {
              const crossFile = !source.declarations.some(declaration => declaration.id === targetType.id);
              reason = crossFile ? 'cross-file-constructor-match' : 'same-type-match';
            }
          }
        }
      }

      const resolution: JavaCallResolution = reason === 'ambiguous-type-receiver' || candidates.length > 1 ? 'ambiguous'
        : candidates.length === 1 && reason !== 'insufficient-argument-type-information' ? 'resolved' : 'unresolved';
      const target = resolution === 'resolved' ? candidates[0] : undefined;
      edges.push({
        id: call.id, sourceId: caller.id, callSiteId: call.id,
        targetId: target?.id ?? null,
        ...(resolution === 'unresolved' && reason === 'insufficient-argument-type-information' && candidates.length === 1
          ? { candidateTargetId: candidates[0]?.id ?? null } : {}),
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
).test(fact.expression.trim().replace(/;$/, '').trim()))
  })
  if (!explicitlyInjected && !constructorAssignment) return { type: null, ambiguous: false }
  return resolveReceiverType(source, field.type!, sources)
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
      && (call.argumentCount === null || signatureArity(candidate.signature) === call.argumentCount)
      && argumentTypesAreCompatible(call, candidate.signature)));
    return {
      candidates,
      reason: candidates.length > 1 ? 'multiple-overloads'
        : candidates.length === 1 ? 'superclass-declaration-match' : 'no-local-target',
    };
  }
  if (!receiver || receiver === 'this') targetType = enclosingType(caller, byId);
  else {
    const resolved = resolveReceiverType(source, receiver, sources);
    const injected = resolved.type || resolved.ambiguous
      ? { type: null, ambiguous: false }
      : resolveInjectedFieldType(source, caller, receiver, sources, byId);
    if (resolved.ambiguous || injected.ambiguous) return { candidates: [], reason: 'ambiguous-type-receiver' };
    targetType = resolved.type ?? injected.type;
    crossFile = !!targetType && !source.declarations.some(declaration => declaration.id === targetType?.id);
    if (!targetType) return { candidates: [], reason: 'external-or-dynamic-receiver' };
  }
  if (!targetType) return { candidates: [], reason: 'no-local-target' };
  const targetTypeId = targetType.id;
  const candidates = sources.flatMap(candidateSource => candidateSource.declarations.filter(candidate =>
    candidate.kind === 'methodDeclaration' && candidate.name === call.name && candidate.ownerId === targetTypeId
    && (call.argumentCount === null || signatureArity(candidate.signature) === call.argumentCount)
    && argumentTypesAreCompatible(call, candidate.signature)));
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
        if (candidates.length === 1 && !hasCompleteArgumentTypeEvidence(call)) {
          reason = 'insufficient-argument-type-information';
        }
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
            && (call.argumentCount === null || signatureArity(declaration.signature) === call.argumentCount)
            && argumentTypesAreCompatible(call, declaration.signature)));
          if (candidates.length > 1) reason = 'multiple-overloads';
          else if (candidates.length === 1) {
            if (!hasCompleteArgumentTypeEvidence(call)) {
              reason = 'insufficient-argument-type-information';
            } else {
              const crossFile = !source.declarations.some(declaration => declaration.id === targetType.id);
              reason = crossFile ? 'cross-file-constructor-match' : 'same-type-match';
            }
          }
        }
      }

      const resolution: JavaCallResolution = reason === 'ambiguous-type-receiver' || candidates.length > 1 ? 'ambiguous'
        : candidates.length === 1 && reason !== 'insufficient-argument-type-information' ? 'resolved' : 'unresolved';
      const target = resolution === 'resolved' ? candidates[0] : undefined;
      edges.push({
        id: call.id, sourceId: caller.id, callSiteId: call.id,
        targetId: target?.id ?? null,
        ...(resolution === 'unresolved' && reason === 'insufficient-argument-type-information' && candidates.length === 1
          ? { candidateTargetId: candidates[0]?.id ?? null } : {}),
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
