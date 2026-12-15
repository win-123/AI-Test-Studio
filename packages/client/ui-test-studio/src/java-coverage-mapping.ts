import { isValidJavaCoverageCounter } from './java-coverage-counter.js'
export interface CoverageMethodInput {
  name: string
  descriptor: string
  firstLine: number | null
  counters: Array<{ type: string; missed: number; covered: number; total: number; percentage: number | null }>
}
export interface CoverageClassInput {
  classId?: string | null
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
  parameterTypes?: string[]
  parameterTypesComplete?: boolean
  range: { startLine: number; endLine: number }
}
export interface JavaAnalysisFileInput {
  path: string
  packageName: string | null
  imports?: Array<{ name: string; isStatic: boolean; isWildcard: boolean }>
  declarations: JavaDeclarationInput[]
}
export interface JavaCoverageMappingEntry {
  id: string
  className: string
  classId: string | null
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
const JAVA_LANG = new Set(['String', 'StringBuilder', 'StringBuffer', 'Object', 'Boolean', 'Byte', 'Character', 'Short', 'Integer', 'Long', 'Float', 'Double', 'Number', 'Void', 'Class', 'ClassLoader', 'Throwable', 'Exception', 'RuntimeException', 'Error', 'AssertionError', 'IllegalArgumentException', 'IllegalStateException', 'NullPointerException', 'IndexOutOfBoundsException', 'UnsupportedOperationException', 'ArithmeticException', 'Enum', 'Record', 'Thread', 'Runnable', 'ThreadLocal', 'InheritableThreadLocal', 'Process', 'Runtime', 'System', 'Math', 'StrictMath', 'Package', 'Module', 'StackTraceElement', 'CharSequence', 'Comparable', 'Iterable', 'Appendable', 'Readable', 'AutoCloseable', 'Cloneable', 'Deprecated', 'Override', 'SuppressWarnings', 'FunctionalInterface', 'SafeVarargs'])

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

function consumeDescriptorType(descriptor: string, start: number, allowVoid: boolean): number | null {
  let index = start
  let dimensions = 0
  while (descriptor[index] === '[') { dimensions += 1; index += 1 }
  const token = descriptor[index]
  if (token === 'L') {
    const end = descriptor.indexOf(';', index)
    if (end < 0 || end === index + 1 || descriptor.slice(index + 1, end).includes('.')) return null
    return end + 1
  }
  if (token && 'ZBCSIJFD'.includes(token)) return index + 1
  if (token === 'V' && allowVoid && dimensions === 0) return index + 1
  return null
}

function descriptorParameters(descriptor: string): string[] | null {
  if (!descriptor.startsWith('(')) return null
  const result: string[] = []
  let index = 1
  while (index < descriptor.length && descriptor[index] !== ')') {
    const next = consumeDescriptorType(descriptor, index, false)
    if (next === null) return null
    result.push(descriptor.slice(index, next))
    index = next
  }
  if (descriptor[index] !== ')') return null
  const returnEnd = consumeDescriptorType(descriptor, index + 1, true)
  return returnEnd === descriptor.length ? result : null
}

function internalTypeName(declaration: JavaDeclarationInput, files: JavaAnalysisFileInput[]): string | null {
  const typeKinds = new Set(['classDeclaration', 'interfaceDeclaration', 'enumDeclaration', 'recordDeclaration', 'annotationDeclaration'])
  const file = files.find(candidate => candidate.declarations.some(item => item.id === declaration.id))
  if (!file || !typeKinds.has(declaration.kind)) return null
  const byId = new Map(files.flatMap(candidate => candidate.declarations).map(item => [item.id, item]))
  const owner = declaration.ownerId ? byId.get(declaration.ownerId) : undefined
  if (!owner) {
    const prefix = file.packageName ? `${file.packageName}.` : ''
    if (!declaration.qualifiedName.startsWith(prefix)) return null
    const sourceTail = declaration.qualifiedName.slice(prefix.length)
    if (sourceTail !== declaration.name) return null
    return `${file.packageName ? file.packageName.replaceAll('.', '/') + '/' : ''}${declaration.name}`
  }
  if (!typeKinds.has(owner.kind)) return null
  // A local class is lexically inside a method body, not a member type.
  // Its JVM name includes a compiler-assigned ordinal and cannot be inferred here.
  const ownerFile = files.find(candidate => candidate.declarations.some(item => item.id === owner.id))
  const enclosingExecutable = ownerFile?.declarations.some(item =>
    (item.kind === 'methodDeclaration' || item.kind === 'constructorDeclaration')
    && item.ownerId === owner.id
    && item.range.startLine <= declaration.range.startLine
    && item.range.endLine >= declaration.range.endLine)
  if (enclosingExecutable) return null
  const ownerInternalName = internalTypeName(owner, files)
  return ownerInternalName ? ownerInternalName + String.fromCharCode(36) + declaration.name : null
}

function resolveKnownTypeInternalName(sourceName: string, files: JavaAnalysisFileInput[]): string | null {
  const candidates = files.flatMap(file => file.declarations.filter(declaration =>
    ['classDeclaration', 'interfaceDeclaration', 'enumDeclaration', 'recordDeclaration', 'annotationDeclaration'].includes(declaration.kind)
    && declaration.qualifiedName === sourceName))
  if (candidates.length !== 1) return null
  return internalTypeName(candidates[0]!, files)
}
function javaTypeDescriptor(
  type: string,
  file: JavaAnalysisFileInput,
  allFiles: JavaAnalysisFileInput[],
): string | null {
  let value = type.trim().replace(/\s+/g, '')
  let dimensions = 0
  if (value.endsWith('...')) { value = value.slice(0, -3); dimensions += 1 }
  while (value.endsWith('[]')) { value = value.slice(0, -2); dimensions += 1 }
  // Erase generic arguments while validating balanced delimiters.
  let erased = ''
  let depth = 0
  for (const char of value) {
    if (char === '<') { depth += 1; continue }
    if (char === '>') { depth -= 1; if (depth < 0) return null; continue }
    if (depth === 0) erased += char
  }
  if (depth !== 0 || !erased) return null
  value = erased
  let base = PRIMITIVES[value]
  if (!base) {
    if (!value.includes('.')) {
      if (JAVA_LANG.has(value)) value = `java.lang.${value}`
      else {
        const explicit = (file.imports ?? [])
          .filter(item => !item.isStatic && !item.isWildcard && item.name.split('.').at(-1) === value)
          .map(item => item.name)
        const knownTypes = allFiles.flatMap(candidate => candidate.declarations
          .filter(item => ['classDeclaration', 'interfaceDeclaration', 'enumDeclaration', 'recordDeclaration', 'annotationDeclaration'].includes(item.kind))
          .map(item => item.qualifiedName))
        const samePackage = file.packageName ? `${file.packageName}.${value}` : value
        const wildcard = (file.imports ?? [])
          .filter(item => !item.isStatic && item.isWildcard)
          .map(item => `${item.name}.${value}`)
          .filter(candidate => knownTypes.includes(candidate))
        const candidates = [...new Set([
          ...explicit,
          ...(knownTypes.includes(samePackage) ? [samePackage] : []),
          ...wildcard,
        ])]
        if (candidates.length !== 1) return null
        value = candidates[0]!
      }
    }
    if (!/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(value)) return null
    const knownInternalName = value.includes('.') ? resolveKnownTypeInternalName(value, allFiles) : null
    base = `L${knownInternalName ?? value.replaceAll('.', '/')};`
  }
  return '['.repeat(dimensions) + base
}

function declarationParameters(declaration: JavaDeclarationInput & { parameterTypes?: string[]; parameterTypesComplete?: boolean }): string[] | null {
  // Use parser-owned parameter nodes, not a reconstructed display signature.
  // An empty list is meaningful only when the backend explicitly marked it complete.
  if (declaration.parameterTypesComplete !== true || !Array.isArray(declaration.parameterTypes)) return null
  return declaration.parameterTypes.map(value => value.trim())
}

function methodCounter(method: CoverageMethodInput) {
  if (!Array.isArray(method.counters)) return null
  const counters = method.counters.filter(counter => counter?.type === 'METHOD')
  if (counters.length !== 1) return null
  const counter = counters[0]!
  return isValidJavaCoverageCounter(counter) ? counter : null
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
  const output: JavaCoverageMappingEntry[] = []

  for (const pkg of report.packages) {
    for (const coverageClass of pkg.classes) {
      const expectedClass = normalizeClassName(coverageClass.name)
      // Preserve literal '$' characters: Java identifiers may contain '$', while
      // nested JVM binary names use '$' as a structural separator.
      const expectedInternalName = coverageClass.name.replaceAll('.', '/')
      // JaCoCo's SourceFile attribute is part of the class-to-source identity.
      // Several types may legitimately share one source file, but a type parsed
      // from a different file must never be selected solely by its FQCN.
      const classCandidates = files
        .filter(file => !coverageClass.sourceFile
          || sourceBasename(file.path) === sourceBasename(coverageClass.sourceFile))
        .flatMap(file => file.declarations.filter(declaration =>
          ['classDeclaration', 'interfaceDeclaration', 'enumDeclaration', 'recordDeclaration', 'annotationDeclaration'].includes(declaration.kind)
          && internalTypeName(declaration, files) === expectedInternalName))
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
          const sourceParameters = declarationParameters(declaration)
          if (!sourceParameters || sourceParameters.length !== jacocoParameters.length) return false
          const declarationFile = files.find(file => file.declarations.some(item => item.id === declaration.id))
          if (!declarationFile) return false
          const sourceDescriptors = sourceParameters.map(type => javaTypeDescriptor(type, declarationFile, files))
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
          const sourceParameters = declarationParameters(sameName[0]!)
          reason = sourceParameters === null
            ? 'The Java parser did not provide a complete parameter-type list for this declaration.'
            : 'The source parameter types cannot be proven equal to the JaCoCo JVM descriptor.'
        } else {
          reason = 'No method or constructor declaration with this name exists in the matched class.'
        }
        output.push({
          id: `${coverageClass.name}#${method.name}${method.descriptor}#${method.firstLine ?? ''}`,
          className: expectedClass,
          classId: typeof coverageClass.classId === 'string' ? coverageClass.classId : null,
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


export interface UncoveredLineInput {
  className: string | null
  sourceFile: string
  line: number
}
export interface UncoveredLineMapping {
  id: string
  sourcePath: string | null
  sourceFile?: string
  line: number
  status: 'matched' | 'ambiguous' | 'unmatched'
  declaration: JavaDeclarationInput | null
  candidates: JavaDeclarationInput[]
  reason: string
}
function sourceBasename(value: string): string {
  return value.replaceAll('\\', '/').split('/').at(-1) ?? value
}

/** Resolve JaCoCo uncovered source lines to a single method declaration only when evidence is unique. */
export function mapUncoveredJavaLinesToDeclarations(
  lines: UncoveredLineInput[],
  files: JavaAnalysisFileInput[],
): UncoveredLineMapping[] {
  const typeKinds = new Set(['classDeclaration', 'interfaceDeclaration', 'enumDeclaration', 'recordDeclaration', 'annotationDeclaration'])
  const methodKinds = new Set(['methodDeclaration', 'constructorDeclaration'])
  return lines.map((item, index) => {
    const matchingFiles = files.filter(file => {
      if (sourceBasename(file.path) !== sourceBasename(item.sourceFile)) return false
      if (!item.className) return true
      const expected = normalizeClassName(item.className)
      return file.declarations.some(declaration => typeKinds.has(declaration.kind)
        && normalizeClassName(declaration.qualifiedName) === expected)
    })
    const sourcePath = matchingFiles.length === 1 ? matchingFiles[0]!.path : null
    const declarations = matchingFiles.flatMap(file => {
      const matchedTypeIds = item.className
        ? file.declarations.filter(declaration => typeKinds.has(declaration.kind)
          && normalizeClassName(declaration.qualifiedName) === normalizeClassName(item.className!))
          .map(declaration => declaration.id)
        : null
      return file.declarations.filter(declaration =>
        methodKinds.has(declaration.kind)
        && (matchedTypeIds === null || matchedTypeIds.includes(declaration.ownerId ?? ''))
        && declaration.range.startLine <= item.line
        && declaration.range.endLine >= item.line)
    })
    if (matchingFiles.length > 1) {
      return { id: `${item.className ?? item.sourceFile}:${item.line}:${index}`, sourcePath: null, line: item.line,
        status: 'ambiguous', sourceFile: item.sourceFile, declaration: null, candidates: declarations,
        reason: '多个已分析源码文件符合 JaCoCo 类名 / 源文件证据，无法唯一定位。' }
    }
    if (declarations.length === 1) {
      return { id: `${item.className ?? item.sourceFile}:${item.line}:${index}`, sourcePath: matchingFiles[0]!.path, line: item.line,
        status: 'matched', declaration: declarations[0]!, candidates: [],
        reason: '源码文件、类名和方法行范围唯一匹配。' }
    }
    if (declarations.length > 1) {
      return { id: `${item.className ?? item.sourceFile}:${item.line}:${index}`, sourcePath, sourceFile: item.sourceFile, line: item.line,
        status: 'ambiguous', declaration: null, candidates: declarations,
        reason: '该源码行落入多个方法声明范围，未猜测归属。' }
    }
    return { id: `${item.className ?? item.sourceFile}:${item.line}:${index}`, sourcePath, line: item.line,
      status: 'unmatched', declaration: null, candidates: [],
      reason: matchingFiles.length === 0 ? '没有唯一匹配的已分析源码文件。' : '该行未落入已解析的方法或构造器范围。' }
  })
}

function resolveKnownTypeInternalName(sourceName: string, files: JavaAnalysisFileInput[]): string | null {
  const candidates = files.flatMap(file => file.declarations.filter(declaration =>
    ['classDeclaration', 'interfaceDeclaration', 'enumDeclaration', 'recordDeclaration', 'annotationDeclaration'].includes(declaration.kind)
    && declaration.qualifiedName === sourceName))
  if (candidates.length !== 1) return null
  return internalTypeName(candidates[0]!, files)
}
function javaTypeDescriptor(
  type: string,
  file: JavaAnalysisFileInput,
  allFiles: JavaAnalysisFileInput[],
): string | null {
  let value = type.trim().replace(/\s+/g, '')
  let dimensions = 0
  if (value.endsWith('...')) { value = value.slice(0, -3); dimensions += 1 }
  while (value.endsWith('[]')) { value = value.slice(0, -2); dimensions += 1 }
  // Erase generic arguments while validating balanced delimiters.
  let erased = ''
  let depth = 0
  for (const char of value) {
    if (char === '<') { depth += 1; continue }
    if (char === '>') { depth -= 1; if (depth < 0) return null; continue }
    if (depth === 0) erased += char
  }
  if (depth !== 0 || !erased) return null
  value = erased
  let base = PRIMITIVES[value]
  if (!base) {
    if (!value.includes('.')) {
      if (JAVA_LANG.has(value)) value = `java.lang.${value}`
      else {
        const explicit = (file.imports ?? [])
          .filter(item => !item.isStatic && !item.isWildcard && item.name.split('.').at(-1) === value)
          .map(item => item.name)
        const knownTypes = allFiles.flatMap(candidate => candidate.declarations
          .filter(item => ['classDeclaration', 'interfaceDeclaration', 'enumDeclaration', 'recordDeclaration', 'annotationDeclaration'].includes(item.kind))
          .map(item => item.qualifiedName))
        const samePackage = file.packageName ? `${file.packageName}.${value}` : value
        const wildcard = (file.imports ?? [])
          .filter(item => !item.isStatic && item.isWildcard)
          .map(item => `${item.name}.${value}`)
          .filter(candidate => knownTypes.includes(candidate))
        const candidates = [...new Set([
          ...explicit,
          ...(knownTypes.includes(samePackage) ? [samePackage] : []),
          ...wildcard,
        ])]
        if (candidates.length !== 1) return null
        value = candidates[0]!
      }
    }
    if (!/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(value)) return null
    const knownInternalName = value.includes('.') ? resolveKnownTypeInternalName(value, allFiles) : null
    base = `L${knownInternalName ?? value.replaceAll('.', '/')};`
  }
  return '['.repeat(dimensions) + base
}

function declarationParameters(declaration: JavaDeclarationInput & { parameterTypes?: string[]; parameterTypesComplete?: boolean }): string[] | null {
  // Use parser-owned parameter nodes, not a reconstructed display signature.
  // An empty list is meaningful only when the backend explicitly marked it complete.
  if (declaration.parameterTypesComplete !== true || !Array.isArray(declaration.parameterTypes)) return null
  return declaration.parameterTypes.map(value => value.trim())
}

function methodCounter(method: CoverageMethodInput) {
  if (!Array.isArray(method.counters)) return null
  const counters = method.counters.filter(counter => counter?.type === 'METHOD')
  if (counters.length !== 1) return null
  const counter = counters[0]!
  return isValidJavaCoverageCounter(counter) ? counter : null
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
  const output: JavaCoverageMappingEntry[] = []

  for (const pkg of report.packages) {
    for (const coverageClass of pkg.classes) {
      const expectedClass = normalizeClassName(coverageClass.name)
      // JaCoCo's SourceFile attribute is part of the class-to-source identity.
      // Several types may legitimately share one source file, but a type parsed
      // from a different file must never be selected solely by its FQCN.
      const classCandidates = files
        .filter(file => !coverageClass.sourceFile
          || sourceBasename(file.path) === sourceBasename(coverageClass.sourceFile))
        .flatMap(file => file.declarations.filter(declaration =>
          ['classDeclaration', 'interfaceDeclaration', 'enumDeclaration', 'recordDeclaration', 'annotationDeclaration'].includes(declaration.kind)
          && normalizeClassName(declaration.qualifiedName) === expectedClass))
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
          const sourceParameters = declarationParameters(declaration)
          if (!sourceParameters || sourceParameters.length !== jacocoParameters.length) return false
          const declarationFile = files.find(file => file.declarations.some(item => item.id === declaration.id))
          if (!declarationFile) return false
          const sourceDescriptors = sourceParameters.map(type => javaTypeDescriptor(type, declarationFile, files))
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
          const sourceParameters = declarationParameters(sameName[0]!)
          reason = sourceParameters === null
            ? 'The Java parser did not provide a complete parameter-type list for this declaration.'
            : 'The source parameter types cannot be proven equal to the JaCoCo JVM descriptor.'
        } else {
          reason = 'No method or constructor declaration with this name exists in the matched class.'
        }
        output.push({
          id: `${coverageClass.name}#${method.name}${method.descriptor}#${method.firstLine ?? ''}`,
          className: expectedClass,
          classId: typeof coverageClass.classId === 'string' ? coverageClass.classId : null,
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


export interface UncoveredLineInput {
  className: string | null
  sourceFile: string
  line: number
}
export interface UncoveredLineMapping {
  id: string
  sourcePath: string | null
  sourceFile?: string
  line: number
  status: 'matched' | 'ambiguous' | 'unmatched'
  declaration: JavaDeclarationInput | null
  candidates: JavaDeclarationInput[]
  reason: string
}
function sourceBasename(value: string): string {
  return value.replaceAll('\\', '/').split('/').at(-1) ?? value
}

/** Resolve JaCoCo uncovered source lines to a single method declaration only when evidence is unique. */
export function mapUncoveredJavaLinesToDeclarations(
  lines: UncoveredLineInput[],
  files: JavaAnalysisFileInput[],
): UncoveredLineMapping[] {
  const typeKinds = new Set(['classDeclaration', 'interfaceDeclaration', 'enumDeclaration', 'recordDeclaration', 'annotationDeclaration'])
  const methodKinds = new Set(['methodDeclaration', 'constructorDeclaration'])
  return lines.map((item, index) => {
    const matchingFiles = files.filter(file => {
      if (sourceBasename(file.path) !== sourceBasename(item.sourceFile)) return false
      if (!item.className) return true
      const expected = normalizeClassName(item.className)
      return file.declarations.some(declaration => typeKinds.has(declaration.kind)
        && normalizeClassName(declaration.qualifiedName) === expected)
    })
    const sourcePath = matchingFiles.length === 1 ? matchingFiles[0]!.path : null
    const declarations = matchingFiles.flatMap(file => {
      const matchedTypeIds = item.className
        ? file.declarations.filter(declaration => typeKinds.has(declaration.kind)
          && normalizeClassName(declaration.qualifiedName) === normalizeClassName(item.className!))
          .map(declaration => declaration.id)
        : null
      return file.declarations.filter(declaration =>
        methodKinds.has(declaration.kind)
        && (matchedTypeIds === null || matchedTypeIds.includes(declaration.ownerId ?? ''))
        && declaration.range.startLine <= item.line
        && declaration.range.endLine >= item.line)
    })
    if (matchingFiles.length > 1) {
      return { id: `${item.className ?? item.sourceFile}:${item.line}:${index}`, sourcePath: null, line: item.line,
        status: 'ambiguous', sourceFile: item.sourceFile, declaration: null, candidates: declarations,
        reason: '多个已分析源码文件符合 JaCoCo 类名 / 源文件证据，无法唯一定位。' }
    }
    if (declarations.length === 1) {
      return { id: `${item.className ?? item.sourceFile}:${item.line}:${index}`, sourcePath: matchingFiles[0]!.path, line: item.line,
        status: 'matched', declaration: declarations[0]!, candidates: [],
        reason: '源码文件、类名和方法行范围唯一匹配。' }
    }
    if (declarations.length > 1) {
      return { id: `${item.className ?? item.sourceFile}:${item.line}:${index}`, sourcePath, sourceFile: item.sourceFile, line: item.line,
        status: 'ambiguous', declaration: null, candidates: declarations,
        reason: '该源码行落入多个方法声明范围，未猜测归属。' }
    }
    return { id: `${item.className ?? item.sourceFile}:${item.line}:${index}`, sourcePath, line: item.line,
      status: 'unmatched', declaration: null, candidates: [],
      reason: matchingFiles.length === 0 ? '没有唯一匹配的已分析源码文件。' : '该行未落入已解析的方法或构造器范围。' }
  })
}
