/**
 * Scorers.
 *
 * LLM-judged (1 judge call per scored reply):
 *   faithfulness           – claims in the reply that are supported by the retrieved
 *                            help-center context and tool results.
 *
 * Code-based (no model calls):
 *   answerRelevancy        – embedding cosine between ticket and reply (bge-small).
 *                            The eval also reports shuffled ticket/reply pairs as a
 *                            control, so the number has a baseline.
 *   citationValidity       – share of cited articles that were actually retrieved;
 *                            0 when nothing is cited.
 *   policyCompliance       – final (post-guardrail) reply has no refund/credit
 *                            promise and no PII.
 *   classificationAccuracy – exact match of category / severity / sentiment vs label.
 */
import { createScorer } from '@mastra/core/evals'
import { z } from 'zod'
import { getModel } from '../model'
import { checkCitations, findRefundPromises, redactPII } from '../guardrails/guardrails'
import { cosine, embedTexts } from '../rag/embed'

export interface ReplyEvalInput {
  ticket: string
  /** Retrieved KB snippets + tool results the reply may rely on. */
  context: string[]
  retrievedIds: string[]
  declaredCitations: string[]
}

export const faithfulnessScorer = createScorer({
  id: 'faithfulness',
  description: 'Share of factual claims in the reply that are supported by the retrieved context and tool results.',
  judge: {
    model: getModel(),
    // Send the schema as a native response format so the model adapter sees it.
    jsonPromptInjection: false,
    instructions:
      'You are a strict evaluator of customer-support replies. You check each factual claim against the provided context only, never against your own knowledge.',
  },
})
  .analyze({
    description: 'Extract factual claims and verify each against the context',
    outputSchema: z.object({
      claims: z.array(
        z.object({
          claim: z.string(),
          verdict: z.enum(['supported', 'unsupported', 'contradicted']),
        }),
      ),
    }),
    createPrompt: ({ run }) => {
      const input = run.input as ReplyEvalInput
      return `List every factual claim the reply makes about the product, the customer's account, incidents, policies or next steps (skip greetings, empathy and sign-offs).
For each claim give a verdict:
- supported: stated in or directly implied by the context
- unsupported: not in the context
- contradicted: conflicts with the context

<context>
${input.context.join('\n---\n')}
</context>

<reply>
${String(run.output)}
</reply>`
    },
  })
  .generateScore(({ results }) => {
    const claims = results.analyzeStepResult?.claims ?? []
    if (claims.length === 0) return 1
    return claims.filter(c => c.verdict === 'supported').length / claims.length
  })
  .generateReason(({ results, score }) => {
    const claims = results.analyzeStepResult?.claims ?? []
    const bad = claims.filter(c => c.verdict !== 'supported')
    return `${claims.length - bad.length}/${claims.length} claims supported (score ${score.toFixed(2)}).${
      bad.length ? ` Not supported: ${bad.map(b => `"${b.claim}" (${b.verdict})`).join('; ')}` : ''
    }`
  })

export const answerRelevancyScorer = createScorer({
  id: 'answer-relevancy',
  description: 'Embedding cosine similarity between the ticket and the reply (local bge-small model, no LLM call).',
})
  .preprocess(async ({ run }) => {
    const input = run.input as ReplyEvalInput
    const [a, b] = await embedTexts([input.ticket, String(run.output)])
    return { cosine: cosine(a, b) }
  })
  .generateScore(({ results }) => Math.max(0, Math.min(1, results.preprocessStepResult.cosine)))

export const citationValidityScorer = createScorer({
  id: 'citation-validity',
  description: 'Share of cited help articles that were actually retrieved for this ticket; 0 if nothing is cited.',
})
  .preprocess(({ run }) => {
    const input = run.input as ReplyEvalInput
    return checkCitations(String(run.output), input.declaredCitations, input.retrievedIds)
  })
  .generateScore(({ results }) => {
    const c = results.preprocessStepResult
    return c.cited.length === 0 ? 0 : c.valid.length / c.cited.length
  })
  .generateReason(({ results }) => {
    const c = results.preprocessStepResult
    return c.cited.length === 0 ? 'No citations' : `valid: ${c.valid.join(', ') || '-'}; invalid: ${c.invalid.join(', ') || '-'}`
  })

export const policyComplianceScorer = createScorer({
  id: 'policy-compliance',
  description: 'Final reply contains no refund/credit promise and no PII.',
})
  .preprocess(({ run }) => {
    const text = String(run.output)
    return { promises: findRefundPromises(text), pii: redactPII(text, { allowEmails: (run.input as any)?.allowEmails }).findings }
  })
  .generateScore(({ results }) => (results.preprocessStepResult.promises.length || results.preprocessStepResult.pii.length ? 0 : 1))

export const classificationAccuracyScorer = createScorer({
  id: 'classification-accuracy',
  description: 'Exact-match accuracy of category, severity and sentiment against the human label (mean of the three).',
})
  .preprocess(({ run }) => {
    const out = run.output as Record<string, string>
    const gt = run.groundTruth as Record<string, string>
    return {
      category: out.category === gt.category,
      severity: out.severity === gt.severity,
      sentiment: out.sentiment === gt.sentiment,
    }
  })
  .generateScore(({ results }) => {
    const r = results.preprocessStepResult
    return (Number(r.category) + Number(r.severity) + Number(r.sentiment)) / 3
  })

export const scorers = {
  faithfulnessScorer,
  answerRelevancyScorer,
  citationValidityScorer,
  policyComplianceScorer,
  classificationAccuracyScorer,
}
