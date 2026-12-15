import type { JavaParserBackend, JavaSourceRange, JavaSyntaxNode } from './parser.js';

/** Structural subset of web-tree-sitter's Node API; kept dependency-free for Host injection. */
export interface TreeSitterJavaNode {
  readonly type: string;
  readonly text: string;
  readonly startIndex: number;
  readonly endIndex: number;
  readonly startPosition: { row: number; column: number };
  readonly endPosition: { row: number; column: number };
  readonly namedChildren: readonly (TreeSitterJavaNode | null)[];
  readonly hasError?: boolean;
  childForFieldName(name: string): TreeSitterJavaNode | null;
}

export interface TreeSitterJavaTree {
  readonly rootNode: TreeSitterJavaNode;
  /** Releases the native/WASM syntax tree after its nodes have been mapped. */
  delete?(): void;
}

export interface TreeSitterJavaParser {
  parse(source: string): TreeSitterJavaTree | null;
}

const TYPE_DECLARATIONS: Record<string, JavaSyntaxNode['kind']> = {
  class_declaration: 'classDeclaration',
  interface_declaration: 'interfaceDeclaration',
  enum_declaration: 'enumDeclaration',
  record_declaration: 'recordDeclaration',
  annotation_type_declaration: 'annotationDeclaration',
};

function createUtf8OffsetMap(source: string): Int32Array {
  const byteLength = new TextEncoder().encode(source).byteLength;
  const offsets = new Int32Array(byteLength + 1);
  offsets.fill(-1);
  // Empty source still has a valid byte boundary at offset zero.
  offsets[0] = 0;
  let byteOffset = 0;
  let utf16Offset = 0;
  for (const character of source) {
    offsets[byteOffset] = utf16Offset;
    const codePoint = character.codePointAt(0) ?? 0;
    byteOffset += codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
    utf16Offset += character.length;
    offsets[byteOffset] = utf16Offset;
  }
  return offsets;
}

function rangeOf(node: TreeSitterJavaNode, utf8Offsets: Int32Array): JavaSourceRange {
  const startOffset = utf8Offsets[node.startIndex];
  const endOffset = utf8Offsets[node.endIndex];
  if (startOffset === undefined || endOffset === undefined || startOffset < 0 || endOffset < 0) {
    throw new RangeError(`Tree-sitter ${node.type} range ${node.startIndex}-${node.endIndex} is not aligned to UTF-8 character boundaries (source bytes: ${utf8Offsets.length - 1})`);
  }
  return {
    // Tree-sitter indices are UTF-8 byte offsets; the analysis contract uses JS UTF-16 offsets.
    startOffset,
    endOffset,
    startLine: node.startPosition.row + 1,
    endLine: node.endPosition.row + 1,
  };
}

function namedChildrenOf(node: TreeSitterJavaNode): TreeSitterJavaNode[] {
  return node.namedChildren.filter((child): child is TreeSitterJavaNode => child !== null);
}

function field(node: TreeSitterJavaNode, name: string): TreeSitterJavaNode | null {
  return node.childForFieldName(name);
}

function textOf(node: TreeSitterJavaNode | null): string | undefined {
  const value = node?.text.trim();
  return value ? value : undefined;
}

function qualifiedImportName(node: TreeSitterJavaNode): { name: string; isStatic: boolean } {
  // The grammar has already identified this as an import declaration. Strip only
  // the declaration's lexical wrapper; the qualified name itself comes from CST text.
  let value = node.text.trim().replace(/^import\s+/, '').replace(/;\s*$/, '').trim();
  const isStatic = value.startsWith('static ');
  if (isStatic) value = value.slice('static '.length).trim();
  return { name: value, isStatic };
}

function packageName(node: TreeSitterJavaNode): string | undefined {
  const value = node.text.trim().replace(/^package\s+/, '').replace(/;\s*$/, '').trim();
  return value || undefined;
}

function typeNamesOf(clause: TreeSitterJavaNode | null): string[] {
  if (!clause) return [];
  const typeNodes = new Set(['type_identifier', 'scoped_type_identifier', 'generic_type', 'annotated_type']);
  const collect = (node: TreeSitterJavaNode): string[] => {
    if (typeNodes.has(node.type)) return [node.text.trim()].filter(Boolean);
    return namedChildrenOf(node).flatMap(collect);
  };
  return [...new Set(collect(clause))];
}

function superClassOf(node: TreeSitterJavaNode): string | undefined {
  const clause = field(node, 'superclass')
    ?? namedChildrenOf(node).find(child => child.type === 'superclass')
    ?? null;
  return typeNamesOf(clause)[0];
}

function interfacesOf(node: TreeSitterJavaNode): string[] {
  const clauses = [
    field(node, 'interfaces'),
    ...namedChildrenOf(node).filter(child =>
      child.type === 'super_interfaces' || child.type === 'extends_interfaces'),
  ].filter((item, index, all): item is TreeSitterJavaNode =>
    item !== null && all.indexOf(item) === index);
  return [...new Set(clauses.flatMap(typeNamesOf))];
}

function superTypesOf(node: TreeSitterJavaNode): string[] {
  const superClass = superClassOf(node);
  return [...new Set([...(superClass ? [superClass] : []), ...interfacesOf(node)])];
}

function modifiersOf(node: TreeSitterJavaNode): { modifiers: string[]; annotations: string[]; annotationSources: string[] } {
  const modifierNode = namedChildrenOf(node).find(child => child.type === 'modifiers');
  if (!modifierNode) return { modifiers: [], annotations: [], annotationSources: [] };
  const modifiers: string[] = [];
  const annotations: string[] = [];
  const annotationSources: string[] = [];
  for (const child of namedChildrenOf(modifierNode)) {
    if (child.type === 'annotation' || child.type === 'marker_annotation' || child.type === 'normal_annotation') {
      const annotationName = textOf(field(child, 'name')) ?? child.text.trim().replace(/^@/, '').split(/[ (]/, 1)[0];
      if (annotationName) annotations.push(annotationName);
      const annotationSource = child.text.trim();
      if (annotationSource) annotationSources.push(annotationSource);
    } else {
      const value = child.text.trim();
      if (value) modifiers.push(value);
    }
  }
  return { modifiers, annotations, annotationSources };
}

function parametersOf(node: TreeSitterJavaNode): { parameterTypes: string[]; parameterTypesComplete: boolean; parameterNames: string[]; parameterAnnotations: string[][]; isVarargs: boolean } {
  const parameters = field(node, 'parameters');
  if (!parameters) return { parameterTypes: [], parameterTypesComplete: false, parameterNames: [], parameterAnnotations: [], isVarargs: false };
  const parameterTypes: string[] = [];
  const parameterNames: string[] = [];
  const parameterAnnotations: string[][] = [];
  let isVarargs = false;
  let parameterTypesComplete = true;
  for (const parameter of namedChildrenOf(parameters)) {
    const type = field(parameter, 'type');
    let value = textOf(type);
    const name = textOf(field(parameter, 'name'));
    if (!value || !name) { parameterTypesComplete = false; continue; }
    parameterNames.push(name);
    const annotationNodes = namedChildrenOf(parameter).flatMap(child => child.type === 'modifiers'
      ? namedChildrenOf(child).filter(item => item.type === 'annotation' || item.type === 'marker_annotation' || item.type === 'normal_annotation')
      : (child.type === 'annotation' || child.type === 'marker_annotation' || child.type === 'normal_annotation') ? [child] : []);
    parameterAnnotations.push(annotationNodes.map(item => item.text.trim()).filter(Boolean));
    if (parameter.type === 'spread_parameter') {
      value = `${value}...`;
      isVarargs = true;
    }
    parameterTypes.push(value);
  }
  return { parameterTypes, parameterTypesComplete, parameterNames, parameterAnnotations, isVarargs };
}

function argumentExpressionsOf(node: TreeSitterJavaNode): TreeSitterJavaNode[] | undefined {
  const args = field(node, 'arguments');
  if (!args) return undefined;
  return namedChildrenOf(args).filter(child => child.type !== 'line_comment' && child.type !== 'block_comment');
}

function argumentCount(node: TreeSitterJavaNode): number | undefined {
  return argumentExpressionsOf(node)?.length;
}

function inferredArgumentType(node: TreeSitterJavaNode): string | null {
  const text = node.text.trim();
  switch (node.type) {
    case 'string_literal': return 'java.lang.String';
    case 'character_literal': return 'char';
    case 'true':
    case 'false':
    case 'boolean_literal': return 'boolean';
    case 'null_literal': return 'null';
    case 'decimal_integer_literal':
    case 'hex_integer_literal':
    case 'octal_integer_literal':
    case 'binary_integer_literal':
      return /[lL]$/.test(text) ? 'long' : 'int';
    case 'decimal_floating_point_literal':
    case 'hex_floating_point_literal':
      return /[fF]$/.test(text) ? 'float' : 'double';
    case 'object_creation_expression':
      return textOf(field(node, 'type')) ?? null;
    case 'cast_expression':
      return textOf(field(node, 'type')) ?? null;
    default:
      return null;
  }
}

function argumentTypes(node: TreeSitterJavaNode): (string | null)[] | undefined {
  return argumentExpressionsOf(node)?.map(inferredArgumentType);
}

function mapChildren(node: TreeSitterJavaNode, utf8Offsets: Int32Array): JavaSyntaxNode[] {
  const result: JavaSyntaxNode[] = [];
  for (const child of namedChildrenOf(node)) result.push(...mapNode(child, utf8Offsets));
  return result;
}

function mapNode(node: TreeSitterJavaNode, utf8Offsets: Int32Array): JavaSyntaxNode[] {
  const base = { range: rangeOf(node, utf8Offsets) };
  if (node.type === 'package_declaration') {
    const name = packageName(node);
    return name ? [{ ...base, kind: 'packageDeclaration', name }] : [];
  }
  if (node.type === 'import_declaration') {
    const imported = qualifiedImportName(node);
    return imported.name ? [{ ...base, kind: 'importDeclaration', name: imported.name, isStatic: imported.isStatic }] : [];
  }

  const declarationKind = TYPE_DECLARATIONS[node.type];
  if (declarationKind) {
    const name = textOf(field(node, 'name'));
    if (!name) return [{ ...base, kind: 'other', children: mapChildren(node, utf8Offsets) }];
    const flags = modifiersOf(node);
    const superClass = superClassOf(node);
    return [{
      ...base, kind: declarationKind, name, ...flags,
      ...(superClass === undefined ? {} : { superClass }),
      interfaces: interfacesOf(node), superTypes: superTypesOf(node),
      isStatic: flags.modifiers.includes('static'),
      isAbstract: flags.modifiers.includes('abstract'),
      children: mapChildren(node, utf8Offsets),
    }];
  }

  if (node.type === 'method_declaration' || node.type === 'constructor_declaration') {
    const name = textOf(field(node, 'name'));
    if (!name) return [{ ...base, kind: 'other', children: mapChildren(node, utf8Offsets) }];
    const flags = modifiersOf(node);
    const parameters = parametersOf(node);
    const returnType = textOf(field(node, 'type'));
    const bodyNode = field(node, 'body')
      ?? namedChildrenOf(node).find(child => child.type === 'block' || child.type === 'constructor_body')
      ?? null;
    return [{
      ...base,
      kind: node.type === 'method_declaration' ? 'methodDeclaration' : 'constructorDeclaration',
      name,
      ...(returnType === undefined ? {} : { type: returnType }),
      parameterTypes: parameters.parameterTypes,
      parameterTypesComplete: parameters.parameterTypesComplete,
      parameterNames: parameters.parameterNames,
      parameterAnnotations: parameters.parameterAnnotations,
      isVarargs: parameters.isVarargs,
      ...flags,
      isStatic: flags.modifiers.includes('static'),
      isAbstract: flags.modifiers.includes('abstract'),
      isDefault: flags.modifiers.includes('default'),
      children: bodyNode ? mapNode(bodyNode, utf8Offsets) : [],
    }];
  }

  if (node.type === 'field_declaration') {
    const declarators = namedChildrenOf(node).filter(child => child.type === 'variable_declarator');
    const declaredType = textOf(field(node, 'type'));
    const flags = modifiersOf(node);
    if (declarators.length === 0) {
      return [{ ...base, kind: 'other', syntaxType: node.type, syntaxText: node.text, children: mapChildren(node, utf8Offsets) }];
    }
    return declarators.map(declarator => ({
      range: rangeOf(declarator, utf8Offsets),
      kind: 'fieldDeclaration' as const,
      name: textOf(field(declarator, 'name')) ?? textOf(namedChildrenOf(declarator)[0] ?? null) ?? '',
      ...(declaredType === undefined ? {} : { type: declaredType }),
      ...flags,
      isStatic: flags.modifiers.includes('static'),
      children: mapChildren(declarator, utf8Offsets),
    })).filter(declaration => Boolean(declaration.name));
  }

  if (node.type === 'identifier') {
    return [{ ...base, kind: 'other', syntaxType: node.type, syntaxText: node.text, children: mapChildren(node, utf8Offsets) }];
  }

  if (node.type === 'field_access') {
    return [{ ...base, kind: 'other', syntaxType: node.type, syntaxText: node.text, children: mapChildren(node, utf8Offsets) }];
  }

  if (node.type === 'local_variable_declaration') {
    const declaredType = textOf(field(node, 'type'));
    const children = namedChildrenOf(node).flatMap(child => {
      const mapped = mapNode(child, utf8Offsets);
      if (child.type !== 'variable_declarator' || !declaredType) return mapped;
      return mapped.map(item => ({ ...item, type: declaredType }));
    });
    return [{ ...base, kind: 'other', children }];
  }

  if (node.type === 'variable_declarator' || node.type === 'assignment_expression' || node.type === 'return_statement') {
    return [{
      ...base,
      kind: 'other',
      syntaxType: node.type,
      syntaxText: node.text,
      children: mapChildren(node, utf8Offsets),
    }];
  }

  if (node.type === 'method_reference') {
    const receiver = textOf(field(node, 'object'));
    const target = textOf(field(node, 'name'))
      ?? namedChildrenOf(node).at(-1)?.text.trim();
    const isConstructor = target === 'new' || node.text.trim().endsWith('::new');
    return receiver && target ? [{
      ...base,
      kind: 'methodReference',
      receiver,
      name: isConstructor ? 'new' : target,
      referenceKind: isConstructor ? 'constructor' as const : 'method' as const,
    }] : [{ ...base, kind: 'other', syntaxType: 'method_reference', syntaxText: node.text, children: mapChildren(node, utf8Offsets) }];
  }

  if (node.type === 'constructor_body') {
    const statements = namedChildrenOf(node).filter(child => child.type !== 'line_comment' && child.type !== 'block_comment');
    const firstStatement = statements[0];
    const children = statements.flatMap(child => mapNode(child, utf8Offsets).map(mapped => {
      if (child.type !== 'explicit_constructor_invocation' || mapped.kind !== 'explicitConstructorInvocation') return mapped;
      return {
        ...mapped,
        constructorInvocationPosition: child === firstStatement ? 'first' as const : 'not-first' as const,
      };
    }));
    return [{ ...base, kind: 'other', syntaxType: node.type, syntaxText: node.text, children }];
  }

  if (node.type === 'explicit_constructor_invocation') {
    const constructor = textOf(field(node, 'constructor'));
    const args = field(node, 'arguments');
    const receiver = textOf(field(node, 'object')) ?? null;
    // Only accept grammar-labelled this/super targets; never infer from arbitrary text.
    if ((constructor === 'this' || constructor === 'super') && args) {
      const expressions = argumentExpressionsOf(node)?.map(item => item.text.trim());
      const hints = argumentTypes(node);
      const count = argumentCount(node);
      return [{
        ...base,
        kind: 'explicitConstructorInvocation',
        name: constructor,
        receiver,
        constructorInvocationKind: constructor === 'this' ? 'this-delegation' as const
          : receiver ? 'qualified-super-initialization' as const : 'super-initialization' as const,
        ...(count === undefined ? {} : { argumentCount: count }),
        ...(hints === undefined ? {} : { argumentTypes: hints }),
        ...(expressions === undefined ? {} : { argumentExpressions: expressions }),
        // Preserve nested calls inside constructor arguments (for example super(factory())).
        children: mapChildren(node, utf8Offsets),
      }];
    }
    return [{ ...base, kind: 'other', syntaxType: node.type, syntaxText: node.text, children: mapChildren(node, utf8Offsets) }];
  }

  if (node.type === 'method_invocation') {
    const nameNode = field(node, 'name');
    const name = textOf(nameNode);
    const count = argumentCount(node);
    const typeHints = argumentTypes(node);
    const argumentExpressions = argumentExpressionsOf(node)?.map(item => item.text.trim());
    return name ? [{
      ...base, kind: 'methodInvocation', name,
      ...(nameNode ? { nameRange: rangeOf(nameNode, utf8Offsets) } : {}),
      receiver: textOf(field(node, 'object')) ?? null,
      ...(count === undefined ? {} : { argumentCount: count }),
      ...(typeHints === undefined ? {} : { argumentTypes: typeHints }),
      ...(argumentExpressions === undefined ? {} : { argumentExpressions }),
      children: mapChildren(node, utf8Offsets),
    }] : [{ ...base, kind: 'other', children: mapChildren(node, utf8Offsets) }];
  }

  if (node.type === 'object_creation_expression') {
    const name = textOf(field(node, 'type'));
    const count = argumentCount(node);
    const typeHints = argumentTypes(node);
    const argumentExpressions = argumentExpressionsOf(node)?.map(item => item.text.trim());
    return name ? [{
      ...base, kind: 'objectCreationExpression', name,
      ...(field(node, 'type') ? { nameRange: rangeOf(field(node, 'type')!, utf8Offsets) } : {}),
      ...(count === undefined ? {} : { argumentCount: count }),
      ...(typeHints === undefined ? {} : { argumentTypes: typeHints }),
      ...(argumentExpressions === undefined ? {} : { argumentExpressions }),
      children: namedChildrenOf(node).flatMap(child => {
        if (child.type !== 'class_body') return mapNode(child, utf8Offsets);
        return [{ ...base, range: rangeOf(child, utf8Offsets), kind: 'other' as const,
          syntaxType: 'anonymous_class_body', children: mapChildren(child, utf8Offsets) }];
      }),
    }] : [{ ...base, kind: 'other', children: mapChildren(node, utf8Offsets) }];
  }

  if (node.type === 'annotation' || node.type === 'marker_annotation') {
    const name = textOf(field(node, 'name')) ?? node.text.trim().replace(/^@/, '').split(/[ (]/, 1)[0];
    return [{ ...base, kind: 'annotation', name: name ?? null, children: mapChildren(node, utf8Offsets) }];
  }

  return [{ ...base, kind: 'other', children: mapChildren(node, utf8Offsets) }];
}

/**
 * Creates a JavaParserBackend from a web-tree-sitter-compatible parser instance.
 * The caller owns parser initialization, WASM loading, and parser disposal.
 */
export function createTreeSitterJavaBackend(
  parser: TreeSitterJavaParser,
  grammarVersion = 'tree-sitter-java@0.23.5',
): JavaParserBackend {
  return {
    id: 'tree-sitter-java',
    grammarVersion,
    parse(source: string, _sourcePath: string): JavaSyntaxNode {
      const tree = parser.parse(source);
      if (!tree) throw new Error('Tree-sitter Java parser cancelled before producing a syntax tree');
      try {
        const root = tree.rootNode;
        if (root.type !== 'program') {
          throw new Error(`Unexpected Java grammar root node: ${root.type}`);
        }
        if (root.hasError) {
          throw new SyntaxError('Java source contains Tree-sitter syntax errors');
        }
        const utf8Offsets = createUtf8OffsetMap(source);
        return { kind: 'compilationUnit', range: rangeOf(root, utf8Offsets), children: mapChildren(root, utf8Offsets) };
      } finally {
        // The adapter returns its own immutable syntax model, not the WASM tree.
        // Release the tree on success and failure to avoid retaining parser memory.
        tree.delete?.();
      }
    },
  };
}
