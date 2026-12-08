import { z } from 'zod'

export const CATEGORIES = ['outage', 'bug', 'billing', 'how-to', 'account-access', 'feature-request', 'security'] as const
export const SEVERITIES = ['low', 'medium', 'high', 'critical'] as const
export const SENTIMENTS = ['positive', 'neutral', 'negative', 'angry'] as const

/**
 * Same rubric the labelled eval set was annotated with (data/LABELING.md).
 * Only the definitions are used here; the worked examples in LABELING.md come
 * from the eval set and are deliberately kept out of the prompt.
 */
export const RUBRIC = `- category: outage = Beacon service unavailable or data not arriving/processing broadly (ingestion, dashboards down), usually matches a status-page incident; bug = a specific feature behaves incorrectly for this customer; billing = invoices, charges, refunds, credits, plan or seat changes; how-to = asking how to use or configure something that works as designed; account-access = login, SSO lockout, 2FA, invites, permissions preventing access; feature-request = asking for capability that does not exist; security = leaked/compromised credentials, suspicious access, vulnerability reports.
- severity: critical = production data loss/outage for the customer, or active security exposure; high = core workflow blocked with no workaround, or a person blocked from access with a time-sensitive need, or an Enterprise customer blocked; medium = degraded behaviour with a workaround, billing disputes and money questions, partial bugs; low = how-to questions, feature requests, cosmetic issues.
- sentiment: angry = hostile, threats to churn/escalate, shouting; negative = frustrated or disappointed but civil; neutral = matter-of-fact; positive = friendly, thankful.`

export const classificationSchema = z.object({
  category: z.enum(CATEGORIES),
  severity: z.enum(SEVERITIES),
  sentiment: z.enum(SENTIMENTS),
  confidence: z.number().min(0).max(1).describe('Your confidence in the category and severity, 0-1'),
  summary: z.string().describe('One sentence: what the customer needs'),
  searchQuery: z.string().describe('A short help-center search query for this issue'),
})
export type Classification = z.infer<typeof classificationSchema>

export const batchClassificationSchema = z.object({
  results: z.array(classificationSchema.extend({ id: z.string() })),
})

export const draftSchema = z.object({
  reply: z
    .string()
    .describe('Customer-facing reply in plain text. Cite help articles inline as [kb-NNN]. Sign off as "Beacon Support".'),
  citations: z.array(z.string()).describe('Article ids cited in the reply, e.g. ["kb-008"]'),
  confidence: z.number().min(0).max(1).describe('Confidence that this reply fully and correctly resolves or progresses the ticket'),
  proposedAction: z.enum(['none', 'jira', 'escalate']),
  escalationQueue: z
    .enum(['none', 'on-call', 'billing', 'security', 'account-recovery', 'csm'])
    .describe('Queue for proposedAction "escalate"; "none" otherwise'),
  actionSummary: z.string().describe('If proposedAction is not none: one line for the Jira summary or escalation reason; else empty'),
  internalNote: z.string().describe('Short note for the human reviewer: what you checked and why you chose this action'),
})
export type Draft = z.infer<typeof draftSchema>
