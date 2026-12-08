/**
 * Re-run the deterministic guardrail step on recorded drafts with the current
 * guardrail code. No model calls. Refuses to write if any routing decision
 * (blocked / needsHuman) would change, since that would make the rest of the
 * recording (approval, finalize) inconsistent.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { applyGuardrails } from '../src/mastra/guardrails/guardrails'

const dir = join(process.cwd(), 'recordings')
for (const f of readdirSync(dir).filter(f => /^T-\d+\.json$/.test(f))) {
  const rec = JSON.parse(readFileSync(join(dir, f), 'utf8'))
  const hits = rec.retrieval.hits.map((h: any) => h.articleId)
  const toolHits = rec.toolCalls.filter((t: any) => t.toolName === 'searchKnowledgeBase').flatMap((t: any) => t.result.hits.map((h: any) => h.articleId))
  const g = applyGuardrails({
    ticketText: `${rec.ticket.subject}\n${rec.ticket.body}`,
    draft: rec.draft.reply,
    declaredCitations: rec.draft.citations,
    retrievedIds: [...hits, ...toolHits],
    severity: rec.classification.severity,
    confidence: Math.min(rec.classification.confidence, rec.draft.confidence),
    proposedAction: rec.draft.proposedAction,
    escalationQueue: rec.draft.escalationQueue,
    allowEmails: [rec.ticket.from.email],
  })
  if (g.blocked !== rec.guardrail.blocked || g.needsHuman !== rec.guardrail.needsHuman || g.finalReply !== rec.guardrail.finalReply) {
    console.error(`${rec.ticket.id}: decision would change, not writing`)
    process.exitCode = 1
    continue
  }
  const changed = JSON.stringify(g.checks) !== JSON.stringify(rec.guardrail.checks)
  rec.guardrail = { ...rec.guardrail, ...g }
  const step = rec.timeline.find((s: any) => s.id === 'guardrail')
  if (step) step.output = { ...step.output, ...g }
  if (rec.approval?.required) {
    rec.approval.reasons = g.reasons
    if (rec.approval.suspendPayload) rec.approval.suspendPayload.reasons = g.reasons
  }
  writeFileSync(join(dir, f), JSON.stringify(rec, null, 2) + '\n')
  console.log(`${rec.ticket.id}: ${changed ? 'check details updated' : 'unchanged'}`)
}
