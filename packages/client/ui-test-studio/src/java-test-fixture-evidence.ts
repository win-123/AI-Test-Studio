import type { JavaParsedSource, JavaDeclaration } from '../../../test-studio/java-analysis/src/parser.js';
import type { JavaInjectionFixtureEvidence } from './java-test-codegen.js';

function hasInjectionAnnotation(annotations: string[]): boolean {
  return annotations.some(annotation => /(?:^|[.@])(?:Autowired|Inject|Resource)(?:$|\\s|\\()/i.test(annotation));
}

function javaTypeDescriptor(type: string): string | null {
  const primitives: Record<string, string> = {
    boolean: 'Z', byte: 'B', char: 'C', short: 'S', int: 'I',
    long: 'J', float: 'F', double: 'D', void: 'V',
  };
  const array = type.endsWith('[]');
  const base = array ? type.slice(0, -2) : type;
  const primitive = primitives[base];
  if (primitive === 'V' || (!primitive && !/^[A-Za-z_$][A-Za-z0-9_$]*(?:\\.[A-Za-z_$][A-Za-z0-9_$]*)*$/.test(base))) return null;
  return (array ? '[' : '') + (primitive ?? `L${base.replaceAll('.', '/')};`);
}

function isAccessibleFromSamePackage(declaration: JavaDeclaration): boolean {
  return !declaration.modifiers.includes('private') && !declaration.modifiers.includes('protected');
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
    if (!descriptor || descriptor.startsWith('[') && descriptor.length < 2 || /^[ZBCSIJFD]$/.test(descriptor)) continue;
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
