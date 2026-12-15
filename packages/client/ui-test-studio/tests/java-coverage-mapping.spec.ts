import { describe, expect, it } from 'vitest'
import { mapJavaCoverageToDeclarations } from '../src/java-coverage-mapping.js'

const owner = {
  id: 'type-payment', kind: 'classDeclaration', name: 'PaymentService', ownerId: null,
  qualifiedName: 'com.example.PaymentService', signature: null, range: { startLine: 1, endLine: 80 },
}
function method(id: string, name: string, signature: string, startLine: number) {
  return {
    id, kind: 'methodDeclaration', name, ownerId: owner.id,
    qualifiedName: `${owner.qualifiedName}.${name}`, signature,
    parameterTypes: signature.slice(signature.indexOf('(') + 1, signature.lastIndexOf(')')).trim()
      ? signature.slice(signature.indexOf('(') + 1, signature.lastIndexOf(')')).split(',').map(value => value.trim()) : [],
    parameterTypesComplete: true,
    range: { startLine, endLine: startLine + 8 },
  }
}
const file = {
  path: 'src/main/java/com/example/PaymentService.java',
  packageName: 'com.example',
  declarations: [owner, method('pay-int', 'pay', 'pay(int)', 10), method('pay-string', 'pay', 'pay(java.lang.String)', 25), method('refund', 'refund', 'refund()', 45)],
}
function coverage(name: string, descriptor: string, firstLine: number | null = null) {
  return {
    reportName: 'unit',
    packages: [{
      name: 'com/example',
      classes: [{
        classId: null,
        name: 'com/example/PaymentService',
        sourceFile: 'PaymentService.java',
        methods: [{
          name, descriptor, firstLine,
          counters: [{ type: 'METHOD', missed: 0, covered: 1, total: 1, percentage: 100 }],
        }],
      }],
    }],
  }
}

function coverageWithCounters(counters: Array<{ type: string; missed: number; covered: number; total: number; percentage: number | null }>) {
  const base = coverage('pay', '(I)V')
  return {
    ...base,
    packages: base.packages.map(pkg => ({
      ...pkg,
      classes: pkg.classes.map(coverageClass => ({
        ...coverageClass,
        methods: coverageClass.methods.map(method => ({ ...method, counters })),
      })),
    })),
  }
}

describe('JaCoCo source declaration mapping', () => {
  it('uniquely maps a method using its JVM parameter descriptor and class owner', () => {
    const [result] = mapJavaCoverageToDeclarations(coverage('pay', '(I)V'), [file])
    expect(result).toMatchObject({
      status: 'matched',
      classId: null,
      declaration: { id: 'pay-int', range: { startLine: 10 } },
      methodCounter: { covered: 1, total: 1 },
    })
  })

  it('retains the JaCoCo class ID as separate runtime identity evidence', () => {
    const report = coverage('pay', '(I)V')
    report.packages[0]!.classes[0]!.classId = '0123456789abcdef'
    const [result] = mapJavaCoverageToDeclarations(report, [file])
    expect(result).toMatchObject({ status: 'matched', classId: '0123456789abcdef' })
  })

  it('does not guess when overloaded methods cannot be matched to the descriptor', () => {
    const [result] = mapJavaCoverageToDeclarations(coverage('pay', '(Q)V'), [file])
    expect(result?.status).toBe('ambiguous')
    expect(result?.candidates.map(item => item.id)).toEqual(['pay-int', 'pay-string'])
  })

  it('marks a missing declaration as unmatched', () => {
    const [result] = mapJavaCoverageToDeclarations(coverage('cancel', '()V'), [file])
    expect(result).toMatchObject({ status: 'unmatched', declaration: null })
  })

  it('normalizes JaCoCo slash-separated package and nested binary class names', () => {
    const nestedOwner = { ...owner, id: 'nested', qualifiedName: 'com.example.PaymentService.Inner' }
    const nestedFile = { ...file, declarations: [nestedOwner, {
      ...method('nested-run', 'run', 'run(java.lang.String[])', 60), ownerId: 'nested',
      qualifiedName: 'com.example.PaymentService.Inner.run',
    }] }
    const report = coverage('run', '([Ljava/lang/String;)V')
    report.packages[0]!.classes[0]!.name = 'com/example/PaymentService$Inner'
    const [result] = mapJavaCoverageToDeclarations(report, [nestedFile])
    expect(result).toMatchObject({ status: 'matched', declaration: { id: 'nested-run' } })
  })

  it('maps constructors through <init> and treats malformed overloaded descriptors as ambiguous', () => {
    const constructor = {
      id: 'constructor', kind: 'constructorDeclaration', name: 'PaymentService',
      ownerId: owner.id, qualifiedName: 'com.example.PaymentService.PaymentService',
      signature: 'PaymentService(int)', parameterTypes: ['int'], parameterTypesComplete: true, range: { startLine: 3, endLine: 5 },
    }
    const withConstructor = { ...file, declarations: [...file.declarations, constructor] }
    const [matched] = mapJavaCoverageToDeclarations(coverage('<init>', '(I)V'), [withConstructor])
    expect(matched).toMatchObject({ status: 'matched', declaration: { id: 'constructor' } })
    const [malformed] = mapJavaCoverageToDeclarations(coverage('pay', 'broken'), [file])
    expect(malformed?.status).toBe('ambiguous')
  })

  it('resolves common implicitly imported java.lang parameter types', () => {
    const withNumber = { ...file, declarations: [...file.declarations, method('number', 'total', 'total(Number)', 70)] }
    const [result] = mapJavaCoverageToDeclarations(coverage('total', '(Ljava/lang/Number;)V'), [withNumber])
    expect(result).toMatchObject({ status: 'matched', declaration: { id: 'number' } })
  })

  it('keeps unknown custom simple parameter types unmatched instead of inventing a JVM match', () => {
    const custom = { ...file, declarations: [owner, method('custom', 'save', 'save(Customer)', 70)] }
    const [result] = mapJavaCoverageToDeclarations(coverage('save', '(Lcom/example/Customer;)V'), [custom])
    expect(result).toMatchObject({ status: 'unmatched', declaration: null })
  })

  it('uses JaCoCo SourceFile to exclude same-FQCN declarations parsed from another file', () => {
    const otherOwner = { ...owner, id: 'other-payment-type' }
    const otherFile = {
      ...file,
      path: 'src/generated/java/com/example/PaymentService.java',
      declarations: [otherOwner, { ...method('generated-pay', 'pay', 'pay(int)', 10), ownerId: otherOwner.id }],
    }
    const [result] = mapJavaCoverageToDeclarations(coverage('pay', '(I)V'), [file, otherFile])
    expect(result).toMatchObject({ status: 'matched', declaration: { id: 'pay-int' } })
  })

  it('does not map a JaCoCo class when its SourceFile conflicts with the parsed source path', () => {
    const report = coverage('pay', '(I)V')
    report.packages[0]!.classes[0]!.sourceFile = 'DifferentSource.java'
    const [result] = mapJavaCoverageToDeclarations(report, [file])
    expect(result).toMatchObject({ status: 'unmatched', declaration: null })
    expect(result?.reason).toContain('no matching parsed Java type')
  })

  it('marks duplicate same-basename class source candidates as ambiguous', () => {
    const duplicateOwner = { ...owner, id: 'duplicate-payment-type' }
    const duplicateFile = {
      ...file,
      path: 'src/test/java/com/example/PaymentService.java',
      declarations: [duplicateOwner, {
        ...method('duplicate-pay', 'pay', 'pay(int)', 10),
        ownerId: duplicateOwner.id,
      }],
    }
    const [result] = mapJavaCoverageToDeclarations(coverage('pay', '(I)V'), [file, duplicateFile])
    expect(result).toMatchObject({ status: 'ambiguous', declaration: null })
  })

  it('allows a missing JaCoCo SourceFile only when the fully qualified class is unique', () => {
    const baseReport = coverage('pay', '(I)V')
    const report = { ...baseReport, packages: baseReport.packages.map(pkg => ({
      ...pkg, classes: pkg.classes.map(coverageClass => ({ ...coverageClass, sourceFile: null })),
    })) }
    const [result] = mapJavaCoverageToDeclarations(report, [file])
    expect(result).toMatchObject({ status: 'matched', declaration: { id: 'pay-int' } })
  })

  it('keeps missing-SourceFile class matches ambiguous when the class exists in multiple analyzed files', () => {
    const baseReport = coverage('pay', '(I)V')
    const report = { ...baseReport, packages: baseReport.packages.map(pkg => ({
      ...pkg, classes: pkg.classes.map(coverageClass => ({ ...coverageClass, sourceFile: null })),
    })) }
    const duplicateOwner = { ...owner, id: 'duplicate-payment-type' }
    const duplicateFile = {
      ...file,
      path: 'src/test/java/com/example/PaymentService.java',
      declarations: [duplicateOwner, {
        ...method('duplicate-pay', 'pay', 'pay(int)', 10),
        ownerId: duplicateOwner.id,
      }],
    }
    const [result] = mapJavaCoverageToDeclarations(report, [file, duplicateFile])
    expect(result).toMatchObject({ status: 'ambiguous', declaration: null })
  })
  it('rejects inconsistent METHOD counter totals at the mapping boundary', () => {
    const report = coverageWithCounters([
      { type: 'METHOD', missed: 0, covered: 1, total: 2, percentage: 50 },
    ])
    const [result] = mapJavaCoverageToDeclarations(report, [file])
    expect(result).toMatchObject({ status: 'matched', methodCounter: null })
  })

  it.each([
    { type: 'METHOD', missed: -1, covered: 2, total: 1, percentage: 100 },
    { type: 'METHOD', missed: 0, covered: 1, total: 1, percentage: Number.NaN },
    { type: 'METHOD', missed: 0, covered: 1, total: 1, percentage: Number.POSITIVE_INFINITY },
    { type: 'METHOD', missed: 0, covered: 1, total: 1, percentage: 101 },
    { type: 'METHOD', missed: 0, covered: 1, total: 1, percentage: 0 },
  ])('rejects invalid METHOD counter values %#', counter => {
    const report = coverageWithCounters([counter])
    const [result] = mapJavaCoverageToDeclarations(report, [file])
    expect(result?.methodCounter).toBeNull()
  })

  it('rejects duplicate METHOD counters instead of silently selecting the first', () => {
    const counter = { type: 'METHOD', missed: 0, covered: 1, total: 1, percentage: 100 }
    const report = coverageWithCounters([counter, counter])
    const [result] = mapJavaCoverageToDeclarations(report, [file])
    expect(result?.methodCounter).toBeNull()
  })

  it('keeps a missing METHOD counter unavailable', () => {
    const report = coverageWithCounters([{ type: 'LINE', missed: 0, covered: 1, total: 1, percentage: 100 }])
    const [result] = mapJavaCoverageToDeclarations(report, [file])
    expect(result?.methodCounter).toBeNull()
  })


  it('does not infer zero parameters from an incomplete parser declaration', () => {
    const incomplete = {
      ...file,
      declarations: [owner, {
        ...method('refund-incomplete', 'refund', 'refund()', 45),
        parameterTypes: [],
        parameterTypesComplete: false,
      }],
    }
    const [result] = mapJavaCoverageToDeclarations(coverage('refund', '()V'), [incomplete])
    expect(result).toMatchObject({ status: 'unmatched', declaration: null })
    expect(result?.reason).toContain('complete parameter-type list')
  })

  it('uses parser parameter nodes as the source of truth rather than display signatures', () => {
    const parsed = {
      ...file,
      declarations: [owner, {
        ...method('refund-zero', 'refund', 'refund(java.lang.String)', 45),
        parameterTypes: [],
        parameterTypesComplete: true,
      }],
    }
    const [result] = mapJavaCoverageToDeclarations(coverage('refund', '()V'), [parsed])
    expect(result).toMatchObject({ status: 'matched', declaration: { id: 'refund-zero' } })
  })


  it('resolves explicitly imported custom parameter types', () => {
    const imported = {
      ...file,
      imports: [{ name: 'com.domain.Customer', isStatic: false, isWildcard: false }],
      declarations: [owner, method('save-customer', 'save', 'save(Customer)', 70)],
    }
    const [result] = mapJavaCoverageToDeclarations(coverage('save', '(Lcom/domain/Customer;)V'), [imported])
    expect(result).toMatchObject({ status: 'matched', declaration: { id: 'save-customer' } })
  })

  it('resolves same-package types only when the type declaration is known', () => {
    const customer = { id: 'customer-type', kind: 'classDeclaration', name: 'Customer',
      ownerId: null, qualifiedName: 'com.example.Customer', signature: null,
      range: { startLine: 1, endLine: 20 } }
    const samePackage = { ...file, declarations: [owner, customer, method('save-customer', 'save', 'save(Customer)', 70)] }
    const [result] = mapJavaCoverageToDeclarations(coverage('save', '(Lcom/example/Customer;)V'), [samePackage])
    expect(result).toMatchObject({ status: 'matched', declaration: { id: 'save-customer' } })
  })

  it('resolves a wildcard import only when analyzed types make it unique', () => {
    const customer = { id: 'customer-type', kind: 'classDeclaration', name: 'Customer',
      ownerId: null, qualifiedName: 'com.domain.Customer', signature: null,
      range: { startLine: 1, endLine: 20 } }
    const imported = { ...file, imports: [{ name: 'com.domain', isStatic: false, isWildcard: true }],
      declarations: [owner, customer, method('save-customer', 'save', 'save(Customer)', 70)] }
    const [result] = mapJavaCoverageToDeclarations(coverage('save', '(Lcom/domain/Customer;)V'), [imported])
    expect(result).toMatchObject({ status: 'matched', declaration: { id: 'save-customer' } })
  })

  it('does not guess between same simple names from multiple wildcard imports', () => {
    const one = { id: 'customer-one', kind: 'classDeclaration', name: 'Customer',
      ownerId: null, qualifiedName: 'com.one.Customer', signature: null, range: { startLine: 1, endLine: 20 } }
    const two = { id: 'customer-two', kind: 'classDeclaration', name: 'Customer',
      ownerId: null, qualifiedName: 'com.two.Customer', signature: null, range: { startLine: 1, endLine: 20 } }
    const ambiguous = { ...file,
      imports: [
        { name: 'com.one', isStatic: false, isWildcard: true },
        { name: 'com.two', isStatic: false, isWildcard: true },
      ],
      declarations: [owner, one, two, method('save-customer', 'save', 'save(Customer)', 70)],
    }
    const [result] = mapJavaCoverageToDeclarations(coverage('save', '(Lcom/one/Customer;)V'), [ambiguous])
    expect(result).toMatchObject({ status: 'unmatched', declaration: null })
  })

  it('erases nested generic arguments and preserves array dimensions in descriptors', () => {
    const generic = { ...file, declarations: [owner,
      method('save-list', 'save', 'save(java.util.List<Customer>[])', 70)] }
    const imported = { ...generic,
      imports: [{ name: 'java.util.List', isStatic: false, isWildcard: false },
        { name: 'com.domain.Customer', isStatic: false, isWildcard: false }] }
    const [result] = mapJavaCoverageToDeclarations(
      coverage('save', '([Ljava/util/List;)V'), [imported])
    expect(result).toMatchObject({ status: 'matched', declaration: { id: 'save-list' } })
  })


  it('normalizes whitespace around fully qualified array parameter types', () => {
    const typed = { ...file, declarations: [owner,
      method('array-param', 'accept', 'accept( java.lang.String [] )', 70)] }
    const [result] = mapJavaCoverageToDeclarations(
      coverage('accept', '([Ljava/lang/String;)V'), [typed])
    expect(result).toMatchObject({ status: 'matched', declaration: { id: 'array-param' } })
  })

  it('does not treat a static import as a type import', () => {
    const imported = { ...file,
      imports: [{ name: 'com.domain.Customer', isStatic: true, isWildcard: false }],
      declarations: [owner, method('save-customer', 'save', 'save(Customer)', 70)] }
    const [result] = mapJavaCoverageToDeclarations(
      coverage('save', '(Lcom/domain/Customer;)V'), [imported])
    expect(result).toMatchObject({ status: 'unmatched', declaration: null })
  })

  it('erases nested generic arguments without losing the raw parameter type', () => {
    const typed = { ...file, declarations: [owner,
      method('map-param', 'accept', 'accept(java.util.Map<String, java.util.List<Integer>>)', 70)] }
    const [result] = mapJavaCoverageToDeclarations(
      coverage('accept', '(Ljava/util/Map;)V'), [typed])
    expect(result).toMatchObject({ status: 'matched', declaration: { id: 'map-param' } })
  })

  it('maps a nested source type to its JVM dollar-separated binary name using owner declarations', () => {
    const outer = { id: 'outer-type', kind: 'classDeclaration', name: 'Outer', ownerId: null,
      qualifiedName: 'com.example.Outer', signature: null, range: { startLine: 1, endLine: 30 } }
    const inner = { id: 'inner-type', kind: 'classDeclaration', name: 'Inner', ownerId: outer.id,
      qualifiedName: 'com.example.Outer.Inner', signature: null, range: { startLine: 2, endLine: 20 } }
    const typed = { ...file, declarations: [owner, outer, inner,
      { ...method('accept-inner', 'accept', 'accept(Outer.Inner)', 70), parameterTypes: ['com.example.Outer.Inner'] }] }
    const [result] = mapJavaCoverageToDeclarations(
      coverage('accept', '(Lcom/example/Outer$Inner;)V'), [typed])
    expect(result).toMatchObject({ status: 'matched', declaration: { id: 'accept-inner' } })
  })

  it('does not infer a nested binary name when the owner declaration chain is absent', () => {
    const typed = { ...file, declarations: [owner,
      { ...method('accept-inner-unknown', 'accept', 'accept(com.example.Outer.Inner)', 70),
        parameterTypes: ['com.example.Outer.Inner'] }] }
    const [result] = mapJavaCoverageToDeclarations(
      coverage('accept', '(Lcom/example/Outer$Inner;)V'), [typed])
    expect(result).toMatchObject({ status: 'unmatched', declaration: null })
  })

  it('does not resolve same simple nested type imported from two owners', () => {
    const outerA = { id: 'outer-a', kind: 'classDeclaration', name: 'A', ownerId: null,
      qualifiedName: 'com.example.A', signature: null, range: { startLine: 1, endLine: 20 } }
    const outerB = { id: 'outer-b', kind: 'classDeclaration', name: 'B', ownerId: null,
      qualifiedName: 'com.example.B', signature: null, range: { startLine: 1, endLine: 20 } }
    const innerA = { id: 'inner-a', kind: 'classDeclaration', name: 'Inner', ownerId: outerA.id,
      qualifiedName: 'com.example.A.Inner', signature: null, range: { startLine: 2, endLine: 10 } }
    const innerB = { id: 'inner-b', kind: 'classDeclaration', name: 'Inner', ownerId: outerB.id,
      qualifiedName: 'com.example.B.Inner', signature: null, range: { startLine: 2, endLine: 10 } }
    const typed = { ...file, imports: [
      { name: 'com.example.A.Inner', isStatic: false, isWildcard: false },
      { name: 'com.example.B.Inner', isStatic: false, isWildcard: false },
    ], declarations: [owner, outerA, outerB, innerA, innerB,
      { ...method('accept-ambiguous-inner', 'accept', 'accept(Inner)', 70), parameterTypes: ['Inner'] }] }
    const [result] = mapJavaCoverageToDeclarations(
      coverage('accept', '(Lcom/example/A$Inner;)V'), [typed])
    expect(result).toMatchObject({ status: 'unmatched', declaration: null })
  })
  it('resolves static nested and multi-level member types with JVM dollar separators', () => {
    const outer = { id: 'static-outer', kind: 'classDeclaration', name: 'Outer', ownerId: null,
      qualifiedName: 'com.example.Outer', signature: null, range: { startLine: 1, endLine: 80 } }
    const middle = { id: 'static-middle', kind: 'classDeclaration', name: 'Middle', ownerId: outer.id,
      qualifiedName: 'com.example.Outer.Middle', signature: null, isStatic: true, range: { startLine: 5, endLine: 70 } }
    const inner = { id: 'static-inner', kind: 'classDeclaration', name: 'Inner', ownerId: middle.id,
      qualifiedName: 'com.example.Outer.Middle.Inner', signature: null, range: { startLine: 10, endLine: 40 } }
    const typed = { ...file, declarations: [owner, outer, middle, inner,
      { ...method('accept-multilevel', 'accept', 'accept(com.example.Outer.Middle.Inner)', 70),
        parameterTypes: ['com.example.Outer.Middle.Inner'] }] }
    const [result] = mapJavaCoverageToDeclarations(
      coverage('accept', '(Lcom/example/Outer$Middle$Inner;)V'), [typed])
    expect(result).toMatchObject({ status: 'matched', declaration: { id: 'accept-multilevel' } })
  })

  it('does not infer a local class JVM name from its enclosing type owner', () => {
    const outer = { id: 'local-outer', kind: 'classDeclaration', name: 'Outer', ownerId: null,
      qualifiedName: 'com.example.Outer', signature: null, range: { startLine: 1, endLine: 80 } }
    const enclosingMethod = { id: 'local-method', kind: 'methodDeclaration', name: 'build',
      ownerId: outer.id, qualifiedName: 'com.example.Outer.build', signature: 'build()',
      parameterTypes: [], parameterTypesComplete: true, range: { startLine: 30, endLine: 60 } }
    const local = { id: 'local-type', kind: 'classDeclaration', name: 'Local', ownerId: outer.id,
      qualifiedName: 'com.example.Outer.Local', signature: null, range: { startLine: 40, endLine: 50 } }
    const typed = { ...file, declarations: [owner, outer, enclosingMethod, local,
      { ...method('accept-local', 'accept', 'accept(com.example.Outer.Local)', 70),
        parameterTypes: ['com.example.Outer.Local'] }] }
    const [result] = mapJavaCoverageToDeclarations(
      coverage('accept', '(Lcom/example/Outer$Local;)V'), [typed])
    expect(result).toMatchObject({ status: 'unmatched', declaration: null })
  })
  it('does not collapse an anonymous JaCoCo binary name onto its enclosing source class', () => {
    const report = coverage('run', '()V')
    report.packages[0]!.classes[0]!.name = 'com/example/PaymentService$1'
    const [result] = mapJavaCoverageToDeclarations(report, [file])
    expect(result).toMatchObject({ status: 'unmatched', declaration: null })
    expect(result?.reason).toContain('no matching parsed Java type')
  })

  it('preserves dollar characters in a top-level Java type name', () => {
    const dollarType = { id: 'dollar-type', kind: 'classDeclaration', name: 'PaymentService$1', ownerId: null,
      qualifiedName: 'com.example.PaymentService$1', signature: null, range: { startLine: 1, endLine: 20 } }
    const dollarMethod = { id: 'dollar-run', kind: 'methodDeclaration', name: 'run', ownerId: dollarType.id,
      qualifiedName: 'com.example.PaymentService$1.run', signature: 'run()',
      parameterTypes: [], parameterTypesComplete: true, range: { startLine: 5, endLine: 10 } }
    const report = coverage('run', '()V')
    report.packages[0]!.classes[0]!.name = 'com/example/PaymentService$1'
    const [result] = mapJavaCoverageToDeclarations(report, [{ ...file, declarations: [dollarType, dollarMethod] }])
    expect(result).toMatchObject({ status: 'matched', declaration: { id: 'dollar-run' } })
  })
  it('maps a named nested class using its JVM binary name, not the dotted source spelling', () => {
    const nested = { id: 'payment-inner', kind: 'classDeclaration', name: 'Inner', ownerId: owner.id,
      qualifiedName: 'com.example.PaymentService.Inner', signature: null, range: { startLine: 5, endLine: 20 } }
    const nestedMethod = { id: 'inner-run', kind: 'methodDeclaration', name: 'run', ownerId: nested.id,
      qualifiedName: 'com.example.PaymentService.Inner.run', signature: 'run()',
      parameterTypes: [], parameterTypesComplete: true, range: { startLine: 8, endLine: 12 } }
    const report = coverage('run', '()V')
    report.packages[0]!.classes[0]!.name = 'com/example/PaymentService$Inner'
    const [result] = mapJavaCoverageToDeclarations(report, [{ ...file, declarations: [...file.declarations, nested, nestedMethod] }])
    expect(result).toMatchObject({ status: 'matched', declaration: { id: 'inner-run' } })
  })

  it('maps an explicit source constructor only when its complete parameter descriptor matches', () => {
    const constructor = { id: 'payment-constructor', kind: 'constructorDeclaration', name: owner.name,
      ownerId: owner.id, qualifiedName: `${owner.qualifiedName}.${owner.name}`, signature: 'PaymentService(int)',
      parameterTypes: ['int'], parameterTypesComplete: true, range: { startLine: 2, endLine: 5 } }
    const [result] = mapJavaCoverageToDeclarations(
      coverage('<init>', '(I)V'), [{ ...file, declarations: [...file.declarations, constructor] }])
    expect(result).toMatchObject({ status: 'matched', methodName: 'PaymentService', declaration: { id: 'payment-constructor' } })
  })

  it('does not map a constructor when compiler-added parameters are absent from source metadata', () => {
    const constructor = { id: 'payment-inner-constructor', kind: 'constructorDeclaration', name: owner.name,
      ownerId: owner.id, qualifiedName: `${owner.qualifiedName}.${owner.name}`, signature: 'PaymentService()',
      parameterTypes: [], parameterTypesComplete: true, range: { startLine: 2, endLine: 5 } }
    const [result] = mapJavaCoverageToDeclarations(
      coverage('<init>', '(Lcom/example/Outer;)V'), [{ ...file, declarations: [...file.declarations, constructor] }])
    expect(result).toMatchObject({ status: 'unmatched', declaration: null })
  })

  it('maps an interface member type using its JVM dollar-separated binary name', () => {
    const contract = { id: 'contract-interface', kind: 'interfaceDeclaration', name: 'Contract', ownerId: null,
      qualifiedName: 'com.example.Contract', signature: null, range: { startLine: 1, endLine: 30 } }
    const payload = { id: 'contract-payload', kind: 'classDeclaration', name: 'Payload', ownerId: contract.id,
      qualifiedName: 'com.example.Contract.Payload', signature: null, range: { startLine: 3, endLine: 15 } }
    const nestedMethod = { id: 'payload-read', kind: 'methodDeclaration', name: 'read', ownerId: payload.id,
      qualifiedName: 'com.example.Contract.Payload.read', signature: 'read()',
      parameterTypes: [], parameterTypesComplete: true, range: { startLine: 5, endLine: 9 } }
    const report = coverage('read', '()V')
    report.packages[0]!.classes[0]!.name = 'com/example/Contract$Payload'
    const [result] = mapJavaCoverageToDeclarations(report, [{ ...file,
      declarations: [contract, payload, nestedMethod] }])
    expect(result).toMatchObject({ status: 'matched', declaration: { id: 'payload-read' } })
  })

})