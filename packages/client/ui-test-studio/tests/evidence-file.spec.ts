import type { FileHandle } from 'node:fs/promises'
import { describe, expect, it, vi } from 'vitest'
import { getEvidenceOpenFlags, readBoundedEvidence } from '../src/evidence-file.js'

describe('getEvidenceOpenFlags', () => {
  it('combines read-only and no-follow flags when the platform supports them', () => {
    expect(getEvidenceOpenFlags(0x01, 0x02)).toBe(0x03)
  })

  it('refuses evidence opens when the platform has no no-follow flag', () => {
    expect(getEvidenceOpenFlags(0x01, undefined)).toBeUndefined()
  })
})

describe('readBoundedEvidence', () => {
  it('detects bytes appended after the caller checked the original file size', async () => {
    const maxBytes = 64 * 1024 + 8
    // The file starts at exactly one chunk (the size observed by stat()).
    // Append more bytes after the first read to simulate concurrent growth.
    let contents = Buffer.alloc(64 * 1024, 0x61)
    const requestedLengths: number[] = []
    const read = vi.fn(async (buffer: Buffer, offset: number, length: number, position: number) => {
      requestedLengths.push(length)
      const bytesRead = Math.min(length, contents.length - position)
      if (bytesRead > 0) contents.copy(buffer, offset, position, position + bytesRead)
      if (requestedLengths.length === 1) contents = Buffer.concat([contents, Buffer.alloc(16, 0x62)])
      return { bytesRead, buffer }
    })
    const handle = { read } as unknown as Pick<FileHandle, 'read'>

    const bytes = await readBoundedEvidence(handle, maxBytes)

    expect(bytes.length).toBe(maxBytes + 1)
    expect(bytes.subarray(0, 64 * 1024)).toEqual(Buffer.alloc(64 * 1024, 0x61))
    expect(bytes.subarray(64 * 1024)).toEqual(Buffer.alloc(9, 0x62))
    expect(read).toHaveBeenCalledTimes(2)
    expect(requestedLengths).toEqual([64 * 1024, 9])
  })

  it('returns a short file without padding it to the configured limit', async () => {
    const contents = Buffer.from('tiny')
    const read = vi.fn(async (buffer: Buffer, offset: number, length: number, position: number) => {
      const bytesRead = Math.min(length, contents.length - position)
      if (bytesRead > 0) contents.copy(buffer, offset, position, position + bytesRead)
      return { bytesRead, buffer }
    })
    const handle = { read } as unknown as Pick<FileHandle, 'read'>

    await expect(readBoundedEvidence(handle, 1024)).resolves.toEqual(contents)
    expect(read).toHaveBeenCalledTimes(2)
  })
})
