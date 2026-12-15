import type { JavaCoverageClass } from './types.js'

const MAX_CLASS_FILE_BYTES = 32 * 1024 * 1024

type ConstantPoolEntry =
  | { tag: 1; value: string }
  | { tag: 7; nameIndex: number }
  | { tag: number }

export interface JavaClassFileMethod {
  accessFlags: number
  name: string
  descriptor: string
  kind: 'constructor' | 'static-initializer' | 'method'
  isBridge: boolean
  isSynthetic: boolean
}

export interface JavaClassFileIdentity {
  internalName: string
  classId: string
  byteLength: number
  methods: JavaClassFileMethod[]
}

export type JaCoCoClassFileMatchStatus =
  | 'matched'
  | 'missing-class-id'
  | 'missing-class-file'
  | 'ambiguous-class-file'
  | 'class-id-mismatch'

export interface JaCoCoClassFileMatch {
  className: string
  reportClassId: string | null
  classFileId: string | null
  status: JaCoCoClassFileMatchStatus
  paths: string[]
}

export interface JaCoCoClassFileVerification {
  matches: JaCoCoClassFileMatch[]
  invalidFiles: Array<{ path: string; reason: string }>
}

/** Decode the JVM's modified UTF-8 constant-pool encoding without loading a class. */
function decodeModifiedUtf8(bytes: Uint8Array): string {
  let result = ''
  const units: number[] = []
  for (let i = 0; i < bytes.length;) {
    const first = bytes[i++]!
    if (first > 0 && first < 0x80) {
      units.push(first)
      continue
    }
    if ((first & 0xe0) === 0xc0) {
      if (i >= bytes.length) throw new Error('Truncated modified UTF-8 sequence')
      const second = bytes[i++]!
      if ((second & 0xc0) !== 0x80) throw new Error('Invalid modified UTF-8 continuation byte')
      const value = ((first & 0x1f) << 6) | (second & 0x3f)
      if (value !== 0 && value < 0x80) throw new Error('Overlong modified UTF-8 sequence')
      units.push(value)
      continue
    }
    if ((first & 0xf0) === 0xe0) {
      if (i + 1 >= bytes.length) throw new Error('Truncated modified UTF-8 sequence')
      const second = bytes[i++]!
      const third = bytes[i++]!
      if ((second & 0xc0) !== 0x80 || (third & 0xc0) !== 0x80) {
        throw new Error('Invalid modified UTF-8 continuation byte')
      }
      const value = ((first & 0x0f) << 12) | ((second & 0x3f) << 6) | (third & 0x3f)
      if (value < 0x800) throw new Error('Overlong modified UTF-8 sequence')
      units.push(value)
      continue
    }
    throw new Error('Invalid modified UTF-8 leading byte')
  }
  for (let i = 0; i < units.length; i += 8192) {
    result += String.fromCharCode(...units.slice(i, i + 8192))
  }
  return result
}

class ClassFileReader {
  private offset = 0
  constructor(private readonly bytes: Uint8Array) {}

  get position(): number { return this.offset }

  readU1(): number {
    this.ensure(1)
    return this.bytes[this.offset++]!
  }

  readU2(): number {
    this.ensure(2)
    const value = (this.bytes[this.offset]! << 8) | this.bytes[this.offset + 1]!
    this.offset += 2
    return value
  }

  readU4(): number {
    this.ensure(4)
    const value = this.bytes[this.offset]! * 0x1000000
      + (this.bytes[this.offset + 1]! << 16)
      + (this.bytes[this.offset + 2]! << 8)
      + this.bytes[this.offset + 3]!
    this.offset += 4
    return value
  }

  readBytes(length: number): Uint8Array {
    if (!Number.isSafeInteger(length) || length < 0) throw new Error('Invalid class-file length')
    this.ensure(length)
    const value = this.bytes.subarray(this.offset, this.offset + length)
    this.offset += length
    return value
  }

  skip(length: number): void { this.readBytes(length) }

  private ensure(length: number): void {
    if (length > this.bytes.byteLength - this.offset) throw new Error('Truncated Java class file')
  }
}

function parseConstantPool(reader: ClassFileReader): ConstantPoolEntry[] {
  const count = reader.readU2()
  if (count < 1) throw new Error('Invalid Java class file constant-pool count')
  const pool: ConstantPoolEntry[] = new Array(count)
  for (let index = 1; index < count; index += 1) {
    const tag = reader.readU1()
    switch (tag) {
      case 1: {
        const length = reader.readU2()
        pool[index] = { tag, value: decodeModifiedUtf8(reader.readBytes(length)) }
        break
      }
      case 3:
      case 4:
        reader.skip(4)
        pool[index] = { tag }
        break
      case 5:
      case 6:
        reader.skip(8)
        pool[index] = { tag }
        if (index + 1 >= count) throw new Error('Invalid long/double constant-pool slot')
        index += 1
        pool[index] = { tag: 0 }
        break
      case 7:
        pool[index] = { tag, nameIndex: reader.readU2() }
        break
      case 8:
      case 16:
      case 19:
      case 20:
        reader.skip(2)
        pool[index] = { tag }
        break
      case 9:
      case 10:
      case 11:
      case 12:
      case 17:
      case 18:
        reader.skip(4)
        pool[index] = { tag }
        break
      case 15:
        reader.skip(3)
        pool[index] = { tag }
        break
      default:
        throw new Error(`Unsupported or invalid constant-pool tag: ${tag}`)
    }
  }
  return pool
}

function utf8(pool: ConstantPoolEntry[], index: number): string {
  const entry = pool[index]
  if (!entry || entry.tag !== 1) throw new Error('Invalid class-file UTF-8 constant-pool reference')
  return entry.value
}

function validateAttributes(reader: ClassFileReader, pool: ConstantPoolEntry[]): void {
  const count = reader.readU2()
  for (let i = 0; i < count; i += 1) {
    utf8(pool, reader.readU2())
    reader.skip(reader.readU4())
  }
}

function validateMembers(
  reader: ClassFileReader,
  pool: ConstantPoolEntry[],
  collectMethods = false,
): JavaClassFileMethod[] {
  const methods: JavaClassFileMethod[] = []
  const count = reader.readU2()
  for (let i = 0; i < count; i += 1) {
    const accessFlags = reader.readU2()
    const name = utf8(pool, reader.readU2())
    const descriptor = utf8(pool, reader.readU2())
    if (collectMethods) methods.push({
      accessFlags, name, descriptor,
      kind: name === '<init>' ? 'constructor' : name === '<clinit>' ? 'static-initializer' : 'method',
      isBridge: (accessFlags & 0x0040) !== 0,
      isSynthetic: (accessFlags & 0x1000) !== 0,
    })
    validateAttributes(reader, pool)
  }
  return methods
}

/**
 * Reads class identity from raw class-file bytes only. It validates the complete
 * class-file section layout and never loads, links, verifies or executes bytecode.
 */
export function inspectJavaClassFile(bytes: Uint8Array): JavaClassFileIdentity {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 10 || bytes.byteLength > MAX_CLASS_FILE_BYTES
    || bytes[0] !== 0xca || bytes[1] !== 0xfe || bytes[2] !== 0xba || bytes[3] !== 0xbe) {
    throw new Error('Invalid Java class file: bad header, truncated input, or size limit exceeded')
  }
  const reader = new ClassFileReader(bytes)
  reader.skip(8)
  const pool = parseConstantPool(reader)
  reader.skip(2) // access_flags
  const thisClassIndex = reader.readU2()
  reader.skip(2) // super_class
  const thisClass = pool[thisClassIndex]
  if (!thisClass || thisClass.tag !== 7) throw new Error('Invalid Java class this_class reference')
  const internalName = utf8(pool, thisClass.nameIndex)
  if (!internalName || internalName.startsWith('/') || internalName.endsWith('/')
    || internalName.includes('//') || internalName.includes('.') || internalName.includes(';')
    || internalName.includes('[') || internalName.includes(String.fromCharCode(0))) {
    throw new Error('Invalid JVM internal class name')
  }
  const interfaceCount = reader.readU2()
  reader.skip(interfaceCount * 2)
  validateMembers(reader, pool)
  const methods = validateMembers(reader, pool, true)
  validateAttributes(reader, pool)
  if (reader.position !== bytes.byteLength) throw new Error('Unexpected trailing bytes in Java class file')
  return {
    internalName,
    classId: calculateJaCoCoClassId(bytes),
    byteLength: bytes.byteLength,
    methods,
  }
}

/**
 * Correlates report classes with explicitly supplied raw class files.
 * CRC64 equality establishes bytecode identity only; it is not source provenance
 * or a cryptographic signature. Duplicate class names fail closed as ambiguous.
 */
export function verifyJaCoCoClassFiles(
  classes: readonly JavaCoverageClass[],
  classFiles: readonly { path: string; bytes: Uint8Array }[],
): JaCoCoClassFileVerification {
  const byName = new Map<string, Array<{ path: string; classId: string }>>()
  const invalidFiles: JaCoCoClassFileVerification['invalidFiles'] = []
  for (const file of classFiles) {
    try {
      const identity = inspectJavaClassFile(file.bytes)
      const entries = byName.get(identity.internalName) ?? []
      entries.push({ path: file.path, classId: identity.classId })
      byName.set(identity.internalName, entries)
    } catch (error) {
      invalidFiles.push({ path: file.path, reason: error instanceof Error ? error.message : 'Invalid class file' })
    }
  }
  const matches = classes.map(item => {
    const entries = byName.get(item.name) ?? []
    const reportClassId = typeof item.classId === 'string' ? item.classId.toLowerCase() : null
    const status: JaCoCoClassFileMatchStatus = !reportClassId ? 'missing-class-id'
      : entries.length === 0 ? 'missing-class-file'
      : entries.length > 1 ? 'ambiguous-class-file'
      : entries[0]!.classId === reportClassId ? 'matched' : 'class-id-mismatch'
    return {
      className: item.name,
      reportClassId,
      classFileId: entries.length === 1 ? entries[0]!.classId : null,
      status,
      paths: entries.map(entry => entry.path),
    }
  })
  return { matches, invalidFiles }
}
