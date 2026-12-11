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

/** Detect unresolved $secret references anywhere in a JSON-shaped value. */
export function hasUnavailableSecretReference(
  value: unknown,
  secrets: { get(id: string): unknown },
): boolean {
  if (Array.isArray(value)) return value.some(item => hasUnavailableSecretReference(item, secrets))
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  if (typeof record.$secret === 'string' && !secrets.get(record.$secret)) return true
  if (typeof record.secretRef === 'string' && !secrets.get(record.secretRef)) return true
  return Object.values(record).some(item => hasUnavailableSecretReference(item, secrets))
}

/** Replace exact credential values before execution output is persisted or returned. */
export function redactKnownSecretValues(value: string, secrets: Iterable<string>): string {
  const candidates = [...new Set(secrets)].filter(secret => secret.length > 0).sort((a, b) => b.length - a.length)
  let output = ''
  for (let index = 0; index < value.length;) {
    const matched = candidates.find(secret => value.startsWith(secret, index))
    if (matched) {
      output += '[REDACTED]'
      index += matched.length
    } else {
      output += value[index]
      index += 1
    }
  }
  return output
}
