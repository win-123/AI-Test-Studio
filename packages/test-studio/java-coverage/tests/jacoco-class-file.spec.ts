import { describe, expect, it } from 'vitest'
import type { JavaCoverageClass } from '../src/types.js'
import { inspectJavaClassFile, verifyJaCoCoClassFiles } from '../src/jacoco-class-file.js'

function minimalClassFile(majorVersion = 52): Uint8Array {
  return Uint8Array.from([
    0xca, 0xfe, 0xba, 0xbe, 0x00, 0x00,
    (majorVersion >>> 8) & 0xff, majorVersion & 0xff,
    0x00, 0x05,
    0x01, 0x00, 0x01, 0x41,
    0x07, 0x00, 0x01,
    0x01, 0x00, 0x10,
    0x6a, 0x61, 0x76, 0x61, 0x2f, 0x6c, 0x61, 0x6e, 0x67,
    0x2f, 0x4f, 0x62, 0x6a, 0x65, 0x63, 0x74,
    0x07, 0x00, 0x03,
    0x00, 0x21, 0x00, 0x04, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  ])
}

function classFileWithRunMethod(): Uint8Array {
  return Uint8Array.from([
    0xca, 0xfe, 0xba, 0xbe, 0x00, 0x00, 0x00, 0x34,
    0x00, 0x07,
    0x01, 0x00, 0x01, 0x41,
    0x07, 0x00, 0x01,
    0x01, 0x00, 0x10,
    0x6a, 0x61, 0x76, 0x61, 0x2f, 0x6c, 0x61, 0x6e,
    0x67, 0x2f, 0x4f, 0x62, 0x6a, 0x65, 0x63, 0x74,
    0x07, 0x00, 0x03,
    0x01, 0x00, 0x03, 0x72, 0x75, 0x6e,
    0x01, 0x00, 0x03, 0x28, 0x29, 0x56,
    0x00, 0x21, 0x00, 0x02, 0x00, 0x04,
    0x00, 0x00, 0x00, 0x00,
    0x00, 0x01, 0x00, 0x01, 0x00, 0x05, 0x00, 0x06, 0x00, 0x00,
    0x00, 0x00,
  ])
}

const reportClass: JavaCoverageClass = {
  name: 'java/lang/Object', sourceFile: 'Object.java', methods: [], lines: [], counters: [],
  classId: 'e0505f09b58e333b',
}

describe('inspectJavaClassFile', () => {
  it('extracts the internal name and JaCoCo class ID without executing bytecode', () => {
    const identity = inspectJavaClassFile(minimalClassFile())
    expect(identity.internalName).toBe('java/lang/Object')
    expect(identity.classId).toBe('e0505f09b58e333b')
  })

  it('extracts method names, JVM descriptors and access flags', () => {
    const identity = inspectJavaClassFile(classFileWithRunMethod())
    expect(identity.methods).toEqual([{
      name: 'run', descriptor: '()V', accessFlags: 0x0001,
      kind: 'method', isBridge: false, isSynthetic: false,
    }])
  })

  it('rejects truncated structures and trailing bytes', () => {
    expect(() => inspectJavaClassFile(minimalClassFile().slice(0, -1))).toThrow()
    expect(() => inspectJavaClassFile(Uint8Array.from([...minimalClassFile(), 0]))).toThrow(/trailing bytes/)
  })

  it('matches a unique report class and fails closed on duplicates or mismatches', () => {
    const bytes = minimalClassFile()
    const matched = verifyJaCoCoClassFiles([reportClass], [{ path: 'classes/Object.class', bytes }])
    expect(matched.matches[0]?.status).toBe('matched')

    const duplicate = verifyJaCoCoClassFiles([reportClass], [
      { path: 'a/Object.class', bytes }, { path: 'b/Object.class', bytes },
    ])
    expect(duplicate.matches[0]?.status).toBe('ambiguous-class-file')

    const mismatch = verifyJaCoCoClassFiles([{ ...reportClass, classId: '0000000000000000' }], [
      { path: 'classes/Object.class', bytes },
    ])
    expect(mismatch.matches[0]?.status).toBe('class-id-mismatch')
  })

  it('keeps missing class IDs and invalid class files explicitly unverified', () => {
    const result = verifyJaCoCoClassFiles([{ ...reportClass, classId: null }], [
      { path: 'bad.class', bytes: new Uint8Array([1, 2, 3]) },
    ])
    expect(result.matches[0]?.status).toBe('missing-class-id')
    expect(result.invalidFiles).toHaveLength(1)
  })
})
