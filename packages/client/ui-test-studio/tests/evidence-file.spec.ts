import type { FileHandle } from 'node:fs/promises'
import { describe, expect, it, vi } from 'vitest'
import { readBoundedEvidence } from '../src/evidence-file.js'

describe('readBoundedEvidence', () => {
  it('detects bytes appended after the caller checked the original file size', async () => {
    const maxBytes = 8
    // Simulate a file that was 4 bytes at stat() time and grows before/during
    // the read. The helper must stop after observing only maxBytes + 1 bytes.
    const grown = Buffer.from('abcdefghijklmnop')
    const requestedLengths: number[] = []
    const read = vi.fn(async (buffer: Buffer, offset: number, length: number, position: number) => {
      requestedLengths.push(length)
      const bytesRead = Math.min(length, grown.length - position)
      if (bytesRead > 0) grown.copy(buffer, offset, position, position + bytesRead)
      return { bytesRead, buffer }
    })
    const handle = { read } as unknown as Pick<FileHandle, 'read'>

    const bytes = await readBoundedEvidence(handle, maxBytes)

    expect(bytes).toEqual(Buffer.from('abcdefghi'))
    expect(bytes.length).toBe(maxBytes + 1)
    expect(read).toHaveBeenCalledTimes(1)
    expect(requestedLengths[0]).toBe(maxBytes + 1)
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
