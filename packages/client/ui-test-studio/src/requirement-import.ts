export interface RequirementDraft {
  title: string
  description: string
  acceptanceCriteria: string[]
  locator: string
  excerpt: string
}

const SENSITIVE_TEXT = /((?:"?(?:access_token|refresh_token|api_key|client_secret|password|passwd|secret|token)"?)\s*[=:]\s*"?)[^&\s,;"']+/ig
const BEARER_TOKEN = /\bBearer\s+[A-Za-z0-9._~+/=-]+/ig

function redactRequirementText(value: string): string {
  return value.replace(BEARER_TOKEN, 'Bearer [REDACTED]').replace(SENSITIVE_TEXT, '$1[REDACTED]')
}

function cleanMarkdown(value: string): string {
  return redactRequirementText(value
    .replace(/\r\n?/g, '\n')
    .replace(/\s+$/gm, '')
    .trim())
}

/**
 * Split a Markdown or plain-text requirement document into reviewable drafts.
 * Only level-two headings start separate requirements; without them the whole
 * document becomes one draft. Bullet lines become acceptance criteria, while
 * code-fenced examples are retained in the description and never parsed as
 * headings or criteria. Sensitive token-like text is redacted before storage.
 */
export function parseRequirementDocument(content: string, filename: string): RequirementDraft[] {
  if (!content.trim()) return []
  const lines = content.replace(/\r\n?/g, '\n').split('\n')
  const headings: Array<{ line: number; title: string }> = []
  let inFence = false
  let fence = ''
  for (const [index, line] of lines.entries()) {
    const marker = /^\s*(\x60{3,}|~{3,})/.exec(line)?.[1]
    if (marker) {
      if (!inFence) { inFence = true; fence = marker.slice(0, 3) }
      else if (marker.startsWith(fence)) inFence = false
      continue
    }
    if (inFence) continue
    const heading = /^##\s+(.+?)\s*#*\s*$/.exec(line)
    if (heading?.[1]) headings.push({ line: index, title: heading[1].trim() })
  }

  const sections = headings.length
    ? headings.map((heading, index) => ({
        title: heading.title,
        start: heading.line,
        end: headings[index + 1]?.line ?? lines.length,
      }))
    : [{ title: filename.replace(/\.[^.]+$/, '') || 'Imported requirement', start: 0, end: lines.length }]

  return sections.slice(0, 100).map((section, index) => {
    const bodyLines = lines.slice(section.start + (headings.length ? 1 : 0), section.end)
    const criteria: string[] = []
    const description: string[] = []
    let fenced = false
    let fenceMarker = ''
    for (const line of bodyLines) {
      const marker = /^\s*(\x60{3,}|~{3,})/.exec(line)?.[1]
      if (marker) {
        if (!fenced) { fenced = true; fenceMarker = marker.slice(0, 3) }
        else if (marker.startsWith(fenceMarker)) fenced = false
        description.push(line)
        continue
      }
      if (!fenced) {
        const bullet = /^\s*(?:[-*+]\s+|\d+[.)]\s+)(.+)$/.exec(line)
        if (bullet?.[1]) { criteria.push(cleanMarkdown(bullet[1])); continue }
      }
      description.push(line)
    }
    const excerpt = cleanMarkdown([section.title, ...bodyLines].join('\n')).slice(0, 4000)
    return {
      title: cleanMarkdown(section.title).slice(0, 240) || 'Imported requirement ' + (index + 1),
      description: cleanMarkdown(description.join('\n')).slice(0, 8000),
      acceptanceCriteria: criteria.filter(Boolean).slice(0, 100).map(value => value.slice(0, 2000)),
      locator: 'L' + (section.start + 1),
      excerpt,
    }
  }).filter(item => item.title.length > 0 || item.description.length > 0 || item.acceptanceCriteria.length > 0)
}
