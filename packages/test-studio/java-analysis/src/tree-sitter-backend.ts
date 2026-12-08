import type { JavaParserBackend, JavaSourceRange, JavaSyntaxNode } from './parser.js';

/** Structural subset of web-tree-sitter's Node API; kept dependency-free for Host injection. */
export interface TreeSitterJavaNode {
  readonly type: string;
  readonly text: string;
  readonly startIndex: number;
  readonly endIndex: number;
  readonly startPosition: { row: number; column: number };
  readonly endPosition: { row: number; column: number };
  readonly namedChildren: readonly TreeSitterJavaNode[];
  readonly hasError?: boolean;
  childForFieldName(name: string): TreeSitterJavaNode | null;
}

export interface TreeSitterJavaTree {
  readonly rootNode: TreeSitterJavaNode;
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

function rangeOf(node: TreeSitterJavaNode): JavaSourceRange {
  return {
    startOffset: node.startIndex,
    endOffset: node.endIndex,
    startLine: node.startPosition.row + 1,
    endLine: node.endPosition.row + 1,
  };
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

function modifiersOf(node: TreeSitterJavaNode): { modifiers: string[]; annotations: string[] } {
  const modifierNode = node.namedChildren.find(child => child.type === 'modifiers');
  if (!modifierNode) return { modifiers: [], annotations: [] };
  const modifiers: string[] = [];
  const annotations: string[] = [];
  for (const child of modifierNode.namedChildren) {
    if (child.type === 'annotation' || child.type === 'marker_annotation') {
      const annotationName = textOf(field(child, 'name')) ?? child.text.trim().replace(/^@/, '').split(/[ (]/, 1)[0];
      if (annotationName) annotations.push(annotationName);
    } else {
      const value = child.text.trim();
      if (value) modifiers.push(value);
    }
  }
  return { modifiers, annotations };
}

function parametersOf(node: TreeSitterJavaNode): { parameterTypes: string[]; isVarargs: boolean } {
  const parameters = field(node, 'parameters');
  if (!parameters) return { parameterTypes: [], isVarargs: false };
  const parameterTypes: string[] = [];
  let isVarargs = false;
  for (const parameter of parameters.namedChildren) {
    const type = field(parameter, 'type');
    let value = textOf(type);
    if (!value) continue;
    if (parameter.type === 'spread_parameter') {
      value = `${value}...`;
      isVarargs = true;
    }
    parameterTypes.push(value);
  }
  return { parameterTypes, isVarargs };
}

function argumentCount(node: TreeSitterJavaNode): number | undefined {
  return field(node, 'arguments')?.namedChildren.length;
}

function mapChildren(node: TreeSitterJavaNode): JavaSyntaxNode[] {
  const result: JavaSyntaxNode[] = [];
  for (const child of node.namedChildren) result.push(...mapNode(child));
  return result;
}

function mapNode(node: TreeSitterJavaNode): JavaSyntaxNode[] {
  const base = { range: rangeOf(node) };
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
    if (!name) return [{ ...base, kind: 'other', children: mapChildren(node) }];
    const flags = modifiersOf(node);
    return [{
      ...base, kind: declarationKind, name, ...flags,
      isStatic: flags.modifiers.includes('static'),
      isAbstract: flags.modifiers.includes('abstract'),
      children: mapChildren(node),
    }];
  }

  if (node.type === 'method_declaration' || node.type === 'constructor_declaration') {
    const name = textOf(field(node, 'name'));
    if (!name) return [{ ...base, kind: 'other', children: mapChildren(node) }];
    const flags = modifiersOf(node);
    const parameters = parametersOf(node);
    return [{
      ...base,
      kind: node.type === 'method_declaration' ? 'methodDeclaration' : 'constructorDeclaration',
      name,
      type: textOf(field(node, 'type')),
      parameterTypes: parameters.parameterTypes,
      isVarargs: parameters.isVarargs,
      ...flags,
      isStatic: flags.modifiers.includes('static'),
      isAbstract: flags.modifiers.includes('abstract'),
      isDefault: flags.modifiers.includes('default'),
      children: mapChildren(node),
    }];
  }

  if (node.type === 'field_declaration') {
    const declarators = node.namedChildren.filter(child => child.type === 'variable_declarator');
    const declaredType = textOf(field(node, 'type'));
    const flags = modifiersOf(node);
    if (declarators.length === 0) {
      return [{ ...base, kind: 'other', children: mapChildren(node) }];
    }
    return declarators.map(declarator => ({
      range: rangeOf(declarator),
      kind: 'fieldDeclaration',
      name: textOf(field(declarator, 'name')) ?? textOf(declarator.namedChildren[0] ?? null) ?? '',
      type: declaredType,
      ...flags,
      isStatic: flags.modifiers.includes('static'),
      children: mapChildren(declarator),
    })).filter(declaration => Boolean(declaration.name));
  }

  if (node.type === 'method_invocation') {
    const name = textOf(field(node, 'name'));
    return name ? [{
      ...base, kind: 'methodInvocation', name,
      receiver: textOf(field(node, 'object')) ?? null,
      argumentCount: argumentCount(node),
      children: mapChildren(node),
    }] : [{ ...base, kind: 'other', children: mapChildren(node) }];
  }

  if (node.type === 'object_creation_expression') {
    const name = textOf(field(node, 'type'));
    return name ? [{
      ...base, kind: 'objectCreationExpression', name,
      argumentCount: argumentCount(node),
      children: mapChildren(node),
    }] : [{ ...base, kind: 'other', children: mapChildren(node) }];
  }

  if (node.type === 'annotation' || node.type === 'marker_annotation') {
    const name = textOf(field(node, 'name')) ?? node.text.trim().replace(/^@/, '').split(/[ (]/, 1)[0];
    return [{ ...base, kind: 'annotation', name, children: mapChildren(node) }];
  }

  return [{ ...base, kind: 'other', children: mapChildren(node) }];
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
    parse(source: string): JavaSyntaxNode {
      const tree = parser.parse(source);
      if (!tree) throw new Error('Tree-sitter Java parser cancelled before producing a syntax tree');
      const root = tree.rootNode;
      if (root.type !== 'program') {
        throw new Error(`Unexpected Java grammar root node: ${root.type}`);
      }
      if (root.hasError) {
        throw new SyntaxError('Java source contains Tree-sitter syntax errors');
      }
      return { kind: 'compilationUnit', range: rangeOf(root), children: mapChildren(root) };
    },
  };
}
