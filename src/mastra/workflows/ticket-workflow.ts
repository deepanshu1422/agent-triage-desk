/**
 * ticketWorkflow
 *
 *   redact-input → classify → retrieve → draft → guardrail
 *        → branch( needsHuman ? human-review (suspend/resume) : auto-approve )
 *        → finalize (runs approved side effects: Jira ticket / escalation)
 *
 * The model is only called in `classify` and `draft`. Everything that decides
 * whether a reply can go out (PII, refund policy, citations, severity,
 * confidence, proposed side effects) is deterministic code in `guardrail`.
 */
import { createStep, createWorkflow } from '@mastra/core/workflows'
import { z } from 'zod'
import { classificationSchema, draftSchema, type Classification } from '../agents/schemas'
import { applyGuardrails, redactPII } from '../guardrails/guardrails'
import { knowledgeBase } from '../rag/instance'
import { createJiraTicket, escalateToHuman, kbHitSchema } from '../tools'

export const ticketSchema = z.object({
  id: z.string(),
  customerId: z.string(),
  from: z.object({ name: z.string(), email: z.string() }),
  subject: z.string(),
  body: z.string(),
  channel: z.string().default('email'),
  receivedAt: z.string().optional(),
})
export type Ticket = z.infer<typeof ticketSchema>

const piiFindingSchema = z.object({ type: z.string(), preview: z.string() })

// ---------------------------------------------------------------------------

const redactInput = createStep({
  id: 'redact-input',
  description: 'Mask card numbers, SSNs, phone numbers, third-party emails and secrets before any model sees the ticket.',
  inputSchema: ticketSchema,
  outputSchema: z.object({
    ticketId: z.string(),
    customerId: z.string(),
    firstName: z.string(),
    subject: z.string(),
    text: z.string(),
    piiFindings: z.array(piiFindingSchema),
  }),
  execute: async ({ inputData: t }) => {
    const subject = redactPII(t.subject, { allowEmails: [t.from.email] })
    const body = redactPII(t.body, { allowEmails: [t.from.email] })
    return {
      ticketId: t.id,
      customerId: t.customerId,
      firstName: t.from.name.split(' ')[0],
      subject: subject.text,
      text: body.text,
      piiFindings: [...subject.findings, ...body.findings],
    }
  },
})

const classify = createStep({
  id: 'classify',
  description: 'Category, severity, sentiment and confidence via the classifier agent (structured output).',
  inputSchema: redactInput.outputSchema,
  outputSchema: classificationSchema,
  execute: async ({ inputData, mastra }) => {
    const agent = mastra.getAgent('classifierAgent')
    const res = await agent.generate(
      `Classify this support ticket.\n\nSubject: ${inputData.subject}\n\n${inputData.text}`,
      { structuredOutput: { schema: classificationSchema } },
    )
    return res.object as Classification
  },
})

const retrieve = createStep({
  id: 'retrieve',
  description: 'Vector search over the help center (FastEmbed + LibSQLVector), best section per article.',
  inputSchema: classificationSchema,
  outputSchema: z.object({ query: z.string(), hits: z.array(kbHitSchema) }),
  execute: async ({ inputData, getStepResult }) => {
    const ticket = getStepResult(redactInput)
    const query = `${inputData.searchQuery}. ${ticket.subject}`
    return { query, hits: await knowledgeBase.search(query, 4) }
  },
})

const toolCallRecord = z.object({
  toolName: z.string(),
  args: z.any(),
  result: z.any(),
})

const draft = createStep({
  id: 'draft',
  description: 'Triage agent drafts a cited reply. Read-only tools only (CRM, status page, KB); per-customer memory thread.',
  inputSchema: retrieve.outputSchema,
  outputSchema: z.object({
    draft: draftSchema,
    toolCalls: z.array(toolCallRecord),
    steps: z.number(),
  }),
  execute: async ({ inputData, getStepResult, mastra }) => {
    const ticket = getStepResult(redactInput)
    const cls = getStepResult(classify)
    const excerpts = inputData.hits
      .map(h => `[${h.articleId}] ${h.title} > ${h.section} (${h.url})\n${h.snippet}`)
      .join('\n\n')
    const prompt = `New ticket ${ticket.ticketId} from ${ticket.firstName} (customerId ${ticket.customerId}).
Subject: ${ticket.subject}

${ticket.text}

Triage: category=${cls.category}, severity=${cls.severity}, sentiment=${cls.sentiment}. ${cls.summary}

Help-center excerpts retrieved for this ticket:
${excerpts}

Look up the customer (and the status page if relevant), then draft the reply.`

    const agent = mastra.getAgent('triageAgent')
    const res = await agent.generate(prompt, {
      memory: { resource: ticket.customerId, thread: `customer-${ticket.customerId}` },
      activeTools: ['searchKnowledgeBase', 'lookupCustomer', 'checkStatusPage'],
      structuredOutput: { schema: draftSchema },
      maxSteps: 5,
    })

    const toolCalls: z.infer<typeof toolCallRecord>[] = []
    for (const step of res.steps ?? []) {
      for (const tr of (step as any).toolResults ?? []) {
        const p = tr.payload ?? tr
        toolCalls.push({ toolName: p.toolName, args: p.args ?? p.input, result: p.result ?? p.output })
      }
    }
    return { draft: res.object as z.infer<typeof draftSchema>, toolCalls, steps: res.steps?.length ?? 0 }
  },
})

const guardrailOutput = z.object({
  finalReply: z.string(),
  blocked: z.boolean(),
  needsHuman: z.boolean(),
  reasons: z.array(z.string()),
  checks: z.array(
    z.object({ id: z.string(), passed: z.boolean(), effect: z.enum(['none', 'review', 'block']), detail: z.string() }),
  ),
  citations: z.object({ cited: z.array(z.string()), valid: z.array(z.string()), invalid: z.array(z.string()) }),
  redactions: z.array(piiFindingSchema),
  proposedAction: z.enum(['none', 'jira', 'escalate']),
  escalationQueue: z.string().optional(),
  actionSummary: z.string(),
  internalNote: z.string(),
})

const guardrail = createStep({
  id: 'guardrail',
  description: 'Deterministic policy checks: PII, refund promises/requests, citations, severity, confidence, side effects.',
  inputSchema: draft.outputSchema,
  outputSchema: guardrailOutput,
  execute: async ({ inputData, getStepResult, getInitData }) => {
    const init = getInitData() as Ticket
    const cls = getStepResult(classify)
    const hits = getStepResult(retrieve).hits
    const toolHits = inputData.toolCalls
      .filter(t => t.toolName === 'searchKnowledgeBase')
      .flatMap(t => (t.result?.hits ?? []).map((h: any) => h.articleId))
    const d = inputData.draft
    const g = applyGuardrails({
      ticketText: `${init.subject}\n${init.body}`,
      draft: d.reply,
      declaredCitations: d.citations,
      retrievedIds: [...hits.map(h => h.articleId), ...toolHits],
      severity: cls.severity,
      confidence: Math.min(cls.confidence, d.confidence),
      proposedAction: d.proposedAction,
      escalationQueue: d.escalationQueue,
      allowEmails: [init.from.email],
    })
    return {
      ...g,
      proposedAction: d.proposedAction,
      escalationQueue: d.escalationQueue,
      actionSummary: d.actionSummary,
      internalNote: d.internalNote,
    }
  },
})

const decisionSchema = z.object({
  approved: z.boolean(),
  mode: z.enum(['auto', 'human']),
  reviewer: z.string(),
  finalReply: z.string(),
  note: z.string().optional(),
})

const humanReview = createStep({
  id: 'human-review',
  description: 'Suspends the run until a support lead approves, edits or rejects the draft.',
  inputSchema: guardrailOutput,
  outputSchema: decisionSchema,
  suspendSchema: z.object({
    reasons: z.array(z.string()),
    draft: z.string(),
    proposedAction: z.string(),
    actionSummary: z.string(),
  }),
  resumeSchema: z.object({
    approved: z.boolean(),
    reviewer: z.string(),
    editedReply: z.string().optional(),
    note: z.string().optional(),
  }),
  execute: async ({ inputData, resumeData, suspend }) => {
    if (!resumeData) {
      return await suspend({
        reasons: inputData.reasons,
        draft: inputData.finalReply,
        proposedAction: inputData.proposedAction,
        actionSummary: inputData.actionSummary,
      })
    }
    return {
      approved: resumeData.approved,
      mode: 'human' as const,
      reviewer: resumeData.reviewer,
      finalReply: resumeData.editedReply ?? inputData.finalReply,
      note: resumeData.note,
    }
  },
})

const autoApprove = createStep({
  id: 'auto-approve',
  description: 'All guardrails passed: low/medium severity, confident, cited, no side effects.',
  inputSchema: guardrailOutput,
  outputSchema: decisionSchema,
  execute: async ({ inputData }) => ({
    approved: true,
    mode: 'auto' as const,
    reviewer: 'guardrails',
    finalReply: inputData.finalReply,
  }),
})

const finalize = createStep({
  id: 'finalize',
  description: 'Sends the approved reply and runs the approved side effect (Jira ticket or escalation).',
  inputSchema: decisionSchema,
  outputSchema: z.object({
    status: z.enum(['sent', 'rejected']),
    reply: z.string(),
    mode: z.enum(['auto', 'human']),
    reviewer: z.string(),
    action: z
      .object({ tool: z.string(), input: z.any(), output: z.any() })
      .nullable(),
  }),
  execute: async ({ inputData, getStepResult, getInitData }) => {
    const init = getInitData() as Ticket
    const g = getStepResult(guardrail)
    if (!inputData.approved) {
      return { status: 'rejected' as const, reply: inputData.finalReply, mode: inputData.mode, reviewer: inputData.reviewer, action: null }
    }
    let action: { tool: string; input: unknown; output: unknown } | null = null
    const cls = getStepResult(classify)
    if (g.proposedAction === 'jira') {
      const input = {
        customerId: init.customerId,
        summary: (g.actionSummary || init.subject).slice(0, 120),
        description: `${init.subject}\n\nTicket ${init.id}. ${g.internalNote}`,
        priority: (cls.severity === 'critical' ? 'P1' : cls.severity === 'high' ? 'P2' : 'P3') as 'P1' | 'P2' | 'P3',
        component: cls.category,
      }
      action = { tool: 'createJiraTicket', input, output: await createJiraTicket.execute!(input, {} as any) }
    } else if (g.proposedAction === 'escalate') {
      const input = {
        customerId: init.customerId,
        queue: (g.escalationQueue && g.escalationQueue !== 'none' ? g.escalationQueue : 'on-call') as 'on-call' | 'billing' | 'security' | 'account-recovery' | 'csm',
        reason: g.actionSummary || cls.summary,
        priority: (cls.severity === 'critical' ? 'urgent' : cls.severity === 'high' ? 'high' : 'normal') as 'urgent' | 'high' | 'normal',
      }
      action = { tool: 'escalateToHuman', input, output: await escalateToHuman.execute!(input, {} as any) }
    }
    return { status: 'sent' as const, reply: inputData.finalReply, mode: inputData.mode, reviewer: inputData.reviewer, action }
  },
})

export const ticketWorkflow = createWorkflow({
  id: 'ticket-workflow',
  description: 'Classify → retrieve → draft → guardrails → human approval when needed → finalize.',
  inputSchema: ticketSchema,
  outputSchema: finalize.outputSchema,
})
  .then(redactInput)
  .then(classify)
  .then(retrieve)
  .then(draft)
  .then(guardrail)
  .branch([
    [async ({ inputData }) => inputData.needsHuman, humanReview],
    [async ({ inputData }) => !inputData.needsHuman, autoApprove],
  ])
  .map(async ({ inputData }) => {
    const out = inputData as Record<string, z.infer<typeof decisionSchema> | undefined>
    return (out['human-review'] ?? out['auto-approve'])!
  })
  .then(finalize)
  .commit()

export const steps = { redactInput, classify, retrieve, draft, guardrail, humanReview, autoApprove, finalize }
