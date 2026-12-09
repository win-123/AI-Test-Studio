/** Small Host-side primitives for protecting persisted secret references. */
export function createAsyncMutationLock() {
  let tail: Promise<void> = Promise.resolve()
  return async function withLock<T>(operation: () => Promise<T>): Promise<T> {
    const previous = tail
    let release!: () => void
    tail = new Promise<void>(resolve => { release = resolve })
    await previous
    try {
      return await operation()
    } finally {
      release()
    }
  }
}

/** Replace exact credential values before execution output is persisted or returned. */
export function redactKnownSecretValues(value: string, secrets: Iterable<string>): string {
  const candidates = [...new Set(secrets)].filter(secret => secret.length > 0).sort((a, b) => b.length - a.length)
  let output = value
  for (const secret of candidates) output = output.replaceAll(secret, '[REDACTED]')
  return output
}
