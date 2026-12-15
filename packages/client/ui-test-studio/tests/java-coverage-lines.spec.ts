import { describe, expect, it } from 'vitest'
import { mapUncoveredJavaLinesToDeclarations } from '../src/java-coverage-mapping.js'

const owner = {
  id: 'payment-type', kind: 'classDeclaration', name: 'PaymentService', ownerId: null,
  qualifiedName: 'com.example.PaymentService', signature: null, range: { startLine: 1, endLine: 90 },
}
const file = {
  path: 'src/main/java/com/example/PaymentService.java',
  packageName: 'com.example',
  declarations: [
    owner,
    { id: 'refund', kind: 'methodDeclaration', name: 'refund', ownerId: owner.id,
      qualifiedName: 'com.example.PaymentService.refund', signature: 'refund()', range: { startLine: 20, endLine: 30 } },
    { id: 'cleanup', kind: 'methodDeclaration', name: 'cleanup', ownerId: owner.id,
      qualifiedName: 'com.example.PaymentService.cleanup', signature: 'cleanup()', range: { startLine: 50, endLine: 60 } },
  ],
}

describe('JaCoCo uncovered source line mapping', () => {
  it('maps a line to a unique method and retains the exact source path and line', () => {
    const [row] = mapUncoveredJavaLinesToDeclarations([
      { className: 'com/example/PaymentService', sourceFile: 'PaymentService.java', line: 25 },
    ], [file])
    expect(row).toMatchObject({
      status: 'matched', sourcePath: file.path, line: 25,
      declaration: { id: 'refund', range: { startLine: 20, endLine: 30 } },
    })
  })

  it('does not guess a method when source ranges overlap', () => {
    const overlapping = { ...file, declarations: [...file.declarations, {
      id: 'bridge', kind: 'methodDeclaration', name: 'bridge', ownerId: owner.id,
      qualifiedName: 'com.example.PaymentService.bridge', signature: 'bridge()', range: { startLine: 24, endLine: 27 },
    }] }
    const [row] = mapUncoveredJavaLinesToDeclarations([
      { className: 'com/example/PaymentService', sourceFile: 'PaymentService.java', line: 25 },
    ], [overlapping])
    expect(row).toMatchObject({ status: 'ambiguous', declaration: null })
    expect(row?.candidates.map(candidate => candidate.id)).toEqual(['refund', 'bridge'])
  })

  it('scopes same-file line candidates to the JaCoCo class owner', () => {
    const secondOwner = {
      id: 'refund-type', kind: 'classDeclaration', name: 'RefundService', ownerId: null,
      qualifiedName: 'com.example.RefundService', signature: null, range: { startLine: 1, endLine: 90 },
    }
    const secondMethod = {
      id: 'refund-run', kind: 'methodDeclaration', name: 'run', ownerId: secondOwner.id,
      qualifiedName: 'com.example.RefundService.run', signature: 'run()', range: { startLine: 20, endLine: 30 },
    }
    const combined = { ...file, declarations: [...file.declarations, secondOwner, secondMethod] }
    const [row] = mapUncoveredJavaLinesToDeclarations([
      { className: 'com/example/PaymentService', sourceFile: 'PaymentService.java', line: 25 },
    ], [combined])
    expect(row).toMatchObject({ status: 'matched', declaration: { id: 'refund' } })
    expect(row?.candidates).toEqual([])
  })

  it('marks lines outside parsed methods as unmatched', () => {
    const [row] = mapUncoveredJavaLinesToDeclarations([
      { className: 'com/example/PaymentService', sourceFile: 'PaymentService.java', line: 40 },
    ], [file])
    expect(row).toMatchObject({ status: 'unmatched', sourcePath: file.path, declaration: null })
  })

  it('marks duplicate source basenames without a class identity as ambiguous', () => {
    const duplicate = { ...file, path: 'src/test/java/com/example/PaymentService.java' }
    const [row] = mapUncoveredJavaLinesToDeclarations([
      { className: null, sourceFile: 'PaymentService.java', line: 25 },
    ], [file, duplicate])
    expect(row).toMatchObject({ status: 'ambiguous', sourcePath: null, declaration: null })
  })
  it('normalizes single Windows path separators in both report and workspace paths', () => {
    const windowsFile = { ...file, path: 'C:\\work\\payments\\src\\main\\java\\com\\example\\PaymentService.java' }
    const [row] = mapUncoveredJavaLinesToDeclarations([
      { className: 'com/example/PaymentService', sourceFile: 'C:\\agent\\jacoco\\PaymentService.java', line: 25 },
    ], [windowsFile])
    expect(row).toMatchObject({
      status: 'matched', sourcePath: windowsFile.path, line: 25,
      declaration: { id: 'refund' },
    })
  })
})
