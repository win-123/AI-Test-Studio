import { describe, expect, it } from 'vitest'
import { calculateJaCoCoClassId } from '../src/jacoco-class-id.js'

function minimalClassFile(majorVersion: number): Uint8Array {
  return Uint8Array.from([
    0xca, 0xfe, 0xba, 0xbe,
    0x00, 0x00,
    (majorVersion >>> 8) & 0xff, majorVersion & 0xff,
    0x00, 0x01,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  ])
}

describe('calculateJaCoCoClassId', () => {
  it('matches a fixed CRC64 vector for a Java 8 class-file byte sequence', () => {
    expect(calculateJaCoCoClassId(minimalClassFile(52))).toBe('60840000935011cd')
  })

  it('applies JaCoCo Java 9 early-access class-version normalization', () => {
    expect(calculateJaCoCoClassId(minimalClassFile(53))).toBe('60840000935011cd')
    expect(calculateJaCoCoClassId(minimalClassFile(53))).toBe(calculateJaCoCoClassId(minimalClassFile(52)))
  })

  it('does not normalize other class-file versions', () => {
    expect(calculateJaCoCoClassId(minimalClassFile(54))).toBe('61c10000935011cd')
  })

  it('rejects non-class files, truncated headers, and empty constant pools', () => {
    expect(() => calculateJaCoCoClassId(new Uint8Array())).toThrow(/Invalid Java class file/)
    expect(() => calculateJaCoCoClassId(Uint8Array.from([0xca, 0xfe, 0xba, 0xbe]))).toThrow(/Invalid Java class file/)
    const invalid = minimalClassFile(52)
    invalid[8] = 0
    invalid[9] = 0
    expect(() => calculateJaCoCoClassId(invalid)).toThrow(/constant-pool count/)
  })

  it('does not mutate the caller-provided class bytes', () => {
    const bytes = minimalClassFile(53)
    const original = [...bytes]
    calculateJaCoCoClassId(bytes)
    expect([...bytes]).toEqual(original)
  })
})
