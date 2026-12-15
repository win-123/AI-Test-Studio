import { describe, expect, it } from 'vitest'
import { calculateJaCoCoClassId, matchesJaCoCoClassId } from '../src/jacoco-class-id.js'

function minimalClassFile(majorVersion: number): Uint8Array {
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
    0x00, 0x21, 0x00, 0x02, 0x00, 0x04,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  ])
}

describe('calculateJaCoCoClassId', () => {
  it('matches a fixed CRC64 vector for a Java 8 class-file byte sequence', () => {
    expect(calculateJaCoCoClassId(minimalClassFile(52))).toBe('e5445897b58e333b')
  })

  it('applies JaCoCo Java 9 early-access class-version normalization', () => {
    expect(calculateJaCoCoClassId(minimalClassFile(53))).toBe('60840000935011cd')
    expect(calculateJaCoCoClassId(minimalClassFile(53))).toBe(calculateJaCoCoClassId(minimalClassFile(52)))
  })

  it('does not normalize other class-file versions', () => {
    expect(calculateJaCoCoClassId(minimalClassFile(54))).toBe('dda45897b58c91b1')
  })

  it('rejects non-class files, truncated headers, and empty constant pools', () => {
    expect(() => calculateJaCoCoClassId(new Uint8Array())).toThrow(/Invalid Java class file/)
    expect(() => calculateJaCoCoClassId(Uint8Array.from([0xca, 0xfe, 0xba, 0xbe]))).toThrow(/Invalid Java class file/)
    const invalid = minimalClassFile(52)
    invalid[8] = 0
    invalid[9] = 0
    expect(() => calculateJaCoCoClassId(invalid)).toThrow(/constant-pool count/)
  })

  it('compares XML class IDs with raw class bytes without treating CRC64 as a signature', () => {
    const bytes = minimalClassFile(52)
    expect(matchesJaCoCoClassId('60840000935011CD', bytes)).toBe(true)
    expect(matchesJaCoCoClassId('0000000000000000', bytes)).toBe(false)
    expect(() => matchesJaCoCoClassId('invalid', bytes)).toThrow(/Invalid JaCoCo class ID/)
  })

  it('does not mutate the caller-provided class bytes', () => {
    const bytes = minimalClassFile(53)
    const original = [...bytes]
    calculateJaCoCoClassId(bytes)
    expect([...bytes]).toEqual(original)
  })
})
