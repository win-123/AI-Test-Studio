import type { JavaCallSite, JavaDeclaration, JavaParsedSource } from './parser.js';

export type JavaCallResolution = 'resolved' | 'unresolved' | 'ambiguous';

export interface JavaCallGraphNode {
  id: string;
  path: string;
  kind: JavaDeclaration['kind'];
  name: string;
  qualifiedName: string;
  signature: string | null;
  /** True when this node represents a language-defined implicit default constructor. */
  synthetic?: boolean;
}

export interface JavaCallGraphEdge {
  id: string;
  sourceId: string;
  callSiteId: string;
  targetId: string | null;
  /** Unique arity-compatible target retained when type evidence is insufficient to confirm dispatch. */
  candidateTargetId?: string | null;
  /** Selected-source runtime override candidates; not a claim that every candidate executes. */
  dispatchTargetIds?: string[];
  /** Runtime dispatch was inspected only within the selected source snapshot. */
  dispatchScope?: 'selected-sources';
  /** False unless the complete runtime type universe is known (not true for source selections). */
  dispatchComplete?: boolean;
  resolution: JavaCallResolution;
  /** Preserves the semantic direction of explicit Java constructor chaining. */
  constructorInvocationKind?: 'this-delegation' | 'super-initialization' | 'qualified-super-initialization';
  reason: 'same-type-match' | 'cross-file-type-match' | 'no-local-target' | 'multiple-overloads' | 'external-or-dynamic-receiver' | 'ambiguous-type-receiver' | 'unsupported-super-dispatch' | 'cross-file-constructor-match' | 'superclass-declaration-match' | 'this-constructor-delegation-match' | 'superclass-constructor-match' | 'qualified-super-constructor-match' | 'cyclic-constructor-delegation' | 'inaccessible-constructor' | 'inaccessible-method' | 'static-instance-mismatch' | 'inherited-method-match' | 'insufficient-argument-type-information';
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

function eraseGenericTypeArguments(type: string): string {
  let depth = 0;
  let result = '';
  for (const character of type.trim()) {
    if (character === '<') { depth += 1; continue; }
    if (character === '>') { depth = Math.max(0, depth - 1); continue; }
    if (depth === 0) result += character;
  }
  return result.replace(/\s+/g, '');
}

function erasedParameterKey(parameters: readonly string[]): string {
  return parameters.map(parameter => normalizeTypeName(eraseGenericTypeArguments(parameter))).join(',');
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
    const actualIsBoxed = BOXED_TYPES[actual] !== undefined && !PRIMITIVE_TYPES.has(actual);
    const expectedIsBoxed = BOXED_TYPES[expected] !== undefined && !PRIMITIVE_TYPES.has(expected);
    if (actualIsBoxed && expectedIsBoxed) return actual !== expected;
    if (!actualIsBoxed && expectedIsBoxed) return actualPrimitive !== expectedPrimitive;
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

function sourceForDeclaration(declaration: JavaDeclaration, sources: readonly JavaParsedSource[]): JavaParsedSource | undefined {
  return sources.find(source => source.declarations.some(item => item.id === declaration.id));
}

function constructorAccessible(
  constructor: JavaDeclaration,
  targetType: JavaDeclaration,
  caller: JavaDeclaration,
  source: JavaParsedSource,
  sources: readonly JavaParsedSource[],
  invocationKind: 'this-delegation' | 'super-initialization' | 'qualified-super-initialization' | 'object-creation',
  byId: Map<string, JavaDeclaration>,
): boolean {
  const modifiers = constructor.modifiers;
  if (modifiers.includes('public')) return true;
  const declaringSource = sourceForDeclaration(targetType, sources);
  const samePackage = !!declaringSource && declaringSource.packageName === source.packageName;
  if (modifiers.includes('private')) {
    return invocationKind === 'this-delegation'
      || enclosingType(caller, byId)?.id === targetType.id;
  }
  if (modifiers.includes('protected')) {
    if (samePackage) return true;
    return invocationKind === 'super-initialization' || invocationKind === 'qualified-super-initialization';
  }
  return samePackage;
}

function primitiveWideningDistance(actualValue: string, expectedValue: string): number | null {
  const actualName = normalizeTypeName(actualValue), expectedName = normalizeTypeName(expectedValue);
  const actualBoxed = BOXED_TYPES[actualName] !== undefined && !PRIMITIVE_TYPES.has(actualName);
  const expectedBoxed = BOXED_TYPES[expectedName] !== undefined && !PRIMITIVE_TYPES.has(expectedName);
  if (actualName === expectedName) return 0;
  if (actualBoxed && expectedBoxed) return null;
  if (!actualBoxed && expectedBoxed) return BOXED_TYPES[expectedName] === actualName ? 1 : null;
  const actual = actualBoxed ? BOXED_TYPES[actualName]! : actualName;
  const expected = expectedName;
  if (actual === expected) return actualBoxed ? 1 : 0;
  const path = NUMERIC_WIDENING[actual] ?? [];
  const index = path.indexOf(expected);
  return index < 0 ? null : index + 1 + (actualBoxed ? 1 : 0);
}

function sameJavaTypeName(leftValue: string, rightValue: string): boolean {
  const left = normalizeTypeName(leftValue), right = normalizeTypeName(rightValue);
  if (left === right) return true;
  const leftBase = left.replace(/(\\[\\])+$/, ''), rightBase = right.replace(/(\\[\\])+$/, '');
  const leftDimensions = left.length - leftBase.length, rightDimensions = right.length - rightBase.length;
  if (leftDimensions !== rightDimensions) return false;
  const leftSimple = leftBase.split('.').at(-1), rightSimple = rightBase.split('.').at(-1);
  return leftSimple === rightSimple
    && (leftBase.startsWith('java.lang.') || rightBase.startsWith('java.lang.'));
}

function resolveReferenceTypeName(source: JavaParsedSource, typeName: string, sources: readonly JavaParsedSource[]): JavaDeclaration | null {
  return resolveReceiverType(source, normalizeTypeName(typeName), sources).type;
}

function referenceDistance(source: JavaParsedSource, actualValue: string, expectedValue: string, sources: readonly JavaParsedSource[]): number | null {
  const actual = normalizeTypeName(actualValue), expected = normalizeTypeName(expectedValue);
  if (actual === expected) return 0;
  const actualDimensions = (actual.match(/\\[\\]/g) ?? []).length;
  const expectedDimensions = (expected.match(/\\[\\]/g) ?? []).length;
  const actualBase = actual.replace(/(\\[\\])+$/, ''), expectedBase = expected.replace(/(\\[\\])+$/, '');
  if (actualDimensions > 0) {
    if (expectedDimensions === 0 && ['Object', 'java.lang.Object', 'Cloneable', 'java.lang.Cloneable', 'Serializable', 'java.io.Serializable'].includes(expected)) return 1;
    if (actualDimensions !== expectedDimensions) return null;
    if (PRIMITIVE_TYPES.has(actualBase) || PRIMITIVE_TYPES.has(expectedBase)) return actualBase === expectedBase ? 0 : null;
    const distance = referenceDistance(source, actualBase, expectedBase, sources);
    return distance === null ? null : distance + 1;
  }
  const knownParents: Record<string, string[]> = {
    String: ['java.lang.Object', 'java.lang.CharSequence', 'java.io.Serializable', 'java.lang.Comparable'],
    'java.lang.String': ['java.lang.Object', 'java.lang.CharSequence', 'java.io.Serializable', 'java.lang.Comparable'],
    Integer: ['java.lang.Number', 'java.lang.Object'], 'java.lang.Integer': ['java.lang.Number', 'java.lang.Object'],
    Long: ['java.lang.Number', 'java.lang.Object'], 'java.lang.Long': ['java.lang.Number', 'java.lang.Object'],
    Double: ['java.lang.Number', 'java.lang.Object'], 'java.lang.Double': ['java.lang.Number', 'java.lang.Object'],
    Float: ['java.lang.Number', 'java.lang.Object'], 'java.lang.Float': ['java.lang.Number', 'java.lang.Object'],
    Short: ['java.lang.Number', 'java.lang.Object'], 'java.lang.Short': ['java.lang.Number', 'java.lang.Object'],
    Byte: ['java.lang.Number', 'java.lang.Object'], 'java.lang.Byte': ['java.lang.Number', 'java.lang.Object'],
  };
  if ((knownParents[actual] ?? []).some(parent => sameJavaTypeName(parent, expected))) return 1;
  const actualType = resolveReferenceTypeName(source, actual, sources);
  if (!actualType) return (expected === 'Object' || expected === 'java.lang.Object') && !PRIMITIVE_TYPES.has(actual) ? 1 : null;
  const queue: Array<{ type: JavaDeclaration; distance: number }> = [{ type: actualType, distance: 0 }];
  const visited = new Set<string>();
  while (queue.length) {
    const current = queue.shift()!;
    if (visited.has(current.type.id)) continue;
    visited.add(current.type.id);
    for (const parentName of [...(current.type.superClass ? [current.type.superClass] : []), ...(current.type.interfaces ?? [])]) {
      if (sameJavaTypeName(parentName, expected)) return current.distance + 1;
      const parent = resolveReferenceTypeName(source, parentName, sources);
      if (parent && !visited.has(parent.id)) queue.push({ type: parent, distance: current.distance + 1 });
    }
  }
  return null;
}

function constructorParameterTypes(candidate: JavaDeclaration, call: JavaCallSite): { types: string[]; variableArity: boolean } | null {
  const declared = signatureParameterTypes(candidate.signature);
  if (!declared) return null;
  const varargs = candidate.isVarargs || declared.at(-1)?.endsWith('...');
  if (!varargs) return declared.length === call.argumentCount ? { types: declared, variableArity: false } : null;
  if (declared.length === 0 || call.argumentCount === null) return null;
  const fixedCount = declared.length - 1;
  const component = declared.at(-1)!.replace(/\\.\\.\\.$/, '');
  if (call.argumentCount < fixedCount) return null;
  if (call.argumentCount === declared.length && call.argumentTypes?.at(-1)?.endsWith('[]')) {
    return { types: [...declared.slice(0, -1), component + '[]'], variableArity: false };
  }
  return { types: Array.from({ length: call.argumentCount }, (_, i) => i < fixedCount ? declared[i]! : component), variableArity: true };
}

function constructorArgumentTypesCompatible(call: JavaCallSite, candidate: JavaDeclaration): boolean {
  if (call.argumentCount === null) return true;
  const parameters = constructorParameterTypes(candidate, call);
  if (!parameters) return false;
  if (!call.argumentTypes) return true;
  return call.argumentTypes.every((actual, index) => {
    const expected = parameters.types[index];
    if (!expected) return true;
    if (actual === null) return !PRIMITIVE_TYPES.has(normalizeTypeName(expected));
    return !definitelyIncompatibleArgument(actual, expected);
  });
}

function constructorConversionScore(call: JavaCallSite, candidate: JavaDeclaration, source: JavaParsedSource, sources: readonly JavaParsedSource[]): number | null {
  if (!hasCompleteArgumentTypeEvidence(call)) return null;
  const parameters = constructorParameterTypes(candidate, call);
  if (!parameters) return null;
  let score = parameters.variableArity ? 100 : 0;
  for (let index = 0; index < (call.argumentTypes ?? []).length; index += 1) {
    const actual = call.argumentTypes![index], expected = parameters.types[index];
    if (!expected || actual === null) return null;
    const a = normalizeTypeName(actual), e = normalizeTypeName(expected);
    if (a === e) continue;
    if (a === 'null') {
      if (PRIMITIVE_TYPES.has(e)) return null;
      return null;
    }
    const widening = primitiveWideningDistance(a, e);
    if (widening !== null) { score += widening; continue; }
    const distance = referenceDistance(source, a, e, sources);
    if (distance !== null) { score += distance + 1; continue; }
    return null;
  }
  return score;
}

function selectConstructorOverload(call: JavaCallSite, candidates: JavaDeclaration[], source: JavaParsedSource, sources: readonly JavaParsedSource[]): JavaDeclaration[] {
  if (candidates.length < 2) return candidates;
  const scores = candidates.map(candidate => constructorConversionScore(call, candidate, source, sources));
  if (scores.every(score => score !== null)) {
    const minimum = Math.min(...scores as number[]);
    const best = candidates.filter((_, index) => scores[index] === minimum);
    return best.length === 1 ? best : candidates;
  }
  if (!(call.argumentTypes ?? []).includes('null')) return candidates;
  // Do not let null-specificity hide an unknown conversion in another argument position.
  for (const candidate of candidates) {
    const parameters = constructorParameterTypes(candidate, call)?.types ?? [];
    for (let index = 0; index < (call.argumentTypes ?? []).length; index += 1) {
      const actual = call.argumentTypes![index], expected = parameters[index];
      if (actual === 'null') continue;
      if (!actual || !expected) return candidates;
      const a = normalizeTypeName(actual), e = normalizeTypeName(expected);
      if (sameJavaTypeName(a, e) || primitiveWideningDistance(a, e) !== null
        || referenceDistance(source, a, e, sources) !== null) continue;
      return candidates;
    }
  }
  const mostSpecific = candidates.filter(candidate => candidates.every(other => {
    if (candidate === other) return true;
    const left = constructorParameterTypes(candidate, call)?.types ?? [];
    const right = constructorParameterTypes(other, call)?.types ?? [];
    let leftStrict = false;
    for (let i = 0; i < (call.argumentTypes ?? []).length; i += 1) {
      if (call.argumentTypes?.[i] !== 'null') continue;
      const a = left[i], b = right[i];
      if (!a || !b || a === b) continue;
      const ab = referenceDistance(source, a, b, sources), ba = referenceDistance(source, b, a, sources);
      if (ab === null || ba !== null) return false;
      leftStrict = true;
    }
    return leftStrict;
  }));
  return mostSpecific.length === 1 ? mostSpecific : candidates;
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
  const typeDeclarations = sources.flatMap(candidateSource => candidateSource.declarations
    .filter(declaration => ['classDeclaration', 'interfaceDeclaration', 'enumDeclaration', 'recordDeclaration'].includes(declaration.kind))
    .filter(declaration => normalized.includes('.')
      ? declaration.qualifiedName === normalized
        || declaration.qualifiedName === (source.packageName ? source.packageName + '.' : '') + normalized
      : declaration.name === simpleName));
  let candidates: JavaDeclaration[];
  if (normalized.includes('.')) {
    candidates = typeDeclarations;
  } else {
    const samePackage = typeDeclarations.filter(declaration =>
      sourceForDeclaration(declaration, sources)?.packageName === source.packageName);
    const explicitlyImported = typeDeclarations.filter(declaration =>
      explicitImports.some(item => item.name === declaration.qualifiedName));
    const onDemandImported = typeDeclarations.filter(declaration =>
      wildcardImports.some(item => declaration.qualifiedName.startsWith(item.name.slice(0, -2) + '.')));
    // Java single-type imports and same-package types are more specific than
    // on-demand imports. Do not let an unrelated wildcard package create a
    // false ambiguity when a stronger binding is present.
    candidates = samePackage.length ? samePackage
      : explicitlyImported.length ? explicitlyImported
        : onDemandImported;
  }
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
    const matchingParameters = (constructor.parameterNames ?? []).flatMap((parameterName, index) => {
      if (constructor.parameterTypes?.[index] !== field.type) return []
      const assigned = (source.dataFlowFacts ?? []).some(fact => {
        if (fact.declarationId !== constructor.id || fact.kind !== 'assignment') return false
        const expression = fact.expression.trim().replace(/;$/, '').trim()
        const separator = expression.indexOf('=')
        if (separator < 0) return false
        const left = expression.slice(0, separator).trim().replace(/^this\./, '')
        const right = expression.slice(separator + 1).trim()
        return left === fieldName && right === parameterName
      })
      return assigned ? [index] : []
    })
    if (matchingParameters.length !== 1) return false
    const annotationInjected = (constructor.annotationSources ?? []).some(value =>
      ['Autowired', 'Inject'].includes(value.trim().replace(/^@/, '').split(/[ (]/, 1)[0]!.split('.').at(-1)!))
    const implicitInjected = constructors.length === 1 && ownerIsSpringComponent
    return annotationInjected || implicitInjected
  })
  if (!explicitlyInjected && !constructorAssignment) return { type: null, ambiguous: false }
  return resolveReceiverType(source, field.type!, sources)
}

function methodAccessible(method: JavaDeclaration, targetType: JavaDeclaration, caller: JavaDeclaration, source: JavaParsedSource, sources: readonly JavaParsedSource[], byId: Map<string, JavaDeclaration>): boolean {
  const modifiers = method.modifiers;
  if (modifiers.includes('public')) return true;
  const declaringSource = sourceForDeclaration(targetType, sources);
  const samePackage = !!declaringSource && declaringSource.packageName === source.packageName;
  const callerType = enclosingType(caller, byId);
  if (modifiers.includes('private')) return callerType?.id === targetType.id;
  if (modifiers.includes('protected')) {
    if (samePackage) return true;
    let current = callerType;
    const visited = new Set<string>();
    while (current && !visited.has(current.id)) {
      if (current.id === targetType.id) return true;
      visited.add(current.id);
      current = current.superClass ? resolveReceiverType(source, current.superClass, sources).type : null;
    }
    return false;
  }
  return samePackage;
}

function inheritedMethodCandidates(
  sources: readonly JavaParsedSource[], source: JavaParsedSource, targetType: JavaDeclaration,
  caller: JavaDeclaration, call: JavaCallSite, byId: Map<string, JavaDeclaration>,
  receiverKind: 'implicit' | 'this' | 'super' | 'type' | 'instance',
): { candidates: JavaDeclaration[]; inaccessible: boolean; staticMismatch: boolean } {
  const queue: Array<{ type: JavaDeclaration; depth: number }> = [{ type: targetType, depth: 0 }];
  const visited = new Set<string>();
  const discovered: Array<{ method: JavaDeclaration; depth: number; owner: JavaDeclaration }> = [];
  while (queue.length) {
    const current = queue.shift()!;
    if (visited.has(current.type.id)) continue;
    visited.add(current.type.id);
    const methods = sources.flatMap(candidateSource => candidateSource.declarations.filter(candidate =>
      candidate.kind === 'methodDeclaration' && candidate.name === call.name && candidate.ownerId === current.type.id
      && (current.depth === 0 || !candidate.modifiers.includes('private'))
      && !(current.depth > 0 && current.type.kind === 'interfaceDeclaration' && candidate.isStatic)
      && (call.argumentCount === null || constructorParameterTypes(candidate, call) !== null)
      && constructorArgumentTypesCompatible(call, candidate)
    ));
    for (const method of methods) discovered.push({ method, depth: current.depth, owner: current.type });
    const parentNames = [...(current.type.superClass ? [current.type.superClass] : []), ...(current.type.interfaces ?? [])];
    for (const parentName of parentNames) {
      const parent = resolveReceiverType(source, parentName, sources);
      if (parent.type && !visited.has(parent.type.id)) queue.push({ type: parent.type, depth: current.depth + 1 });
    }
  }
  discovered.sort((left, right) => left.depth - right.depth);
  const signatureDepth = new Map<string, number>();
  const nearestBySignature = new Map<string, Array<{ method: JavaDeclaration; depth: number; owner: JavaDeclaration }>>();
  for (const item of discovered) {
    const parameters = signatureParameterTypes(item.method.signature);
    if (!parameters) {
      const key = 'unknown:' + item.method.id;
      nearestBySignature.set(key, [item]);
      continue;
    }
    const key = erasedParameterKey(parameters);
    const previousDepth = signatureDepth.get(key);
    if (previousDepth !== undefined && previousDepth < item.depth) continue;
    if (previousDepth === undefined || item.depth < previousDepth) {
      signatureDepth.set(key, item.depth);
      nearestBySignature.set(key, [item]);
    } else {
      nearestBySignature.get(key)?.push(item);
    }
  }
  const inherited = [...nearestBySignature.values()].flatMap(group => {
    if (group.length < 2) return group;
    // A single inherited default implementation satisfies matching abstract
    // interface contracts. Competing unrelated defaults remain ambiguous.
    const defaults = group.filter(item => item.owner.kind === 'interfaceDeclaration' && item.method.isDefault);
    if (defaults.length === 1) return defaults;
    // Covariant returns can make same-depth interface declarations compatible:
    // select a unique return type that is a subtype of every other known return.
    const withReturns = group.filter(item => typeof item.method.type === 'string' && item.method.type.length > 0);
    if (withReturns.length === group.length) {
      const narrowest = withReturns.filter(candidate => withReturns.every(other =>
        candidate === other || referenceDistance(source, candidate.method.type!, other.method.type!, sources) !== null));
      if (narrowest.length === 1) return narrowest;
    }
    return group;
  });
  const accessible = inherited.filter(({ method, owner }) => methodAccessible(method, owner, caller, source, sources, byId));
  const staticCompatible = accessible.filter(({ method }) => {
    if (receiverKind === 'type') return method.isStatic;
    if (receiverKind === 'implicit' && caller.isStatic) return method.isStatic;
    return true;
  });
  return { candidates: staticCompatible.map(item => item.method), inaccessible: inherited.length > 0 && accessible.length === 0, staticMismatch: accessible.length > 0 && staticCompatible.length === 0 };
}

function runtimeDispatchTargets(
  target: JavaDeclaration,
  source: JavaParsedSource,
  sources: readonly JavaParsedSource[],
  byId: Map<string, JavaDeclaration>,
): string[] {
  if (target.kind !== 'methodDeclaration' || target.isStatic
    || target.modifiers.includes('private') || target.modifiers.includes('final')) return [];
  const baseOwner = target.ownerId ? byId.get(target.ownerId) : undefined;
  if (!baseOwner) return [];
  const baseParameters = signatureParameterTypes(target.signature);
  if (!baseParameters) return [];
  const baseKey = erasedParameterKey(baseParameters);
  const sourceByTypeId = new Map(sources.flatMap(item =>
    item.declarations.filter(declaration => ['classDeclaration', 'interfaceDeclaration', 'enumDeclaration', 'recordDeclaration'].includes(declaration.kind))
      .map(declaration => [declaration.id, item] as const)));
  const parentTypes = (type: JavaDeclaration): JavaDeclaration[] => {
    const ownerSource = sourceByTypeId.get(type.id) ?? source;
    return [...(type.superClass ? [type.superClass] : []), ...(type.interfaces ?? [])]
      .map(name => resolveReferenceTypeName(ownerSource, name, sources))
      .filter((parent): parent is JavaDeclaration => parent !== null);
  };
  const isSubtypeOfBase = (candidate: JavaDeclaration): boolean => {
    const queue = [candidate];
    const visited = new Set<string>();
    while (queue.length) {
      const current = queue.shift()!;
      if (visited.has(current.id)) continue;
      visited.add(current.id);
      for (const parent of parentTypes(current)) {
        if (parent.id === baseOwner.id) return true;
        queue.push(parent);
      }
    }
    return false;
  };
  const matchesOverride = (method: JavaDeclaration, candidateSource: JavaParsedSource): boolean => {
    if (method.kind !== 'methodDeclaration' || method.name !== target.name || method.isStatic
      || method.modifiers.includes('private')) return false;
    const basePackage = sourceByTypeId.get(baseOwner.id)?.packageName ?? '';
    const baseIsPackagePrivate = !target.modifiers.some(modifier =>
      modifier === 'public' || modifier === 'protected' || modifier === 'private');
    if (baseIsPackagePrivate && basePackage !== (candidateSource.packageName ?? '')) return false;
    const visibility = (modifiers: string[]): number =>
      modifiers.includes('public') ? 3 : modifiers.includes('protected') ? 2
        : modifiers.includes('private') ? 0 : 1;
    if (visibility(method.modifiers) < visibility(target.modifiers)) return false;
    const parameters = signatureParameterTypes(method.signature);
    if (!parameters || erasedParameterKey(parameters) !== baseKey) return false;
    if (target.type && method.type) {
      if (normalizeTypeName(target.type) !== normalizeTypeName(method.type)
        && referenceDistance(candidateSource, method.type, target.type, sources) === null) return false;
    } else if (target.type !== method.type) return false;
    return true;
  };
  const interfaceDefaultFor = (runtimeType: JavaDeclaration, runtimeSource: JavaParsedSource): JavaDeclaration | null => {
    // Collect interfaces declared anywhere on the concrete superclass chain.
    const classQueue = [runtimeType];
    const classVisited = new Set<string>();
    const interfaceRoots: JavaDeclaration[] = [];
    while (classQueue.length) {
      const current = classQueue.shift()!;
      if (classVisited.has(current.id)) continue;
      classVisited.add(current.id);
      for (const parent of parentTypes(current)) {
        if (parent.kind === 'interfaceDeclaration') interfaceRoots.push(parent);
        else if (parent.kind === 'classDeclaration') classQueue.push(parent);
      }
    }
    const queue = interfaceRoots;
    const visited = new Set<string>();
    while (queue.length) {
      const level = queue.splice(0);
      const defaults: JavaDeclaration[] = [];
      const next: JavaDeclaration[] = [];
      for (const contract of level) {
        if (visited.has(contract.id)) continue;
        visited.add(contract.id);
        const contractSource = sourceByTypeId.get(contract.id) ?? runtimeSource;
        const matchingDeclarations = contractSource.declarations.filter(method =>
          method.ownerId === contract.id && method.kind === 'methodDeclaration'
          && method.name === target.name && !method.isStatic && !method.modifiers.includes('private')
          && signatureParameterTypes(method.signature) !== null
          && erasedParameterKey(signatureParameterTypes(method.signature)!) === baseKey);
        defaults.push(...matchingDeclarations.filter(method => method.isDefault && !method.isAbstract));
        // A declaration on a child interface shadows the same-signature declaration
        // on its parent along this inheritance branch. In particular, an abstract
        // redeclaration cancels the inherited default; unrelated branches are still
        // evaluated independently.
        if (matchingDeclarations.length === 0) {
          next.push(...parentTypes(contract).filter(parent => parent.kind === 'interfaceDeclaration'));
        }
      }
      if (defaults.length) {
        // A more-specific interface default wins. Unrelated defaults remain ambiguous
        // and are deliberately omitted rather than selecting by file order.
        const isMoreSpecific = (left: JavaDeclaration, right: JavaDeclaration): boolean => {
          const leftOwner = left.ownerId ? byId.get(left.ownerId) : undefined;
          const rightOwner = right.ownerId ? byId.get(right.ownerId) : undefined;
          if (!leftOwner || !rightOwner || leftOwner.id === rightOwner.id) return false;
          const pending = [leftOwner];
          const seen = new Set<string>();
          while (pending.length) {
            const current = pending.shift()!;
            if (seen.has(current.id)) continue;
            seen.add(current.id);
            for (const parent of parentTypes(current)) {
              if (parent.id === rightOwner.id) return true;
              if (parent.kind === 'interfaceDeclaration') pending.push(parent);
            }
          }
          return false;
        };
        const mostSpecific = defaults.filter(candidate =>
          !defaults.some(other => other.id !== candidate.id && isMoreSpecific(other, candidate)));
        return mostSpecific.length === 1 ? mostSpecific[0]! : null;
      }
      queue.push(...next);
    }
    return null;
  };
  const result = new Set<string>();
  for (const candidateSource of sources) {
    for (const runtimeType of candidateSource.declarations) {
      if (!['classDeclaration', 'enumDeclaration', 'recordDeclaration'].includes(runtimeType.kind)
        || runtimeType.isAbstract || runtimeType.id === baseOwner.id || !isSubtypeOfBase(runtimeType)) continue;
      // Walk the concrete class chain from most-derived to base. Only the nearest
      // declaration determines the implementation for this runtime class.
      const queue: JavaDeclaration[] = [runtimeType];
      const visited = new Set<string>();
      let nearest: JavaDeclaration | undefined;
      while (queue.length && !nearest) {
        const level = queue.splice(0);
        const next: JavaDeclaration[] = [];
        for (const owner of level) {
          if (visited.has(owner.id)) continue;
          visited.add(owner.id);
          const ownerSource = sourceByTypeId.get(owner.id) ?? candidateSource;
          const methods = ownerSource.declarations.filter(method => method.ownerId === owner.id && matchesOverride(method, ownerSource));
          if (methods.length) {
            // Duplicate declarations with the same erased signature are invalid Java;
            // retain no guessed winner if the source snapshot is inconsistent.
            if (methods.length === 1) nearest = methods[0];
            else nearest = undefined;
            if (methods.length > 1) next.length = 0;
            break;
          }
          if (owner.superClass) {
            const parent = resolveReferenceTypeName(ownerSource, owner.superClass, sources);
            if (parent) next.push(parent);
          }
        }
        if (!nearest) queue.push(...next);
        if (visited.size > sources.reduce((count, item) => count + item.declarations.length, 0)) break;
      }
      if (nearest && !nearest.isAbstract && nearest.id !== target.id) {
        result.add(nearest.id);
      } else if (!nearest) {
        const defaultMethod = interfaceDefaultFor(runtimeType, candidateSource);
        if (defaultMethod && defaultMethod.id !== target.id) result.add(defaultMethod.id);
      }
    }
  }
  return [...result];
}

function selectMethodOverload(call: JavaCallSite, candidates: JavaDeclaration[], source: JavaParsedSource, sources: readonly JavaParsedSource[]): JavaDeclaration[] {
  if (candidates.length < 2) return candidates;
  const scores = candidates.map(candidate => constructorConversionScore(call, candidate, source, sources));
  if (scores.some(score => score === null)) return candidates;
  const minimum = Math.min(...scores as number[]);
  const best = candidates.filter((_, index) => scores[index] === minimum);
  return best.length === 1 ? best : candidates;
}
function candidateMethods(sources: readonly JavaParsedSource[], source: JavaParsedSource, caller: JavaDeclaration, call: JavaCallSite, byId: Map<string, JavaDeclaration>): { candidates: JavaDeclaration[]; reason: JavaCallGraphEdge['reason'] } {
  const receiver = call.receiver?.trim();
  let targetType: JavaDeclaration | null = null;
  let crossFile = false;
  let receiverKind: 'implicit' | 'this' | 'super' | 'type' | 'instance' = 'implicit';
  if (receiver === 'super') {
    const owner = enclosingType(caller, byId);
    if (!owner?.superClass) return { candidates: [], reason: 'unsupported-super-dispatch' };
    const resolvedParent = resolveReceiverType(source, owner.superClass, sources);
    if (resolvedParent.ambiguous) return { candidates: [], reason: 'ambiguous-type-receiver' };
    if (!resolvedParent.type) return { candidates: [], reason: 'unsupported-super-dispatch' };
    targetType = resolvedParent.type;
    receiverKind = 'super';
  } else if (!receiver || receiver === 'this') {
    targetType = enclosingType(caller, byId);
    receiverKind = receiver === 'this' ? 'this' : 'implicit';
  } else {
    const resolved = resolveReceiverType(source, receiver, sources);
    const injected = resolved.type || resolved.ambiguous ? { type: null, ambiguous: false }
      : resolveInjectedFieldType(source, caller, receiver, sources, byId);
    if (resolved.ambiguous || injected.ambiguous) return { candidates: [], reason: 'ambiguous-type-receiver' };
    targetType = resolved.type ?? injected.type;
    receiverKind = resolved.type ? 'type' : 'instance';
    crossFile = !!targetType && !source.declarations.some(declaration => declaration.id === targetType?.id);
    if (!targetType) return { candidates: [], reason: 'external-or-dynamic-receiver' };
  }
  if (!targetType) return { candidates: [], reason: 'no-local-target' };
  const found = inheritedMethodCandidates(sources, source, targetType, caller, call, byId, receiverKind);
  if (!found.candidates.length) return { candidates: [], reason: found.inaccessible ? 'inaccessible-method' : found.staticMismatch ? 'static-instance-mismatch' : 'no-local-target' };
  const candidates = selectMethodOverload(call, found.candidates, source, sources);
  const inherited = candidates.some(candidate => candidate.ownerId !== targetType?.id);
  return { candidates, reason: candidates.length > 1 ? 'multiple-overloads'
    : receiverKind === 'super' ? 'superclass-declaration-match'
      : inherited ? 'inherited-method-match'
        : crossFile ? 'cross-file-type-match' : 'same-type-match' };
}

/**
 * Builds a deliberately conservative call graph over the selected source set.
 * It resolves unique same-type calls and type-qualified receiver calls when the
 * selected declarations and package/import metadata identify one candidate.
 * It does not perform Java compiler symbol binding, infer arbitrary variable receiver types,
 * or model virtual dispatch,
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
  // Java supplies an implicit default constructor only for classes declaring no constructors.
  // Keep it synthetic and source-linked; do not invent constructors for records/enums/interfaces.
  const implicitConstructors = declarations
    .filter(declaration => declaration.kind === 'classDeclaration'
      && !declarations.some(candidate => candidate.kind === 'constructorDeclaration' && candidate.ownerId === declaration.id))
    .map(type => ({
      ...type,
      id: `${type.id}#implicit-default-constructor`,
      kind: 'constructorDeclaration' as const,
      name: type.name,
      qualifiedName: `${type.qualifiedName}.${type.name}`,
      signature: `${type.name}()`,
      ownerId: type.id,
      parameterTypes: [],
      parameterTypesComplete: true,
      parameterNames: [],
      modifiers: [...type.modifiers],
    }));
  const edges: JavaCallGraphEdge[] = [];

  for (const source of sources) {
    for (const call of source.callSites) {
      if (!call.callerDeclarationId) continue;
      const caller = byId.get(call.callerDeclarationId);
      if (!caller || (caller.kind !== 'methodDeclaration' && caller.kind !== 'constructorDeclaration')) continue;
      let candidates: JavaDeclaration[] = [];
      let reason: JavaCallGraphEdge['reason'] = 'no-local-target';
      let constructorInvocationKind: JavaCallGraphEdge['constructorInvocationKind'];

      if (call.kind === 'explicitConstructorInvocation') {
        const owner = enclosingType(caller, byId);
        const invocationKind = call.constructorInvocationKind
          ?? (call.name === 'this' ? 'this-delegation'
            : call.receiver ? 'qualified-super-initialization' : 'super-initialization');
        const parentResolution = invocationKind === 'this-delegation' || !owner?.superClass
          ? { type: null, ambiguous: false }
          : resolveReceiverType(source, owner.superClass, sources);
        const targetType = invocationKind === 'this-delegation' ? owner : parentResolution.type;
        if (invocationKind !== 'this-delegation' && owner?.superClass) {
          if (parentResolution.ambiguous) reason = 'ambiguous-type-receiver';
        }
        if (!targetType && reason !== 'ambiguous-type-receiver') {
          reason = invocationKind === 'this-delegation' ? 'no-local-target' : 'unsupported-super-dispatch';
        } else if (targetType) {
          const declaredConstructors = sources.flatMap(candidateSource => candidateSource.declarations.filter(declaration =>
            declaration.kind === 'constructorDeclaration' && declaration.ownerId === targetType.id
            && (call.argumentCount === null || constructorParameterTypes(declaration, call) !== null)
            && constructorArgumentTypesCompatible(call, declaration)));
          const accessibleConstructors = declaredConstructors.filter(declaration =>
            constructorAccessible(declaration, targetType, caller, source, sources, invocationKind, byId));
          if (declaredConstructors.length > 0 && accessibleConstructors.length === 0) reason = 'inaccessible-constructor';
          candidates = selectConstructorOverload(call, accessibleConstructors, source, sources);
          if (candidates.length === 0 && invocationKind !== 'this-delegation'
            && targetType.kind === 'classDeclaration'
            && targetType.ownerId === null
            && (source.packageName === sources.find(candidateSource =>
              candidateSource.declarations.some(declaration => declaration.id === targetType.id))?.packageName
              || targetType.modifiers.includes('public'))
            && call.argumentCount === 0 && call.argumentTypes?.length === 0
            && hasCompleteArgumentTypeEvidence(call)) {
            const implicit = implicitConstructors.find(item => item.ownerId === targetType.id);
            if (implicit) {
              candidates = [implicit];
              if (!nodes.some(node => node.id === implicit.id)) nodes.push({
                id: implicit.id,
                path: sourceByDeclarationId.get(implicit.ownerId ?? '') ?? '',
                kind: 'constructorDeclaration',
                name: implicit.name,
                qualifiedName: implicit.qualifiedName,
                signature: implicit.signature,
                synthetic: true,
              });
            }
          }
          if (candidates.length > 1) reason = 'multiple-overloads';
          else if (candidates.length === 1) {
            if (!hasCompleteArgumentTypeEvidence(call)
              || constructorConversionScore(call, candidates[0]!, source, sources) === null) {
              reason = 'insufficient-argument-type-information';
            } else {
              reason = invocationKind === 'this-delegation' ? 'this-constructor-delegation-match'
                : invocationKind === 'qualified-super-initialization' ? 'qualified-super-constructor-match'
                  : 'superclass-constructor-match';
            }
          }
        }
        constructorInvocationKind = invocationKind;
      } else if (call.kind === 'methodInvocation') {
        const match = candidateMethods(sources, source, caller, call, byId);
        candidates = match.candidates;
        reason = match.reason;
        if (candidates.length === 1 && (!hasCompleteArgumentTypeEvidence(call)
          || constructorConversionScore(call, candidates[0]!, source, sources) === null)) {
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
          const declaredConstructors = sources.flatMap(candidateSource => candidateSource.declarations.filter(declaration =>
            declaration.kind === 'constructorDeclaration' && declaration.ownerId === targetType.id
            && (call.argumentCount === null || constructorParameterTypes(declaration, call) !== null)
            && constructorArgumentTypesCompatible(call, declaration)));
          const accessibleConstructors = declaredConstructors.filter(declaration =>
            constructorAccessible(declaration, targetType, caller, source, sources, 'object-creation', byId));
          if (declaredConstructors.length > 0 && accessibleConstructors.length === 0) reason = 'inaccessible-constructor';
          candidates = selectConstructorOverload(call, accessibleConstructors, source, sources);
          if (candidates.length > 1) reason = 'multiple-overloads';
          else if (candidates.length === 1) {
            if (!hasCompleteArgumentTypeEvidence(call)
              || constructorConversionScore(call, candidates[0]!, source, sources) === null) {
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
      const receiverTypeName = call.receiver?.trim();
      const receiverIsType = !!receiverTypeName && resolveReceiverType(source, receiverTypeName, sources).type !== null;
      const dispatchTargets = target && call.kind === 'methodInvocation'
        && call.receiver !== 'super' && !receiverIsType
        ? runtimeDispatchTargets(target, source, sources, byId) : [];
      edges.push({
        id: call.id, sourceId: caller.id, callSiteId: call.id,
        targetId: target?.id ?? null,
        ...(target && call.kind === 'methodInvocation' && call.receiver !== 'super' && !receiverIsType
          && target.kind === 'methodDeclaration' && !target.isStatic
          && !target.modifiers.includes('private') && !target.modifiers.includes('final')
          ? { dispatchScope: 'selected-sources' as const, dispatchComplete: false } : {}),
        ...(dispatchTargets.length > 0 ? { dispatchTargetIds: [...new Set([target!.id, ...dispatchTargets])] } : {}),
        ...(resolution === 'unresolved' && reason === 'insufficient-argument-type-information' && candidates.length === 1
          ? { candidateTargetId: candidates[0]?.id ?? null } : {}),
        resolution, reason,
        ...(constructorInvocationKind === undefined ? {} : { constructorInvocationKind }),
      });
    }
  }

  // A cycle in resolved this(...) edges is a compile-time-invalid constructor delegation chain.
  // Downgrade every participating edge rather than presenting the cycle as a valid call path.
  const delegationEdges = new Map(edges
    .filter(edge => edge.resolution === 'resolved' && edge.constructorInvocationKind === 'this-delegation' && edge.targetId)
    .map(edge => [edge.sourceId, edge]));
  const inspected = new Set<string>();
  const cyclicEdges = new Set<JavaCallGraphEdge>();
  for (const start of delegationEdges.keys()) {
    if (inspected.has(start)) continue;
    const pathNodes: string[] = [];
    const pathEdges: JavaCallGraphEdge[] = [];
    const positions = new Map<string, number>();
    let current: string | undefined = start;
    while (current && delegationEdges.has(current) && !inspected.has(current)) {
      const cycleStart = positions.get(current);
      if (cycleStart !== undefined) {
        for (const edge of pathEdges.slice(cycleStart)) cyclicEdges.add(edge);
        break;
      }
      positions.set(current, pathNodes.length);
      pathNodes.push(current);
      const edge = delegationEdges.get(current)!;
      pathEdges.push(edge);
      current = edge.targetId ?? undefined;
    }
    for (const nodeId of pathNodes) inspected.add(nodeId);
  }
  for (const edge of cyclicEdges) {
    edge.candidateTargetId = edge.targetId;
    edge.targetId = null;
    edge.resolution = 'unresolved';
    edge.reason = 'cyclic-constructor-delegation';
  }

  return {
    nodes, edges,
    resolvedCount: edges.filter((edge) => edge.resolution === 'resolved').length,
    unresolvedCount: edges.filter((edge) => edge.resolution === 'unresolved').length,
    ambiguousCount: edges.filter((edge) => edge.resolution === 'ambiguous').length,
  };
}
