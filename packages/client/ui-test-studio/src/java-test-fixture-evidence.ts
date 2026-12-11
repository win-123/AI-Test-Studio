import type { JavaParsedSource, JavaDeclaration } from '../../../test-studio/java-analysis/src/parser.js';
import type { JavaConstructorFixtureEvidence, JavaInjectionFixtureEvidence } from './java-test-codegen.js';

function hasInjectionAnnotation(annotations: string[]): boolean {
  return annotations.some(annotation => /(?:^|[.@])(?:Autowired|Inject|Resource)(?:$|\s|\()/i.test(annotation));
}

function qualifierAnnotation(annotations: string[]): string | undefined {
  const values = annotations.flatMap(annotation => {
    const match = annotation.match(/@?(?:[A-Za-z_$][\w$]*\.)*(?:Qualifier|Named)\s*\(\s*["']([^"']+)["']\s*\)/);
    return match ? [match[1]!] : [];
  });
  return values.length === 1 && /^[A-Za-z0-9_.:-]{1,128}$/.test(values[0]!) ? values[0] : undefined;
}

function splitJavaParameterTypes(value: string): string[] | null {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index]!;
    if (char === '<') depth += 1;
    else if (char === '>') { depth -= 1; if (depth < 0) return null; }
    else if (char === ',' && depth === 0) { parts.push(value.slice(start, index).trim()); start = index + 1; }
  }
  if (depth !== 0) return null;
  const tail = value.slice(start).trim();
  if (tail) parts.push(tail);
  return parts.every(Boolean) ? parts : value.trim() === '' ? [] : null;
}

function eraseGenericArguments(value: string): string | null {
  let depth = 0;
  let output = '';
  for (const char of value) {
    if (char === '<') { if (depth === 0) output = output.trimEnd(); depth += 1; }
    else if (char === '>') { depth -= 1; if (depth < 0) return null; }
    else if (depth === 0) output += char;
  }
  return depth === 0 ? output.trim() : null;
}

function isJavaTypeDeclaration(declaration: JavaDeclaration): boolean {
  return ['classDeclaration', 'interfaceDeclaration', 'enumDeclaration', 'recordDeclaration'].includes(declaration.kind);
}

function resolveJavaType(type: string, parsed: JavaParsedSource, owner: JavaDeclaration, parsedSources: JavaParsedSource[]): string | null {
  const normalized = type.replace(/\s+/g, '');
  const varargs = normalized.endsWith('...');
  let value = varargs ? normalized.slice(0, -3) + '[]' : normalized;
  let dimensions = 0;
  while (value.endsWith('[]')) { dimensions += 1; value = value.slice(0, -2); }
  if (value.includes('?') || value.includes('&') || value.includes('|')) return null;
  const raw = eraseGenericArguments(value);
  if (!raw || raw.includes('<') || raw.includes('>')) return null;
  const primitives = new Set(['boolean', 'byte', 'char', 'short', 'int', 'long', 'float', 'double']);
  if (primitives.has(raw)) return raw + '[]'.repeat(dimensions);
  if (!/^[A-Za-z_$][A-Za-z0-9_$.]*$/.test(raw)) return null;
  if (raw.includes('.')) return raw + '[]'.repeat(dimensions);

  const explicitImports = parsed.imports.filter(item => !item.isStatic && !item.isWildcard
    && item.name.split('.').at(-1) === raw).map(item => item.name);
  const nested = parsed.declarations.filter(item => isJavaTypeDeclaration(item)
    && item.name === raw && (item.ownerId === owner.id || item.qualifiedName.startsWith(owner.qualifiedName + '.')))
    .map(item => item.qualifiedName);
  const javaLang = new Set([
    'Object', 'String', 'Boolean', 'Byte', 'Character', 'Short', 'Integer', 'Long',
    'Float', 'Double', 'Number', 'Void', 'Class', 'Enum', 'Record', 'Throwable',
    'Exception', 'RuntimeException', 'Iterable', 'Comparable', 'CharSequence',
    'StringBuilder', 'StringBuffer', 'Math', 'System', 'Thread',
  ]);
  const wildcardPackages = parsed.imports.filter(item => !item.isStatic && item.isWildcard).map(item => item.name.slice(0, -2));
  if (nested.length > 1 || explicitImports.length > 1) return null;
  let resolved = nested[0] ?? explicitImports[0];
  if (!resolved && javaLang.has(raw)) resolved = 'java.lang.' + raw;
  if (!resolved && wildcardPackages.length === 1) resolved = wildcardPackages[0] + '.' + raw;
  if (!resolved && wildcardPackages.length > 1) return null;
  if (!resolved) {
    const samePackage = parsedSources.flatMap(source => source.diagnostics.length > 0 ? [] : source.declarations
      .filter(item => isJavaTypeDeclaration(item) && item.name === raw
        && (source.packageName ? source.packageName + '.' + raw : raw) === item.qualifiedName)
      .map(item => item.qualifiedName));
    if (samePackage.length !== 1) return null;
    resolved = samePackage[0];
  }
  return resolved + '[]'.repeat(dimensions);
}

function javaTypeDescriptor(type: string, parsedSources: JavaParsedSource[] = []): string | null {
  const primitives: Record<string, string> = {
    boolean: 'Z', byte: 'B', char: 'C', short: 'S', int: 'I',
    long: 'J', float: 'F', double: 'D',
  };
  let base = type;
  let dimensions = 0;
  while (base.endsWith('[]')) { dimensions += 1; base = base.slice(0, -2); }
  const primitive = primitives[base];
  if (!primitive && !/^[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)*$/.test(base)) return null;
  if (primitive) return '['.repeat(dimensions) + primitive;
  let binaryName = base;
  const nested = parsedSources.flatMap(source => source.diagnostics.length > 0 ? [] : source.declarations
    .filter(item => isJavaTypeDeclaration(item) && item.qualifiedName === base && item.ownerId !== null)
    .map(item => ({ source, declaration: item })));
  if (nested.length === 1) {
    const { source, declaration } = nested[0]!;
    const parent = source.declarations.find(item => item.id === declaration.ownerId && isJavaTypeDeclaration(item));
    if (parent && base.startsWith(parent.qualifiedName + '.')) {
      binaryName = parent.qualifiedName.replaceAll('.', '/') + '
}

function isAccessibleFromSamePackage(declaration: JavaDeclaration): boolean {
  return !declaration.modifiers.includes('private');
}

function parseSingleParameter(signature: string | null): string | null {
  if (!signature) return null;
  const open = signature.indexOf('(');
  const close = signature.lastIndexOf(')');
  if (open < 1 || close !== signature.length - 1) return null;
  const raw = signature.slice(open + 1, close).trim();
  if (!raw || raw.includes(',')) return null;
  return raw;
}

/**
 * Extracts only explicit DI evidence from parser declarations. It never guesses
 * private-field access, constructor parameter names, or unresolved Java types.
 */
export function extractJavaInjectionFixtureEvidence(
  recommendationId: string,
  parsedSources: JavaParsedSource[],
  targetClass: string,
): JavaInjectionFixtureEvidence[] {
  if (!recommendationId || !targetClass || !Array.isArray(parsedSources)) return [];
  const matches: Array<{ parsed: JavaParsedSource; owner: JavaDeclaration }> = [];
  for (const parsed of parsedSources) {
    if (parsed.diagnostics.length > 0) continue;
    for (const declaration of parsed.declarations) {
      if (declaration.kind === 'classDeclaration' && declaration.qualifiedName === targetClass) {
        matches.push({ parsed, owner: declaration });
      }
    }
  }
  if (matches.length !== 1) return [];
  const { parsed, owner } = matches[0]!;
  const members = parsed.declarations.filter(declaration => declaration.ownerId === owner.id);
  if (owner.modifiers.includes('abstract')) return [];
  const constructors = members.filter(item => item.kind === 'constructorDeclaration' && item.name === owner.name);
  const explicitNoArg = constructors.filter(item => item.signature === `${owner.name}()`);
  if (constructors.length > 0 && explicitNoArg.length !== 1) return [];
  const hasNoArg = explicitNoArg.length === 1 || constructors.length === 0;
  if (!hasNoArg) return [];

  const injectionPoints: JavaInjectionFixtureEvidence['injectionPoints'] = [];
  for (const field of members.filter(item => item.kind === 'fieldDeclaration' && hasInjectionAnnotation(item.annotations))) {
    if (!field.type || !isAccessibleFromSamePackage(field)) continue;
    const descriptor = javaTypeDescriptor(field.type, [parsed]);
    if (!descriptor || descriptor.startsWith('[') || /^[ZBCSIJFD]$/.test(descriptor)) continue;
    injectionPoints.push({
      kind: 'field', name: field.name, javaType: field.type,
      accessible: true, mockable: true,
    });
  }
  for (const method of members.filter(item => item.kind === 'methodDeclaration' && hasInjectionAnnotation(item.annotations))) {
    if (!method.type || method.type !== 'void' || !isAccessibleFromSamePackage(method)) continue;
    const parameterType = parseSingleParameter(method.signature);
    if (!parameterType) continue;
    const descriptor = javaTypeDescriptor(parameterType, [parsed]);
    if (!descriptor || /^[ZBCSIJFD]$/.test(descriptor)) continue;
    injectionPoints.push({
      kind: 'setter', name: method.name, javaType: parameterType,
      accessible: true, mockable: true,
      setterDescriptor: `(${descriptor})V`,
    });
  }
  if (injectionPoints.length === 0) return [];
  return [{
    recommendationId, targetClass, verified: true,
    noArgConstructorDescriptor: '()V', injectionPoints,
  }];
}

function constructorParameterType(type: string, isVarargs: boolean): string | null {
  const normalized = type.replace(/\s+/g, '');
  const value = isVarargs && normalized.endsWith('...') ? normalized.slice(0, -3) + '[]' : normalized;
  if (value.includes('?') || value.includes('&')) return null;
  if (!eraseGenericArguments(value)) return null;
  return value;
}

/** Builds constructor evidence only when parser parameter names and types are complete. */
export function extractJavaConstructorFixtureEvidence(
  recommendationId: string,
  parsedSources: JavaParsedSource[],
  targetClass: string,
): JavaConstructorFixtureEvidence[] {
  if (!recommendationId || !targetClass || !Array.isArray(parsedSources)) return [];
  const matches = parsedSources.flatMap(parsed => parsed.diagnostics.length > 0 ? [] : parsed.declarations
    .filter(item => item.kind === 'classDeclaration' && item.qualifiedName === targetClass)
    .map(owner => ({ parsed, owner })));
  if (matches.length !== 1) return [];
  const { parsed, owner } = matches[0]!;
  if (owner.modifiers.includes('abstract')) return [];
  const constructors = parsed.declarations.filter(item =>
    item.ownerId === owner.id && item.kind === 'constructorDeclaration' && item.name === owner.name);
  if (constructors.length === 0) return [];
  const candidates = constructors.flatMap(constructor => {
    const names = constructor.parameterNames;
    const rawParameters = constructor.signature?.slice(constructor.name.length + 1, -1);
    const types = rawParameters === undefined ? [] : splitJavaParameterTypes(rawParameters);
    if (!types) return [];
    if (!names || names.length !== types.length || names.some(name => !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name))) return [];
    if (constructor.parameterAnnotations !== undefined && constructor.parameterAnnotations.length !== types.length) return [];
    const parameters = types.map((type, index) => {
      const normalizedType = constructorParameterType(type, constructor.isVarargs && index === types.length - 1);
      const javaType = normalizedType ? resolveJavaType(normalizedType, parsed, owner, parsedSources) : null;
      const annotations = constructor.parameterAnnotations?.[index] ?? [];
      const dependency = hasInjectionAnnotation(annotations);
      const qualifier = qualifierAnnotation(annotations);
      const descriptor = javaType ? javaTypeDescriptor(javaType, parsedSources) : null;
      const mockable = Boolean(descriptor && !descriptor.startsWith('[') && !/^[ZBCSIJFD]$/.test(descriptor));
      return javaType ? {
        name: names[index]!, javaType,
        role: dependency && mockable ? 'dependency' as const : 'value' as const,
        ...(dependency && mockable ? { mockable: true } : {}),
        ...(dependency && mockable && qualifier ? { qualifier } : {}),
      } : null;
    });
    if (parameters.some(item => item === null)) return [];
    const qualifiedDependencies = parameters.filter(item => item?.role === 'dependency' && item.qualifier);
    if (qualifiedDependencies.some((item, index) => qualifiedDependencies.findIndex(other => other!.qualifier === item!.qualifier && other!.javaType === item!.javaType) !== index)) return [];
    const descriptor = `(${parameters.map(item => {
      const value = javaTypeDescriptor(item!.javaType, parsedSources);
      return value ?? '';
    }).join('')})V`;
    return [{ recommendationId, targetClass, verified: true, descriptor, parameters: parameters as Array<{name:string;javaType:string;role:'dependency'|'value';mockable?:boolean;qualifier?:string}> }];
  });
  return candidates.length === 1 ? candidates : [];
}
 + base.slice(parent.qualifiedName.length + 1).replaceAll('.', '
}

function isAccessibleFromSamePackage(declaration: JavaDeclaration): boolean {
  return !declaration.modifiers.includes('private');
}

function parseSingleParameter(signature: string | null): string | null {
  if (!signature) return null;
  const open = signature.indexOf('(');
  const close = signature.lastIndexOf(')');
  if (open < 1 || close !== signature.length - 1) return null;
  const raw = signature.slice(open + 1, close).trim();
  if (!raw || raw.includes(',')) return null;
  return raw;
}

/**
 * Extracts only explicit DI evidence from parser declarations. It never guesses
 * private-field access, constructor parameter names, or unresolved Java types.
 */
export function extractJavaInjectionFixtureEvidence(
  recommendationId: string,
  parsedSources: JavaParsedSource[],
  targetClass: string,
): JavaInjectionFixtureEvidence[] {
  if (!recommendationId || !targetClass || !Array.isArray(parsedSources)) return [];
  const matches: Array<{ parsed: JavaParsedSource; owner: JavaDeclaration }> = [];
  for (const parsed of parsedSources) {
    if (parsed.diagnostics.length > 0) continue;
    for (const declaration of parsed.declarations) {
      if (declaration.kind === 'classDeclaration' && declaration.qualifiedName === targetClass) {
        matches.push({ parsed, owner: declaration });
      }
    }
  }
  if (matches.length !== 1) return [];
  const { parsed, owner } = matches[0]!;
  const members = parsed.declarations.filter(declaration => declaration.ownerId === owner.id);
  if (owner.modifiers.includes('abstract')) return [];
  const constructors = members.filter(item => item.kind === 'constructorDeclaration' && item.name === owner.name);
  const explicitNoArg = constructors.filter(item => item.signature === `${owner.name}()`);
  if (constructors.length > 0 && explicitNoArg.length !== 1) return [];
  const hasNoArg = explicitNoArg.length === 1 || constructors.length === 0;
  if (!hasNoArg) return [];

  const injectionPoints: JavaInjectionFixtureEvidence['injectionPoints'] = [];
  for (const field of members.filter(item => item.kind === 'fieldDeclaration' && hasInjectionAnnotation(item.annotations))) {
    if (!field.type || !isAccessibleFromSamePackage(field)) continue;
    const descriptor = javaTypeDescriptor(field.type);
    if (!descriptor || descriptor.startsWith('[') || /^[ZBCSIJFD]$/.test(descriptor)) continue;
    injectionPoints.push({
      kind: 'field', name: field.name, javaType: field.type,
      accessible: true, mockable: true,
    });
  }
  for (const method of members.filter(item => item.kind === 'methodDeclaration' && hasInjectionAnnotation(item.annotations))) {
    if (!method.type || method.type !== 'void' || !isAccessibleFromSamePackage(method)) continue;
    const parameterType = parseSingleParameter(method.signature);
    if (!parameterType) continue;
    const descriptor = javaTypeDescriptor(parameterType);
    if (!descriptor || /^[ZBCSIJFD]$/.test(descriptor)) continue;
    injectionPoints.push({
      kind: 'setter', name: method.name, javaType: parameterType,
      accessible: true, mockable: true,
      setterDescriptor: `(${descriptor})V`,
    });
  }
  if (injectionPoints.length === 0) return [];
  return [{
    recommendationId, targetClass, verified: true,
    noArgConstructorDescriptor: '()V', injectionPoints,
  }];
}

function constructorParameterType(type: string, isVarargs: boolean): string | null {
  const normalized = type.replace(/\s+/g, '');
  const value = isVarargs && normalized.endsWith('...') ? normalized.slice(0, -3) + '[]' : normalized;
  if (value.includes('?') || value.includes('&')) return null;
  if (!eraseGenericArguments(value)) return null;
  return value;
}

/** Builds constructor evidence only when parser parameter names and types are complete. */
export function extractJavaConstructorFixtureEvidence(
  recommendationId: string,
  parsedSources: JavaParsedSource[],
  targetClass: string,
): JavaConstructorFixtureEvidence[] {
  if (!recommendationId || !targetClass || !Array.isArray(parsedSources)) return [];
  const matches = parsedSources.flatMap(parsed => parsed.diagnostics.length > 0 ? [] : parsed.declarations
    .filter(item => item.kind === 'classDeclaration' && item.qualifiedName === targetClass)
    .map(owner => ({ parsed, owner })));
  if (matches.length !== 1) return [];
  const { parsed, owner } = matches[0]!;
  if (owner.modifiers.includes('abstract')) return [];
  const constructors = parsed.declarations.filter(item =>
    item.ownerId === owner.id && item.kind === 'constructorDeclaration' && item.name === owner.name);
  if (constructors.length === 0) return [];
  const candidates = constructors.flatMap(constructor => {
    const names = constructor.parameterNames;
    const rawParameters = constructor.signature?.slice(constructor.name.length + 1, -1);
    const types = rawParameters === undefined ? [] : splitJavaParameterTypes(rawParameters);
    if (!types) return [];
    if (!names || names.length !== types.length || names.some(name => !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name))) return [];
    if (constructor.parameterAnnotations !== undefined && constructor.parameterAnnotations.length !== types.length) return [];
    const parameters = types.map((type, index) => {
      const normalizedType = constructorParameterType(type, constructor.isVarargs && index === types.length - 1);
      const javaType = normalizedType ? resolveJavaType(normalizedType, parsed, owner) : null;
      const annotations = constructor.parameterAnnotations?.[index] ?? [];
      const dependency = hasInjectionAnnotation(annotations);
      const qualifier = qualifierAnnotation(annotations);
      const descriptor = javaType ? javaTypeDescriptor(javaType, parsed) : null;
      const mockable = Boolean(descriptor && !descriptor.startsWith('[') && !/^[ZBCSIJFD]$/.test(descriptor));
      return javaType ? {
        name: names[index]!, javaType,
        role: dependency && mockable ? 'dependency' as const : 'value' as const,
        ...(dependency && mockable ? { mockable: true } : {}),
        ...(dependency && mockable && qualifier ? { qualifier } : {}),
      } : null;
    });
    if (parameters.some(item => item === null)) return [];
    const qualifiedDependencies = parameters.filter(item => item?.role === 'dependency' && item.qualifier);
    if (qualifiedDependencies.some((item, index) => qualifiedDependencies.findIndex(other => other!.qualifier === item!.qualifier && other!.javaType === item!.javaType) !== index)) return [];
    const descriptor = `(${parameters.map(item => {
      const value = javaTypeDescriptor(item!.javaType);
      return value ?? '';
    }).join('')})V`;
    return [{ recommendationId, targetClass, verified: true, descriptor, parameters: parameters as Array<{name:string;javaType:string;role:'dependency'|'value';mockable?:boolean;qualifier?:string}> }];
  });
  return candidates.length === 1 ? candidates : [];
}
);
    }
  }
  return '['.repeat(dimensions) + 'L' + binaryName.replaceAll('.', '/') + ';';
}

function isAccessibleFromSamePackage(declaration: JavaDeclaration): boolean {
  return !declaration.modifiers.includes('private');
}

function parseSingleParameter(signature: string | null): string | null {
  if (!signature) return null;
  const open = signature.indexOf('(');
  const close = signature.lastIndexOf(')');
  if (open < 1 || close !== signature.length - 1) return null;
  const raw = signature.slice(open + 1, close).trim();
  if (!raw || raw.includes(',')) return null;
  return raw;
}

/**
 * Extracts only explicit DI evidence from parser declarations. It never guesses
 * private-field access, constructor parameter names, or unresolved Java types.
 */
export function extractJavaInjectionFixtureEvidence(
  recommendationId: string,
  parsedSources: JavaParsedSource[],
  targetClass: string,
): JavaInjectionFixtureEvidence[] {
  if (!recommendationId || !targetClass || !Array.isArray(parsedSources)) return [];
  const matches: Array<{ parsed: JavaParsedSource; owner: JavaDeclaration }> = [];
  for (const parsed of parsedSources) {
    if (parsed.diagnostics.length > 0) continue;
    for (const declaration of parsed.declarations) {
      if (declaration.kind === 'classDeclaration' && declaration.qualifiedName === targetClass) {
        matches.push({ parsed, owner: declaration });
      }
    }
  }
  if (matches.length !== 1) return [];
  const { parsed, owner } = matches[0]!;
  const members = parsed.declarations.filter(declaration => declaration.ownerId === owner.id);
  if (owner.modifiers.includes('abstract')) return [];
  const constructors = members.filter(item => item.kind === 'constructorDeclaration' && item.name === owner.name);
  const explicitNoArg = constructors.filter(item => item.signature === `${owner.name}()`);
  if (constructors.length > 0 && explicitNoArg.length !== 1) return [];
  const hasNoArg = explicitNoArg.length === 1 || constructors.length === 0;
  if (!hasNoArg) return [];

  const injectionPoints: JavaInjectionFixtureEvidence['injectionPoints'] = [];
  for (const field of members.filter(item => item.kind === 'fieldDeclaration' && hasInjectionAnnotation(item.annotations))) {
    if (!field.type || !isAccessibleFromSamePackage(field)) continue;
    const descriptor = javaTypeDescriptor(field.type);
    if (!descriptor || descriptor.startsWith('[') || /^[ZBCSIJFD]$/.test(descriptor)) continue;
    injectionPoints.push({
      kind: 'field', name: field.name, javaType: field.type,
      accessible: true, mockable: true,
    });
  }
  for (const method of members.filter(item => item.kind === 'methodDeclaration' && hasInjectionAnnotation(item.annotations))) {
    if (!method.type || method.type !== 'void' || !isAccessibleFromSamePackage(method)) continue;
    const parameterType = parseSingleParameter(method.signature);
    if (!parameterType) continue;
    const descriptor = javaTypeDescriptor(parameterType);
    if (!descriptor || /^[ZBCSIJFD]$/.test(descriptor)) continue;
    injectionPoints.push({
      kind: 'setter', name: method.name, javaType: parameterType,
      accessible: true, mockable: true,
      setterDescriptor: `(${descriptor})V`,
    });
  }
  if (injectionPoints.length === 0) return [];
  return [{
    recommendationId, targetClass, verified: true,
    noArgConstructorDescriptor: '()V', injectionPoints,
  }];
}

function constructorParameterType(type: string, isVarargs: boolean): string | null {
  const normalized = type.replace(/\s+/g, '');
  const value = isVarargs && normalized.endsWith('...') ? normalized.slice(0, -3) + '[]' : normalized;
  if (value.includes('?') || value.includes('&')) return null;
  if (!eraseGenericArguments(value)) return null;
  return value;
}

/** Builds constructor evidence only when parser parameter names and types are complete. */
export function extractJavaConstructorFixtureEvidence(
  recommendationId: string,
  parsedSources: JavaParsedSource[],
  targetClass: string,
): JavaConstructorFixtureEvidence[] {
  if (!recommendationId || !targetClass || !Array.isArray(parsedSources)) return [];
  const matches = parsedSources.flatMap(parsed => parsed.diagnostics.length > 0 ? [] : parsed.declarations
    .filter(item => item.kind === 'classDeclaration' && item.qualifiedName === targetClass)
    .map(owner => ({ parsed, owner })));
  if (matches.length !== 1) return [];
  const { parsed, owner } = matches[0]!;
  if (owner.modifiers.includes('abstract')) return [];
  const constructors = parsed.declarations.filter(item =>
    item.ownerId === owner.id && item.kind === 'constructorDeclaration' && item.name === owner.name);
  if (constructors.length === 0) return [];
  const candidates = constructors.flatMap(constructor => {
    const names = constructor.parameterNames;
    const rawParameters = constructor.signature?.slice(constructor.name.length + 1, -1);
    const types = rawParameters === undefined ? [] : splitJavaParameterTypes(rawParameters);
    if (!types) return [];
    if (!names || names.length !== types.length || names.some(name => !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name))) return [];
    if (constructor.parameterAnnotations !== undefined && constructor.parameterAnnotations.length !== types.length) return [];
    const parameters = types.map((type, index) => {
      const normalizedType = constructorParameterType(type, constructor.isVarargs && index === types.length - 1);
      const javaType = normalizedType ? resolveJavaType(normalizedType, parsed, owner) : null;
      const annotations = constructor.parameterAnnotations?.[index] ?? [];
      const dependency = hasInjectionAnnotation(annotations);
      const qualifier = qualifierAnnotation(annotations);
      const descriptor = javaType ? javaTypeDescriptor(javaType, parsed) : null;
      const mockable = Boolean(descriptor && !descriptor.startsWith('[') && !/^[ZBCSIJFD]$/.test(descriptor));
      return javaType ? {
        name: names[index]!, javaType,
        role: dependency && mockable ? 'dependency' as const : 'value' as const,
        ...(dependency && mockable ? { mockable: true } : {}),
        ...(dependency && mockable && qualifier ? { qualifier } : {}),
      } : null;
    });
    if (parameters.some(item => item === null)) return [];
    const qualifiedDependencies = parameters.filter(item => item?.role === 'dependency' && item.qualifier);
    if (qualifiedDependencies.some((item, index) => qualifiedDependencies.findIndex(other => other!.qualifier === item!.qualifier && other!.javaType === item!.javaType) !== index)) return [];
    const descriptor = `(${parameters.map(item => {
      const value = javaTypeDescriptor(item!.javaType);
      return value ?? '';
    }).join('')})V`;
    return [{ recommendationId, targetClass, verified: true, descriptor, parameters: parameters as Array<{name:string;javaType:string;role:'dependency'|'value';mockable?:boolean;qualifier?:string}> }];
  });
  return candidates.length === 1 ? candidates : [];
}
