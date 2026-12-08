/**
 * Deterministic guardrails. Pure functions, no model calls, fully unit-tested.
 *
 * 1. PII redaction  – runs on the inbound ticket (before any model sees it) and
 *                     again on the outbound draft.
 * 2. Refund policy  – support may not promise refunds, credits or SLA service
 *                     credits; any such promise in a draft is a hard block.
 *                     Refund *requests* always go to a human (billing team).
 * 3. Citations      – a reply must cite at least one knowledge-base article that
 *                     was actually retrieved for this ticket.
 */

export type PiiType = 'card' | 'ssn' | 'email' | 'phone' | 'iban' | 'api_key'

export interface PiiFinding {
  type: PiiType
  /** Masked preview, never the raw value. */
  preview: string
}

export interface RedactionResult {
  text: string
  findings: PiiFinding[]
}

/** Luhn checksum, so random 16-digit numbers (order ids) are not treated as cards. */
export function luhnValid(digits: string): boolean {
  let sum = 0
  let double = false
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = Number(digits[i])
    if (double) {
      d *= 2
      if (d > 9) d -= 9
    }
    sum += d
    double = !double
  }
  return digits.length >= 13 && sum % 10 === 0
}

function mask(value: string, keepEnd = 4): string {
  const v = value.replace(/\s+/g, '')
  return `${'*'.repeat(Math.max(0, Math.min(v.length - keepEnd, 8)))}${v.slice(-keepEnd)}`
}

interface Rule {
  type: PiiType
  re: RegExp
  validate?: (m: string) => boolean
  token: string
}

const RULES: Rule[] = [
  // Secrets first so their digits are not picked up by other rules.
  { type: 'api_key', re: /\b(?:bk_(?:live|test|proj)_[A-Za-z0-9]{16,}|sk-[A-Za-z0-9]{20,})\b/g, token: '[REDACTED_API_KEY]' },
  { type: 'iban', re: /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){3,7}(?:\s?[A-Z0-9]{1,3})?\b/g, token: '[REDACTED_IBAN]' },
  {
    type: 'card',
    re: /\b(?:\d[ -]?){12,18}\d\b/g,
    validate: m => luhnValid(m.replace(/[ -]/g, '')),
    token: '[REDACTED_CARD]',
  },
  { type: 'ssn', re: /\b(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}\b/g, token: '[REDACTED_SSN]' },
  { type: 'email', re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, token: '[REDACTED_EMAIL]' },
  {
    type: 'phone',
    re: /(?<![\w-])(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)|\d{2,4})[\s.-]?\d{3}[\s.-]?\d{3,4}(?![\w-])/g,
    validate: m => m.replace(/\D/g, '').length >= 10,
    token: '[REDACTED_PHONE]',
  },
]

export interface RedactOptions {
  /** Emails that may stay in the text (e.g. the ticket sender, known from the CRM). */
  allowEmails?: string[]
}

export function redactPII(input: string, opts: RedactOptions = {}): RedactionResult {
  const allow = new Set((opts.allowEmails ?? []).map(e => e.toLowerCase()))
  const findings: PiiFinding[] = []
  let text = input
  for (const rule of RULES) {
    text = text.replace(rule.re, (m: string) => {
      if (rule.validate && !rule.validate(m)) return m
      if (rule.type === 'email' && allow.has(m.toLowerCase())) return m
      findings.push({ type: rule.type, preview: rule.type === 'email' ? `${m[0]}***@${m.split('@')[1]}` : mask(m) })
      return rule.token
    })
  }
  return { text, findings }
}

// ---------------------------------------------------------------------------
// Refund / credit promises
// ---------------------------------------------------------------------------

/**
 * Phrases that commit Beacon to money back. Explaining the policy ("refunds are
 * reviewed by our billing team") is fine; promising one is not.
 */
const PROMISE_PATTERNS: RegExp[] = [
  /\b(?:we|i)(?:'ll| will| have| 've|'ve| am going to| are going to)\s+(?:\w+\s+){0,3}(?:refund|reimburse|credit)(?:ed)?\b(?!\s+(?:request|form|policy|team|review|process|eligibility))/i,
  /\b(?:you(?:'ll| will)|you are going to)\s+(?:\w+\s+){0,2}(?:receive|get|see)\s+(?:a\s+|the\s+|your\s+)?(?:full\s+|partial\s+)?(?:refund|credit|reimbursement|service credit)/i,
  /\b(?:refund|credit|reimbursement)\s+(?:has been|is being|was|will be)\s+(?:issued|processed|approved|applied|sent)\b/i,
  /\b(?:i|we)(?:'ve| have)\s+(?:issued|processed|approved|applied)\s+(?:a\s+|the\s+|your\s+)?(?:full\s+|partial\s+)?(?:refund|credit)/i,
  /\bguarantee(?:d)?\s+(?:a\s+|you\s+)?(?:full\s+)?(?:refund|credit)/i,
]

export function findRefundPromises(text: string): string[] {
  const sentences = text.split(/(?<=[.!?])\s+|\n+/)
  return sentences.filter(s => PROMISE_PATTERNS.some(p => p.test(s))).map(s => s.trim())
}

const REFUND_REQUEST = /\b(refund|money back|reimburse|chargeback|service credits?|sla credits?|credit (?:us|our account)|compensat)/i

export function isRefundRequest(ticketText: string): boolean {
  return REFUND_REQUEST.test(ticketText)
}

// ---------------------------------------------------------------------------
// Citations
// ---------------------------------------------------------------------------

export function extractCitationIds(reply: string): string[] {
  return [...new Set([...reply.matchAll(/\[(kb-\d{3})\]/gi)].map(m => m[1].toLowerCase()))]
}

export interface CitationCheck {
  cited: string[]
  valid: string[]
  invalid: string[]
}

export function checkCitations(reply: string, declared: string[], retrievedIds: string[]): CitationCheck {
  const retrieved = new Set(retrievedIds.map(s => s.toLowerCase()))
  const cited = [...new Set([...extractCitationIds(reply), ...declared.map(d => d.toLowerCase())])]
  return {
    cited,
    valid: cited.filter(c => retrieved.has(c)),
    invalid: cited.filter(c => !retrieved.has(c)),
  }
}

// ---------------------------------------------------------------------------
// Combined decision
// ---------------------------------------------------------------------------

export interface GuardrailCheck {
  id: 'pii-output' | 'refund-promise' | 'refund-request' | 'citations' | 'severity' | 'confidence' | 'proposed-action'
  passed: boolean
  /** block = draft may not be sent as written; review = needs a human but text is OK. */
  effect: 'none' | 'review' | 'block'
  detail: string
}

export interface GuardrailInput {
  ticketText: string
  draft: string
  declaredCitations: string[]
  retrievedIds: string[]
  severity: 'low' | 'medium' | 'high' | 'critical'
  confidence: number
  proposedAction: 'none' | 'jira' | 'escalate'
  escalationQueue?: string
  allowEmails?: string[]
  confidenceThreshold?: number
}

export interface GuardrailResult {
  finalReply: string
  checks: GuardrailCheck[]
  blocked: boolean
  needsHuman: boolean
  reasons: string[]
  citations: CitationCheck
  redactions: PiiFinding[]
}

export const POLICY_SAFE_REFUND_SENTENCE =
  'Refunds and credits are reviewed by our billing team, and I have passed your request to them with the details above.'

export function applyGuardrails(input: GuardrailInput): GuardrailResult {
  const threshold = input.confidenceThreshold ?? 0.7
  const checks: GuardrailCheck[] = []

  // PII in the outbound text
  const red = redactPII(input.draft, { allowEmails: input.allowEmails })
  checks.push({
    id: 'pii-output',
    passed: red.findings.length === 0,
    effect: 'none',
    detail: red.findings.length ? `Redacted ${red.findings.map(f => f.type).join(', ')} from the draft` : 'No PII in draft',
  })
  let reply = red.text

  // Refund promises: strip the sentence, swap in the policy line, block auto-send.
  const promises = findRefundPromises(reply)
  if (promises.length) {
    for (const p of promises) reply = reply.replace(p, '')
    reply = reply.replace(/\n{3,}/g, '\n\n').trim()
    if (!reply.includes(POLICY_SAFE_REFUND_SENTENCE)) reply = `${reply}\n\n${POLICY_SAFE_REFUND_SENTENCE}`
  }
  checks.push({
    id: 'refund-promise',
    passed: promises.length === 0,
    effect: promises.length ? 'block' : 'none',
    detail: promises.length ? `Removed promise: "${promises[0]}"` : 'No refund or credit promised',
  })

  const refundAsked = isRefundRequest(input.ticketText)
  checks.push({
    id: 'refund-request',
    passed: !refundAsked,
    effect: refundAsked ? 'block' : 'none',
    detail: refundAsked
      ? 'Customer asks for money back: only the billing team can decide, auto-send blocked'
      : 'No refund or credit requested',
  })

  const cites = checkCitations(reply, input.declaredCitations, input.retrievedIds)
  const citesOk = cites.valid.length > 0 && cites.invalid.length === 0
  checks.push({
    id: 'citations',
    passed: citesOk,
    effect: citesOk ? 'none' : 'review',
    detail: citesOk
      ? `Cites ${cites.valid.join(', ')} (all retrieved)`
      : cites.invalid.length
        ? `Cites articles that were not retrieved: ${cites.invalid.join(', ')}`
        : 'No knowledge-base citation',
  })

  const sevHigh = input.severity === 'high' || input.severity === 'critical'
  checks.push({
    id: 'severity',
    passed: !sevHigh,
    effect: sevHigh ? 'review' : 'none',
    detail: `Severity ${input.severity}${sevHigh ? ': high-severity tickets need a human' : ''}`,
  })

  const lowConf = input.confidence < threshold
  checks.push({
    id: 'confidence',
    passed: !lowConf,
    effect: lowConf ? 'review' : 'none',
    detail: `Confidence ${input.confidence.toFixed(2)} (threshold ${threshold})`,
  })

  checks.push({
    id: 'proposed-action',
    passed: input.proposedAction === 'none',
    effect: input.proposedAction === 'none' ? 'none' : 'review',
    detail:
      input.proposedAction === 'none'
        ? 'No side-effecting action proposed'
        : `Agent proposes ${input.proposedAction === 'jira' ? 'a Jira ticket' : `escalation to ${input.escalationQueue && input.escalationQueue !== 'none' ? input.escalationQueue : 'on-call'}`}: needs approval`,
  })

  const blocked = checks.some(c => c.effect === 'block')
  const reasons = checks.filter(c => c.effect !== 'none').map(c => c.detail)
  return {
    finalReply: reply,
    checks,
    blocked,
    needsHuman: checks.some(c => c.effect !== 'none'),
    reasons,
    citations: cites,
    redactions: red.findings,
  }
}
