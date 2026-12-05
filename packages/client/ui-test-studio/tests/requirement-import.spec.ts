import { describe, expect, it } from 'vitest'
import { parseRequirementDocument } from '../src/requirement-import.js'

describe('parseRequirementDocument', () => {
  it('splits level-two headings into requirements and extracts bullet acceptance criteria', () => {
    const drafts = parseRequirementDocument(`# Payment service

## Create payment
A user can create a payment from the checkout page.
- The amount must be positive.
- The payment receives a unique identifier.

## Query payment
A user can query an existing payment.
- Unknown identifiers return not found.
`, 'payments.md')

    expect(drafts).toHaveLength(2)
    expect(drafts[0]).toMatchObject({
      title: 'Create payment',
      description: 'A user can create a payment from the checkout page.',
      acceptanceCriteria: ['The amount must be positive.', 'The payment receives a unique identifier.'],
      locator: 'L3',
    })
    expect(drafts[1]!.title).toBe('Query payment')
  })

  it('does not parse headings or bullets inside fenced examples', () => {
    const drafts = parseRequirementDocument(`## Create payment
Description.

\`\`\`json
## Not a requirement
- Not an acceptance criterion
\`\`\`
- Real acceptance criterion
`, 'payment.md')

    expect(drafts).toHaveLength(1)
    expect(drafts[0]!.acceptanceCriteria).toEqual(['Real acceptance criterion'])
  })

  it('redacts token-like values from descriptions and source excerpts', () => {
    const drafts = parseRequirementDocument('## Authentication\nUse access_token=top-secret, Authorization: Bearer abc.def.ghi, and JSON {\"password\":\"json-secret\"}.', 'auth.md')
    expect(drafts[0]!.description).not.toContain('top-secret')
    expect(drafts[0]!.excerpt).not.toContain('abc.def.ghi')
    expect(drafts[0]!.excerpt).not.toContain('json-secret')
    expect(drafts[0]!.description).toContain('[REDACTED]')
  })

  it('ignores empty files', () => {
    expect(parseRequirementDocument('', 'empty.md')).toEqual([])
  })

  it('creates one draft from plain text without Markdown headings', () => {
    const drafts = parseRequirementDocument('The system must reconcile a payment.', 'reconciliation.txt')
    expect(drafts).toHaveLength(1)
    expect(drafts[0]!.title).toBe('reconciliation')
    expect(drafts[0]!.description).toBe('The system must reconcile a payment.')
  })
})
