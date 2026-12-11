export interface CoverageMethodInput {
  name: string
  descriptor: string
  firstLine: number | null
  counters: Array<{ type: string; missed: number; covered: number; total: number; percentage: number | null }>
}
export interface CoverageClassInput {
  name: string
  sourceFile: string | null
  methods: CoverageMethodInput[]
}
export interface CoverageReportInput {
  packages: Array<{ name: string; classes: CoverageClassInput[] }>
}
export interface JavaDeclarationInput {
  id: string
  kind: string
  name: string
  ownerId: string | null
  qualifiedName: string
  signature: string | null
  range: { startLine: number; endLine: number }
}
export interface JavaAnalysisFileInput {
  path: string
  packageName: string | null
  declarations: JavaDeclarationInput[]
}
export interface JavaCoverageMappingEntry {
  id: string
  className: string
  methodName: string
  descriptor: string
  firstLine: number | null
  status: 'matched' | 'ambiguous' | 'unmatched'
  reason: string
  declaration: JavaDeclarationInput | null
  candidates: JavaDeclarationInput[]
  methodCounter: { missed: number; covered: number; total: number; percentage: number | null } | null
}

const PRIMITIVES: Record<string, string> = {
  boolean: 'Z', byte: 'B', char: 'C', short: 'S', int: 'I', long: 'J', float: 'F', double: 'D', void: 'V',
}
const JAVA_LANG = new Set(['String', 'Object', 'Boolean', 'Byte', 'Character', 'Short', 'Integer', 'Long', 'Float', 'Double', 'Void', 'Class', 'Throwable', 'Exception', 'RuntimeException'])

function normalizeClassName(value: string): string {
  return value.replaceAll('/', '.').replaceAll('$', '.')
}

function splitParameters(value: string): string[] | null {
  const text = value.trim()
  if (!text) return []
  const result: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '<') depth += 1
    else if (text[i] === '>') depth = Math.max(0, depth - 1)
    else if (text[i] === ',' && depth === 0) {
      result.push(text.slice(start, i).trim())
      start = i + 1
    }
  }
  result.push(text.slice(start).trim())
  return result
}

function descriptorParameters(descriptor: string): string[] | null {
  if (!descriptor.startsWith('(')) return null
  const result: string[] = []
  let index = 1
  while (index < descriptor.length && descriptor[index] !== ')') {
    const start = index
    while (descriptor[index] === '[') index += 1
    if (descriptor[index] === 'L') {
      const end = descriptor.indexOf(';', index)
      if (end < 0) return null
      index = end + 1
    } else if ('ZBCSIJFD'.includes(descriptor[index] ?? '')) {
      index += 1
    } else return null
    result.push(descriptor.slice(start, index))
  }
  return descriptor[index] === ')' ? result : null
}

function javaTypeDescriptor(type: string): string | null {
  let value = type.trim().replace(/\s+/g, '')
  let dimensions = 0
  if (value.endsWith('...')) { value = value.slice(0, -3); dimensions += 1 }
  while (value.endsWith('[]')) { value = value.slice(0, -2); dimensions += 1 }
  value = value.replace(/<.*>/g, '')
  let base = PRIMITIVES[value]
  if (!base) {
    if (!value.includes('.')) {
      if (!JAVA_LANG.has(value)) return null
      value = `java.lang.${value}`
    }
    if (!/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(value)) return null
    base = `L${value.replaceAll('.', '/')};`
  }
  return '['.repeat(dimensions) + base
}

function declarationParameters(signature: string | null): string[] | null {
  if (!signature) return null
  const open = signature.indexOf('(')
  const close = signature.lastIndexOf(')')
  if (open < 0 || close < open) return null
  return splitParameters(signature.slice(open + 1, close))
}

function methodCounter(method: CoverageMethodInput) {
  return method.counters.find(counter => counter.type === 'METHOD') ?? null
}

/**
 * Correlate JaCoCo JVM method identities with parsed Java declarations.
 * A method is matched only when owner, name, and every parameter descriptor
 * can be proven equal. Unknown custom simple type names are never guessed.
 */
export function mapJavaCoverageToDeclarations(
  report: CoverageReportInput,
  files: JavaAnalysisFileInput[],
): JavaCoverageMappingEntry[] {
  const declarations = files.flatMap(file => file.declarations)
  const declarationById = new Map(declarations.map(declaration => [declaration.id, declaration]))
  const typeDeclarations = declarations.filter(declaration =>
    ['classDeclaration', 'interfaceDeclaration', 'enumDeclaration', 'recordDeclaration', 'annotationDeclaration'].includes(declaration.kind))
  const output: JavaCoverageMappingEntry[] = []

  for (const pkg of report.packages) {
    for (const coverageClass of pkg.classes) {
      const expectedClass = normalizeClassName(coverageClass.name)
      const classCandidates = typeDeclarations.filter(declaration =>
        normalizeClassName(declaration.qualifiedName) === expectedClass)
      for (const method of coverageClass.methods) {
        const methodName = method.name === '<init>'
          ? classCandidates.length === 1 ? classCandidates[0]!.name : '<init>'
          : method.name
        const ownerCandidates = classCandidates.length === 1
          ? [classCandidates[0]!]
          : []
        const sameName = ownerCandidates.flatMap(owner => declarations.filter(declaration =>
          declaration.ownerId === owner.id
          && (method.name === '<init>'
            ? declaration.kind === 'constructorDeclaration' && declaration.name === owner.name
            : declaration.kind === 'methodDeclaration' && declaration.name === method.name)))
        const jacocoParameters = descriptorParameters(method.descriptor)
        const compatible = jacocoParameters === null ? [] : sameName.filter(declaration => {
          const sourceParameters = declarationParameters(declaration.signature)
          if (!sourceParameters || sourceParameters.length !== jacocoParameters.length) return false
          const sourceDescriptors = sourceParameters.map(javaTypeDescriptor)
          return sourceDescriptors.every((value, index) => value !== null && value === jacocoParameters[index])
        })
        let status: JavaCoverageMappingEntry['status'] = 'unmatched'
        let reason = 'No exact class and method declaration match was found.'
        let declaration: JavaDeclarationInput | null = null
        if (classCandidates.length > 1) {
          status = 'ambiguous'
          reason = 'More than one source type has the same fully qualified name.'
        } else if (classCandidates.length === 0) {
          reason = 'The JaCoCo class has no matching parsed Java type declaration.'
        } else if (compatible.length === 1) {
          status = 'matched'
          reason = 'Class, method name, and JVM parameter descriptor match uniquely.'
          declaration = compatible[0]!
        } else if (compatible.length > 1) {
          status = 'ambiguous'
          reason = 'Multiple source declarations match this JaCoCo method identity.'
        } else if (sameName.length > 1) {
          status = 'ambiguous'
          reason = 'Overloaded source methods cannot be disambiguated by the available descriptor evidence.'
        } else if (sameName.length === 1 && jacocoParameters === null) {
          reason = 'The JaCoCo JVM descriptor is malformed or unsupported.'
        } else if (sameName.length === 1) {
          reason = 'The source parameter types cannot be proven equal to the JaCoCo JVM descriptor.'
        } else {
          reason = 'No method or constructor declaration with this name exists in the matched class.'
        }
        output.push({
          id: `${coverageClass.name}#${method.name}${method.descriptor}#${method.firstLine ?? ''}`,
          className: expectedClass,
          methodName,
          descriptor: method.descriptor,
          firstLine: method.firstLine,
          status,
          reason,
          declaration,
          candidates: status === 'ambiguous' ? sameName : [],
          methodCounter: methodCounter(method),
        })
      }
    }
  }
  return output
}
