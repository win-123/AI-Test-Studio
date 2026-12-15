const POLY64_REVERSED = 0xd800000000000000n
const MASK_64 = 0xffffffffffffffffn
const JAVA_8_MAJOR_VERSION = 52
const JAVA_9_MAJOR_VERSION = 53

const LOOKUP_TABLE = (() => {
  const table: bigint[] = []
  for (let value = 0; value < 0x100; value += 1) {
    let checksum = BigInt(value)
    for (let bit = 0; bit < 8; bit += 1) {
      checksum = (checksum & 1n) === 1n
        ? (checksum >> 1n) ^ POLY64_REVERSED
        : checksum >> 1n
    }
    table.push(checksum & MASK_64)
  }
  return table
})()

function updateChecksum(checksum: bigint, bytes: Uint8Array, start: number, end: number): bigint {
  let result = checksum
  for (let index = start; index < end; index += 1) {
    const lookupIndex = Number((result ^ BigInt(bytes[index]!)) & 0xffn)
    result = ((result >> 8n) ^ LOOKUP_TABLE[lookupIndex]!) & MASK_64
  }
  return result
}

/**
 * Calculates JaCoCo's class ID from raw JVM class-file bytes.
 *
 * This mirrors JaCoCo CRC64.classId, including its Java 9 early-access
 * compatibility rule. It does not load, verify, link, or execute the class.
 * CRC64 is an identity checksum, not a cryptographic authenticity proof.
 */
export function calculateJaCoCoClassId(bytes: Uint8Array): string {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 10
    || bytes[0] !== 0xca || bytes[1] !== 0xfe || bytes[2] !== 0xba || bytes[3] !== 0xbe) {
    throw new Error('Invalid Java class file: missing CAFEBABE header or truncated class-file header')
  }
  const constantPoolCount = (bytes[8]! << 8) | bytes[9]!
  if (constantPoolCount < 1) throw new Error('Invalid Java class file: constant-pool count must be positive')

  let checksum: bigint
  if (bytes[6] === 0 && bytes[7] === JAVA_9_MAJOR_VERSION) {
    checksum = updateChecksum(0n, bytes, 0, 7)
    checksum = updateChecksum(checksum, Uint8Array.of(JAVA_8_MAJOR_VERSION), 0, 1)
    checksum = updateChecksum(checksum, bytes, 8, bytes.byteLength)
  } else {
    checksum = updateChecksum(0n, bytes, 0, bytes.byteLength)
  }
  return checksum.toString(16).padStart(16, '0')
}

/** Compares a JaCoCo XML class ID with the identity computed from raw class bytes. */
export function matchesJaCoCoClassId(expectedClassId: string, bytes: Uint8Array): boolean {
  if (!/^[a-fA-F0-9]{16}$/.test(expectedClassId)) {
    throw new Error('Invalid JaCoCo class ID: expected 16 hexadecimal characters')
  }
  return calculateJaCoCoClassId(bytes) === expectedClassId.toLowerCase()
}
