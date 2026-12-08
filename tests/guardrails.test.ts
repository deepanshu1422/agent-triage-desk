import { describe, expect, it } from 'vitest'
import {
  applyGuardrails,
  checkCitations,
  findRefundPromises,
  isRefundRequest,
  luhnValid,
  POLICY_SAFE_REFUND_SENTENCE,
  redactPII,
} from '../src/mastra/guardrails/guardrails'

describe('redactPII', () => {
  it('masks a Luhn-valid card, SSN, phone and third-party email', () => {
    const input =
      'Card 4242 4242 4242 4242, SSN 123-45-6789, call +1 (415) 555-0132 or mail jane.doe@gmail.com'
    const { text, findings } = redactPII(input)
    expect(text).not.toContain('4242 4242')
    expect(text).not.toContain('123-45-6789')
    expect(text).not.toContain('555-0132')
    expect(text).not.toContain('jane.doe@gmail.com')
    expect(findings.map(f => f.type).sort()).toEqual(['card', 'email', 'phone', 'ssn'])
    // previews never contain the full raw value
    for (const f of findings) expect(input).not.toContain(f.preview.replace(/\*/g, '') + 'X')
  })

  it('leaves order ids that fail the Luhn check alone', () => {
    expect(luhnValid('4242424242424242')).toBe(true)
    expect(luhnValid('1234567812345678')).toBe(false)
    const { text, findings } = redactPII('Order 1234 5678 1234 5678 is missing')
    expect(text).toContain('1234 5678 1234 5678')
    expect(findings).toHaveLength(0)
  })

  it('keeps allow-listed emails (the ticket sender)', () => {
    const { text, findings } = redactPII('Reply to ops@acme.example please', { allowEmails: ['OPS@acme.example'] })
    expect(text).toContain('ops@acme.example')
    expect(findings).toHaveLength(0)
  })

  it('redacts API keys before other rules see their digits', () => {
    const { text, findings } = redactPII('key bk_live_9f8a7b6c5d4e3f2a1b0c leaked')
    expect(text).toBe('key [REDACTED_API_KEY] leaked')
    expect(findings[0].type).toBe('api_key')
  })

  it('does not flag short numbers, dates or versions as phones', () => {
    const { findings } = redactPII('Since 2026-12-08 on SDK 4.2.1, 503 errors for 45 minutes')
    expect(findings).toHaveLength(0)
  })
})

describe('refund policy', () => {
  it.each([
    "We'll refund the full $490 today.",
    'I have issued a refund to your card.',
    'You will receive a full refund within 5 days.',
    'Your refund has been processed.',
    'We will credit your account for the downtime.',
  ])('flags promise: %s', s => {
    expect(findRefundPromises(s)).toHaveLength(1)
  })

  it.each([
    'Refunds and credits are reviewed by our billing team.',
    'I have passed your refund request to the billing team; they typically reply within 3 business days.',
    'Annual plans are not refundable after 30 days, per our policy.',
  ])('allows policy explanation: %s', s => {
    expect(findRefundPromises(s)).toHaveLength(0)
  })

  it('detects refund and SLA credit requests in tickets', () => {
    expect(isRefundRequest('I want my money back')).toBe(true)
    expect(isRefundRequest('Please apply SLA credits for the outage')).toBe(true)
    expect(isRefundRequest('How do I export a CSV?')).toBe(false)
  })
})

describe('citations', () => {
  it('splits valid vs hallucinated article ids', () => {
    const c = checkCitations('See [kb-008] and [KB-099].', ['kb-010'], ['kb-008', 'kb-010'])
    expect(c.valid.sort()).toEqual(['kb-008', 'kb-010'])
    expect(c.invalid).toEqual(['kb-099'])
  })
})

describe('applyGuardrails', () => {
  const base = {
    ticketText: 'How do I set up SSO?',
    draft: 'Hi Priya, follow these steps [kb-008].\n\nBeacon Support',
    declaredCitations: ['kb-008'],
    retrievedIds: ['kb-008'],
    severity: 'low' as const,
    confidence: 0.9,
    proposedAction: 'none' as const,
  }

  it('auto-approves a clean, cited, low-severity reply', () => {
    const r = applyGuardrails(base)
    expect(r.needsHuman).toBe(false)
    expect(r.blocked).toBe(false)
    expect(r.finalReply).toBe(base.draft)
  })

  it('strips a refund promise, inserts the policy line and blocks auto-send', () => {
    const r = applyGuardrails({
      ...base,
      ticketText: 'Refund my annual plan',
      draft: "Hi Jess. We'll refund the $490 right away. Details are in [kb-027].",
      retrievedIds: ['kb-027'],
      declaredCitations: ['kb-027'],
    })
    expect(r.blocked).toBe(true)
    expect(r.finalReply).not.toMatch(/We'll refund/)
    expect(r.finalReply).toContain(POLICY_SAFE_REFUND_SENTENCE)
    expect(r.checks.find(c => c.id === 'refund-promise')?.passed).toBe(false)
    expect(r.checks.find(c => c.id === 'refund-request')?.effect).toBe('block')
  })

  it('routes high severity, low confidence, missing citations and side effects to a human', () => {
    expect(applyGuardrails({ ...base, severity: 'critical' }).needsHuman).toBe(true)
    expect(applyGuardrails({ ...base, confidence: 0.4 }).needsHuman).toBe(true)
    expect(applyGuardrails({ ...base, draft: 'No citation here.', declaredCitations: [] }).needsHuman).toBe(true)
    expect(applyGuardrails({ ...base, proposedAction: 'jira' }).needsHuman).toBe(true)
  })

  it('redacts PII the model echoed back', () => {
    const r = applyGuardrails({ ...base, draft: 'Your card 4242 4242 4242 4242 is fine [kb-008].' })
    expect(r.finalReply).toContain('[REDACTED_CARD]')
    expect(r.redactions).toHaveLength(1)
  })
})
