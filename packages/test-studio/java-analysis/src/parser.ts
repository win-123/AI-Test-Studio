import type { JavaSourceFile } from './types.js';

export type JavaSyntaxKind =
  | 'compilationUnit' | 'packageDeclaration' | 'importDeclaration'
  | 'classDeclaration' | 'interfaceDeclaration' | 'enumDeclaration'
  | 'recordDeclaration' | 'annotationDeclaration' | 'methodDeclaration'
  | 'constructorDeclaration' | 'fieldDeclaration' | 'methodInvocation'
  | 'objectCreationExpression' | 'explicitConstructorInvocation' | 'methodReference' | 'annotation' | 'other';

export interface JavaSourceRange {
  /** UTF-16 offsets, matching JavaScript string indexing. */
  startOffset: number;
  endOffset: number;
  startLine: number;
  endLine: number;
}

export interface JavaSyntaxNode {
  kind: JavaSyntaxKind;
  name?: string | null;
  type?: string;
  parameterTypes?: string[];
  /** Whether the backend found and fully decoded the formal parameter list. */
  parameterTypesComplete?: boolean;
  parameterNames?: string[];
  parameterAnnotations?: string[][];
  modifiers?: string[];
  annotations?: string[];
  /** Original annotation expressions, including arguments, when exposed by the parser backend. */
  annotationSources?: string[];
  isStatic?: boolean;
  isAbstract?: boolean;
  isDefault?: boolean;
  isVarargs?: boolean;
  /** Direct superclass name, when this is a class declaration. */
  superClass?: string;
  /** Directly implemented/extended interface names. */
  interfaces?: string[];
  /** Backward-compatible flattened superclass/interface names. */
  superTypes?: string[];
  /** Method-reference target category; constructor references use the reserved name `new`. */
  referenceKind?: 'method' | 'constructor';
  /** Receiver expression text for method calls or method references, when present. */
  receiver?: string | null;
  /** Number of arguments, when the backend can determine it. */
  argumentCount?: number;
  /** Conservative compile-time type hints for arguments; null means unknown. */
  argumentTypes?: (string | null)[];
  /** Source expressions in call-argument order; these are syntax evidence, not evaluated values. */
  argumentExpressions?: string[];
  /** Exact identifier range for method/constructor names when exposed by the CST. */
  nameRange?: JavaSourceRange;
  /** Semantic category of an explicit this/super constructor invocation. */
  constructorInvocationKind?: 'this-delegation' | 'super-initialization' | 'qualified-super-initialization';
  /** Constructor-body placement evidence supplied by the concrete syntax tree. */
  constructorInvocationPosition?: 'first' | 'not-first';
  /** Original Tree-sitter node kind and source text for selected statement/expression nodes. */
  syntaxType?: string;
  syntaxText?: string;
  range: JavaSourceRange;
  children?: JavaSyntaxNode[];
}

export interface JavaParserBackend {
  readonly id: string;
  readonly grammarVersion: string;
  parse(source: string, sourcePath: string): JavaSyntaxNode;
}

export interface JavaImport {
  name: string;
  isStatic: boolean;
  isWildcard: boolean;
  range: JavaSourceRange;
}

export interface JavaDeclaration {
  id: string;
  kind: Exclude<JavaSyntaxKind, 'compilationUnit' | 'packageDeclaration' | 'importDeclaration' | 'methodInvocation' | 'objectCreationExpression' | 'explicitConstructorInvocation' | 'annotation' | 'other'>;
  name: string;
  ownerId: string | null;
  qualifiedName: string;
  signature: string | null;
  type: string | null;
  /** Parameter types in declaration order, preserving generic syntax from the parser. */
  parameterTypes?: string[];
  /** True only when the parser backend explicitly supplied parameter type metadata. */
  parameterTypesComplete: boolean;
  /** Parameter names from the concrete syntax tree; absent when grammar metadata is incomplete. */
  parameterNames?: string[];
  /** Annotation text attached to each parameter, aligned with parameterNames. */
  parameterAnnotations?: string[][];
  modifiers: string[];
  annotations: string[];
  /** Original annotation expressions, including arguments, when exposed by the parser backend. */
  annotationSources?: string[];
  isStatic: boolean;
  isAbstract: boolean;
  isDefault: boolean;
  isVarargs: boolean;
  superClass?: string;
  interfaces?: string[];
  /** @deprecated Prefer superClass and interfaces, which preserve the relation kind. */
  superTypes?: string[];
  range: JavaSourceRange;
}

export type JavaParseDiagnosticCode = 'PARSE_FAILED' | 'INVALID_SYNTAX_TREE' | 'NODE_LIMIT' | 'DEPTH_LIMIT';

export interface JavaParseDiagnostic {
  code: JavaParseDiagnosticCode;
  path: string;
  message: string;
  range?: JavaSourceRange;
}

export interface JavaCallSite {
  id: string;
  kind: 'methodInvocation' | 'objectCreationExpression' | 'explicitConstructorInvocation';
  callerDeclarationId: string | null;
  name: string;
  receiver: string | null;
  argumentCount: number | null;
  /** Literal/cast/constructor type hints; unknown expressions are represented by null. */
  argumentTypes?: (string | null)[];
  /** Source expressions in call-argument order; these are syntax evidence, not evaluated values. */
  argumentExpressions?: string[];
  /** Semantic category of an explicit this/super constructor invocation. */
  constructorInvocationKind?: 'this-delegation' | 'super-initialization' | 'qualified-super-initialization';
  /** Constructor-body placement evidence supplied by the concrete syntax tree. */
  constructorInvocationPosition?: 'first' | 'not-first';
  /** Exact identifier range for the invoked/constructed name when exposed by the CST. */
  nameRange?: JavaSourceRange;
  range: JavaSourceRange;
}

export interface JavaMethodReference {
  id: string;
  kind: 'method' | 'constructor';
  callerDeclarationId: string | null;
  receiver: string;
  name: string;
  range: JavaSourceRange;
}

export interface JavaDataFlowFact {
  id: string;
  declarationId: string | null;
  kind: 'variable-declaration' | 'assignment' | 'return' | 'field-access' | 'identifier-candidate';
  syntaxType: string;
  expression: string;
  declaredType?: string;
  range: JavaSourceRange;
}

export interface JavaParsedSource {
  path: string;
  parser: { id: string; grammarVersion: string };
  packageName: string | null;
  imports: JavaImport[];
  declarations: JavaDeclaration[];
  callSites: JavaCallSite[];
  /** Deferred method/constructor references; absent on legacy externally-created parse snapshots. */
  methodReferences?: JavaMethodReference[];
  dataFlowFacts?: JavaDataFlowFact[];
  diagnostics: JavaParseDiagnostic[];
}

export interface JavaParseOptions {
  maxNodes?: number;
  maxDepth?: number;
}

const DEFAULT_MAX_NODES = 250_000;
const DEFAULT_MAX_DEPTH = 256;
const TYPE_KINDS = new Set<JavaSyntaxKind>([
  'classDeclaration', 'interfaceDeclaration', 'enumDeclaration', 'recordDeclaration', 'annotationDeclaration',
]);
const DECLARATION_KINDS = new Set<JavaSyntaxKind>([
  ...TYPE_KINDS, 'methodDeclaration', 'constructorDeclaration', 'fieldDeclaration',
]);
const CALL_SITE_KINDS = new Set<JavaSyntaxKind>(['methodInvocation', 'objectCreationExpression', 'explicitConstructorInvocation']);

function isCallSiteKind(kind: JavaSyntaxKind): kind is JavaCallSite['kind'] {
  return CALL_SITE_KINDS.has(kind);
}

function validRange(range: JavaSourceRange | undefined, sourceLength: number): boolean {
  if (!range || typeof range !== 'object') return false;
  return Number.isSafeInteger(range.startOffset)
    && Number.isSafeInteger(range.endOffset)
    && range.startOffset >= 0
    && range.endOffset >= range.startOffset
    && range.endOffset <= sourceLength
    && Number.isSafeInteger(range.startLine)
    && Number.isSafeInteger(range.endLine)
    && range.startLine > 0
    && range.endLine >= range.startLine;
}

function declarationId(path: string, kind: JavaSyntaxKind, name: string, start: number, signature: string | null): string {
  return `${path}#${kind}:${name}:${signature ?? ''}:${start}`;
}

/** Normalize a real parser backend's syntax tree; this module never heuristically parses source text. */
export function parseJavaSource(
  source: JavaSourceFile,
  backend: JavaParserBackend,
  options: JavaParseOptions = {},
): JavaParsedSource {
  const maxNodes = options.maxNodes ?? DEFAULT_MAX_NODES;
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;
  for (const [name, value] of Object.entries({ maxNodes, maxDepth })) {
    if (!Number.isSafeInteger(value) || value <= 0) throw new RangeError(`${name} must be a positive safe integer`);
  }

  const result: JavaParsedSource = {
    path: source.path, parser: { id: backend.id, grammarVersion: backend.grammarVersion },
    packageName: null, imports: [], declarations: [], callSites: [], methodReferences: [], dataFlowFacts: [], diagnostics: [],
  };
  let root: JavaSyntaxNode;
  try {
    root = backend.parse(source.content, source.path);
  } catch (error) {
    result.diagnostics.push({
      code: 'PARSE_FAILED', path: source.path,
      message: error instanceof Error ? error.message : 'Java parser failed without an error message',
    });
    return result;
  }
  if (!root || root.kind !== 'compilationUnit' || !validRange(root.range, source.content.length)) {
    result.diagnostics.push({
      code: 'INVALID_SYNTAX_TREE', path: source.path,
      message: 'Parser backend must return a compilationUnit with a valid source range',
    });
    return result;
  }

  let visited = 0;
  let stopped = false;
  const visit = (node: JavaSyntaxNode, depth: number, ownerId: string | null, ownerName: string, callerId: string | null, parentRange: JavaSourceRange | null, suppressDeclarations = false): void => {
    if (stopped) return;
    visited += 1;
    if (visited > maxNodes) {
      result.diagnostics.push({ code: 'NODE_LIMIT', path: source.path, message: `Syntax tree exceeds the ${maxNodes} node limit` });
      stopped = true;
      return;
    }
    if (depth > maxDepth) {
      result.diagnostics.push({ code: 'DEPTH_LIMIT', path: source.path, message: `Syntax tree exceeds the ${maxDepth} level depth limit` });
      stopped = true;
      return;
    }
    const validStringArray = (value: unknown): boolean =>
      value === undefined || (Array.isArray(value) && value.every(item => typeof item === 'string'));
    const validOptionalStringArray = (value: unknown): boolean =>
      value === undefined || (Array.isArray(value) && value.every(item => typeof item === 'string'));
    const validOptionalString = (value: unknown): boolean =>
      value === undefined || value === null || typeof value === 'string';
    const validOptionalBoolean = (value: unknown): boolean =>
      value === undefined || typeof value === 'boolean';
    const validOptionalCount = (value: unknown): boolean =>
      value === undefined || (Number.isSafeInteger(value) && (value as number) >= 0);
    const validOptionalTypeHints = (value: unknown): boolean =>
      value === undefined || (Array.isArray(value) && value.every(item => item === null || typeof item === 'string'));
    if (!node || typeof node !== 'object' || !validRange(node.range, source.content.length)
      || (parentRange !== null && (node.range.startOffset < parentRange.startOffset || node.range.endOffset > parentRange.endOffset))
      || !['compilationUnit', 'packageDeclaration', 'importDeclaration', 'classDeclaration', 'interfaceDeclaration',
        'enumDeclaration', 'recordDeclaration', 'annotationDeclaration', 'methodDeclaration', 'constructorDeclaration',
        'fieldDeclaration', 'methodInvocation', 'objectCreationExpression', 'explicitConstructorInvocation', 'methodReference', 'annotation', 'other'].includes(node.kind)
      || !validOptionalString(node.name)
      || !validOptionalString(node.type)
      || !validOptionalString(node.receiver)
      || (node.referenceKind !== undefined && node.referenceKind !== 'method' && node.referenceKind !== 'constructor')
      || !validOptionalCount(node.argumentCount)
      || !validOptionalTypeHints(node.argumentTypes)
      || !validOptionalStringArray(node.argumentExpressions)
      || (node.constructorInvocationPosition !== undefined && node.constructorInvocationPosition !== 'first' && node.constructorInvocationPosition !== 'not-first')
      || (node.constructorInvocationKind !== undefined && !['this-delegation', 'super-initialization', 'qualified-super-initialization'].includes(node.constructorInvocationKind))
      || !validStringArray(node.parameterTypes)
      || !validOptionalBoolean(node.parameterTypesComplete)
      || !validStringArray(node.parameterNames)
      || (node.parameterAnnotations !== undefined && (!Array.isArray(node.parameterAnnotations) || node.parameterAnnotations.some(items => !validStringArray(items))))
      || (node.parameterNames !== undefined && node.parameterTypes !== undefined && node.parameterNames.length !== node.parameterTypes.length)
      || (node.parameterAnnotations !== undefined && node.parameterTypes !== undefined && node.parameterAnnotations.length !== node.parameterTypes.length)
      || !validStringArray(node.modifiers)
      || !validStringArray(node.annotations)
      || !validStringArray(node.annotationSources)
      || !validStringArray(node.superTypes)
      || !validOptionalString(node.superClass)
      || !validStringArray(node.interfaces)
      || !validOptionalBoolean(node.isStatic)
      || !validOptionalBoolean(node.isAbstract)
      || !validOptionalBoolean(node.isDefault)
      || !validOptionalBoolean(node.isVarargs)
      || (node.children !== undefined && !Array.isArray(node.children))) {
      result.diagnostics.push({
        code: 'INVALID_SYNTAX_TREE', path: source.path,
        message: `Parser backend returned invalid ${String(node?.kind ?? 'unknown')} node (range ${String(node?.range?.startOffset ?? '?')}-${String(node?.range?.endOffset ?? '?')}; parent ${parentRange ? `${parentRange.startOffset}-${parentRange.endOffset}` : 'root'})`,
      });
      stopped = true;
      return;
    }

    if (node.kind === 'packageDeclaration' && node.name) {
      if (result.packageName === null) result.packageName = node.name;
      else result.diagnostics.push({ code: 'INVALID_SYNTAX_TREE', path: source.path, message: 'Multiple package declarations were returned' });
    } else if (node.kind === 'importDeclaration' && node.name) {
      result.imports.push({ name: node.name, isStatic: node.isStatic === true, isWildcard: node.name.endsWith('.*'), range: node.range });
    }

    let nextOwnerId = ownerId;
    let nextOwnerName = ownerName;
    let nextCallerId = callerId;
    if (DECLARATION_KINDS.has(node.kind) && !suppressDeclarations) {
      if (!node.name) {
        result.diagnostics.push({ code: 'INVALID_SYNTAX_TREE', path: source.path, message: `Declaration node ${node.kind} has no name`, range: node.range });
        stopped = true;
        return;
      }
      const signature = node.kind === 'methodDeclaration' || node.kind === 'constructorDeclaration'
        ? `${node.name}(${(node.parameterTypes ?? []).join(',')})` : null;
      const qualifiedName = ownerName ? `${ownerName}.${node.name}` : (result.packageName ? `${result.packageName}.${node.name}` : node.name);
      const id = declarationId(source.path, node.kind, node.name, node.range.startOffset, signature);
      result.declarations.push({
        id, kind: node.kind as JavaDeclaration['kind'], name: node.name, ownerId,
        qualifiedName, signature, type: node.type ?? null,
        parameterTypes: [...(node.parameterTypes ?? [])],
        parameterTypesComplete: node.parameterTypesComplete ?? node.parameterTypes !== undefined,
        parameterNames: [...(node.parameterNames ?? [])],
        ...(node.parameterAnnotations === undefined ? {} : { parameterAnnotations: node.parameterAnnotations.map(items => [...items]) }),
        modifiers: [...(node.modifiers ?? [])].sort(), annotations: [...(node.annotations ?? [])].sort(),
        ...(node.annotationSources === undefined ? {} : { annotationSources: [...node.annotationSources] }),
        isStatic: node.isStatic === true, isAbstract: node.isAbstract === true,
        isDefault: node.isDefault === true, isVarargs: node.isVarargs === true,
        ...(node.superClass === undefined ? {} : { superClass: node.superClass }),
        ...(node.interfaces === undefined ? {} : { interfaces: [...node.interfaces] }),
        superTypes: [...(node.superTypes ?? [...(node.superClass ? [node.superClass] : []), ...(node.interfaces ?? [])])], range: node.range,
      });
      if (TYPE_KINDS.has(node.kind)) {
        nextOwnerId = id;
        nextOwnerName = qualifiedName;
      }
      if (node.kind === 'methodDeclaration' || node.kind === 'constructorDeclaration') nextCallerId = id;
    }
    if (node.kind === 'other' && node.syntaxType && node.syntaxText !== undefined && callerId) {
      const factKind = node.syntaxType === 'variable_declarator' ? 'variable-declaration'
        : node.syntaxType === 'assignment_expression' ? 'assignment'
        : node.syntaxType === 'return_statement' ? 'return'
        : node.syntaxType === 'field_access' ? 'field-access'
        : node.syntaxType === 'identifier' ? 'identifier-candidate' : null;
      if (factKind) (result.dataFlowFacts ??= []).push({
        id: `${source.path}#data-flow:${node.syntaxType}:${node.range.startOffset}`,
        declarationId: callerId, kind: factKind, syntaxType: node.syntaxType,
        expression: node.syntaxText,
        ...(node.type === undefined ? {} : { declaredType: node.type }),
        range: node.range,
      });
    }

    if (node.kind === 'methodReference') {
      if (!node.name || !node.receiver || (node.referenceKind !== 'method' && node.referenceKind !== 'constructor')) {
        result.diagnostics.push({ code: 'INVALID_SYNTAX_TREE', path: source.path, message: 'Method-reference node must include a receiver, target name, and reference kind', range: node.range });
        stopped = true;
        return;
      }
      result.methodReferences?.push({
        id: `${source.path}#methodReference:${node.name}:${node.range.startOffset}`,
        kind: node.referenceKind,
        callerDeclarationId: callerId,
        receiver: node.receiver,
        name: node.name,
        range: node.range,
      });
    }
    if (isCallSiteKind(node.kind)) {
      if (!node.name) {
        result.diagnostics.push({ code: 'INVALID_SYNTAX_TREE', path: source.path, message: `Call-site node ${node.kind} has no name`, range: node.range });
        stopped = true;
        return;
      }
      result.callSites.push({
        id: `${source.path}#${node.kind}:${node.name}:${node.range.startOffset}`,
        kind: node.kind,
        callerDeclarationId: callerId,
        name: node.name,
        receiver: node.receiver ?? null,
        argumentCount: node.argumentCount ?? null,
        ...(node.argumentTypes === undefined ? {} : { argumentTypes: [...node.argumentTypes] }),
        ...(node.argumentExpressions === undefined ? {} : { argumentExpressions: [...node.argumentExpressions] }),
        ...(node.constructorInvocationKind === undefined ? {} : { constructorInvocationKind: node.constructorInvocationKind }),
        ...(node.constructorInvocationPosition === undefined ? {} : { constructorInvocationPosition: node.constructorInvocationPosition }),
        ...(node.nameRange === undefined ? {} : { nameRange: node.nameRange }),
        range: node.range,
      });
    }
    const anonymousBody = node.kind === 'other' && node.syntaxType === 'anonymous_class_body';
    for (const child of node.children ?? []) visit(child, depth + 1,
      anonymousBody ? null : nextOwnerId, anonymousBody ? '' : nextOwnerName,
      anonymousBody ? null : nextCallerId, node.range, suppressDeclarations || anonymousBody);
  };
  visit(root, 0, null, '', null, null);
  return result;
}
