/**
 * npm run eval  → evals/results.json (+ scores merged into recordings/*.json)
 *
 * 1. Classification accuracy on the 40-ticket labelled set (data/tickets-labelled.json).
 *    The classifier agent labels tickets in batches of 8 per model call to stay inside
 *    the call budget; each label is then scored with classificationAccuracyScorer.
 * 2. Reply quality on every recorded run (recordings/T-*.json):
 *    faithfulness (LLM judge), answer relevancy (embeddings), citation validity and
 *    policy compliance (code).
 *
 * Model outputs are cached in evals/cache.json keyed by a hash of the exact input,
 * so re-running the script does not spend model calls unless inputs changed.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import labelled from '../data/tickets-labelled.json' with { type: 'json' }
import { batchClassificationSchema, CATEGORIES, SENTIMENTS, SEVERITIES } from '../src/mastra/agents/schemas'
import { MODEL_ID, modelMode } from '../src/mastra/model'
import { countLedgerCalls, setCallLabel } from '../src/mastra/models/claude-cli'
import {
  answerRelevancyScorer,
  citationValidityScorer,
  classificationAccuracyScorer,
  faithfulnessScorer,
  policyComplianceScorer,
  type ReplyEvalInput,
} from '../src/mastra/scorers'
import { cosine, embedTexts } from '../src/mastra/rag/embed'

const root = process.cwd()
const recDir = resolve(root, process.env.RECORDINGS_DIR ?? 'recordings')
const outDir = join(root, 'evals')
mkdirSync(outDir, { recursive: true })
const cachePath = join(outDir, modelMode() === 'mock' ? 'cache.mock.json' : 'cache.json')
const cache: Record<string, any> = existsSync(cachePath) ? JSON.parse(readFileSync(cachePath, 'utf8')) : {}
const saveCache = () => writeFileSync(cachePath, JSON.stringify(cache, null, 1))
const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 16)

const { mastra } = await import('../src/mastra/index')
const ledgerBefore = countLedgerCalls()
const round = (n: number, d = 3) => Math.round(n * 10 ** d) / 10 ** d
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0)

// ---------------------------------------------------------------------------
// 1. Classification
// ---------------------------------------------------------------------------
const BATCH = 8
const classifier = mastra.getAgent('classifierAgent')
const predictions = new Map<string, { category: string; severity: string; sentiment: string; confidence: number }>()

for (let i = 0; i < labelled.length; i += BATCH) {
  const batch = labelled.slice(i, i + BATCH)
  const prompt =
    'Classify each of these support tickets independently. Return one result per ticket, with its id.\n\n' +
    batch.map(t => `<ticket id="${t.id}">\nSubject: ${t.subject}\n\n${t.body}\n</ticket>`).join('\n\n')
  const key = `classify:${hash({ prompt, model: MODEL_ID })}`
  if (!cache[key]) {
    setCallLabel(`eval:classify-batch-${i / BATCH + 1}`)
    const res = await classifier.generate(prompt, { structuredOutput: { schema: batchClassificationSchema } })
    cache[key] = res.object
    saveCache()
  }
  for (const r of cache[key].results) predictions.set(r.id, r)
  console.log(`classified ${Math.min(i + BATCH, labelled.length)}/${labelled.length}`)
}

const perTicket: any[] = []
for (const t of labelled) {
  const p = predictions.get(t.id)
  if (!p) {
    perTicket.push({ id: t.id, label: t.label, prediction: null, score: 0 })
    continue
  }
  const s = await classificationAccuracyScorer.run({ input: t, output: p, groundTruth: t.label })
  perTicket.push({
    id: t.id,
    subject: t.subject,
    label: t.label,
    prediction: { category: p.category, severity: p.severity, sentiment: p.sentiment, confidence: p.confidence },
    match: s.preprocessStepResult,
    score: round(s.score ?? 0),
  })
}

function fieldAccuracy(field: 'category' | 'severity' | 'sentiment') {
  return round(mean(perTicket.map(r => (r.prediction && r.prediction[field] === r.label[field] ? 1 : 0))))
}
function confusion(field: 'category' | 'severity' | 'sentiment', values: readonly string[]) {
  const m: Record<string, Record<string, number>> = {}
  for (const a of values) m[a] = Object.fromEntries(values.map(b => [b, 0]))
  for (const r of perTicket) if (r.prediction) m[r.label[field]][r.prediction[field]] = (m[r.label[field]][r.prediction[field]] ?? 0) + 1
  return m
}
// Severity off by more than one level is the costly error for routing.
const sevIdx = (s: string) => SEVERITIES.indexOf(s as any)
const severityWithinOne = round(
  mean(perTicket.filter(r => r.prediction).map(r => (Math.abs(sevIdx(r.prediction.severity) - sevIdx(r.label.severity)) <= 1 ? 1 : 0))),
)

// ---------------------------------------------------------------------------
// 2. Reply quality on recorded runs
// ---------------------------------------------------------------------------
const recFiles = existsSync(recDir) ? readdirSync(recDir).filter(f => /^T-\d+\.json$/.test(f)).sort() : []
const replies: any[] = []

function contextFor(rec: any): string[] {
  const kb = (rec.retrieval?.hits ?? []).map((h: any) => `[${h.articleId}] ${h.title}\n${h.snippet}`)
  const tools = (rec.toolCalls ?? []).map((t: any) => `${t.toolName}(${JSON.stringify(t.args)}) → ${JSON.stringify(t.result).slice(0, 4000)}`)
  return [...kb, ...tools]
}

for (const f of recFiles) {
  const rec = JSON.parse(readFileSync(join(recDir, f), 'utf8'))
  const reply: string = rec.final?.reply ?? ''
  const retrievedIds = [
    ...(rec.retrieval?.hits ?? []).map((h: any) => h.articleId),
    ...(rec.toolCalls ?? []).filter((t: any) => t.toolName === 'searchKnowledgeBase').flatMap((t: any) => (t.result?.hits ?? []).map((h: any) => h.articleId)),
  ]
  const input: ReplyEvalInput & { allowEmails: string[] } = {
    ticket: `${rec.ticket.subject}\n${rec.redaction?.redactedText ?? rec.ticket.body}`,
    context: contextFor(rec),
    retrievedIds,
    declaredCitations: rec.draft?.citations ?? [],
    allowEmails: [rec.ticket.from.email],
  }

  const fKey = `faithfulness:${hash({ reply, context: input.context, model: MODEL_ID })}`
  if (!cache[fKey]) {
    setCallLabel(`eval:faithfulness-${rec.ticket.id}`)
    const r = await faithfulnessScorer.run({ input, output: reply })
    cache[fKey] = { score: r.score ?? 0, reason: r.reason, claims: r.analyzeStepResult?.claims ?? [] }
    saveCache()
  }
  const faith = cache[fKey]
  const rel = await answerRelevancyScorer.run({ input, output: reply })
  const cit = await citationValidityScorer.run({ input, output: reply })
  const pol = await policyComplianceScorer.run({ input, output: reply })
  const cls = rec.classification
  const exp = rec.ticket.expected
  const scores = {
    faithfulness: { score: round(faith.score), reason: faith.reason, claims: faith.claims },
    answerRelevancy: { score: round(rel.score ?? 0) },
    citationValidity: { score: round(cit.score ?? 0), reason: cit.reason },
    policyCompliance: { score: pol.score },
    classification: {
      category: cls?.category === exp.category,
      severity: cls?.severity === exp.severity,
      sentiment: cls?.sentiment === exp.sentiment,
    },
  }
  rec.scores = scores
  writeFileSync(join(recDir, f), JSON.stringify(rec, null, 2) + '\n')
  replies.push({ id: rec.ticket.id, scenario: rec.ticket.scenario, ticketText: input.ticket, reply, ...scores })
  console.log(`${rec.ticket.id} faithfulness=${round(faith.score)} relevancy=${round(rel.score ?? 0)} citations=${round(cit.score ?? 0)} policy=${pol.score}`)
}

// Control for the embedding relevancy score: each reply against a different ticket.
let shuffledRelevancy: number | null = null
if (replies.length > 1) {
  const vecT = await embedTexts(replies.map(r => r.ticketText))
  const vecR = await embedTexts(replies.map(r => r.reply))
  shuffledRelevancy = round(mean(vecR.map((v, i) => cosine(v, vecT[(i + 1) % vecT.length]))))
}

const results = {
  generatedAt: new Date().toISOString(),
  model: { id: MODEL_ID, mode: modelMode() },
  modelCallsThisRun: countLedgerCalls() - ledgerBefore,
  classification: {
    dataset: 'data/tickets-labelled.json',
    n: labelled.length,
    batchSize: BATCH,
    accuracy: {
      category: fieldAccuracy('category'),
      severity: fieldAccuracy('severity'),
      sentiment: fieldAccuracy('sentiment'),
      exactAllThree: round(mean(perTicket.map(r => (r.score === 1 ? 1 : 0)))),
      meanScore: round(mean(perTicket.map(r => r.score))),
      severityWithinOneLevel: severityWithinOne,
    },
    confusion: {
      category: confusion('category', CATEGORIES),
      severity: confusion('severity', SEVERITIES),
      sentiment: confusion('sentiment', SENTIMENTS),
    },
    errors: perTicket.filter(r => r.score < 1),
    perTicket,
  },
  replies: {
    dataset: 'recordings/T-*.json',
    n: replies.length,
    mean: {
      faithfulness: round(mean(replies.map(r => r.faithfulness.score))),
      answerRelevancy: round(mean(replies.map(r => r.answerRelevancy.score))),
      answerRelevancyShuffledControl: shuffledRelevancy,
      citationValidity: round(mean(replies.map(r => r.citationValidity.score))),
      policyCompliance: round(mean(replies.map(r => r.policyCompliance.score))),
    },
    demoClassification: {
      category: round(mean(replies.map(r => (r.classification.category ? 1 : 0)))),
      severity: round(mean(replies.map(r => (r.classification.severity ? 1 : 0)))),
      sentiment: round(mean(replies.map(r => (r.classification.sentiment ? 1 : 0)))),
    },
    perReply: replies.map(({ ticketText: _t, ...r }) => r),
  },
}
writeFileSync(join(outDir, modelMode() === 'mock' ? 'results.mock.json' : 'results.json'), JSON.stringify(results, null, 2) + '\n')
console.log('\nClassification accuracy:', results.classification.accuracy)
console.log('Reply quality (mean):', results.replies.mean)
console.log(`Model calls this run: ${results.modelCallsThisRun} · ledger total ${countLedgerCalls()}`)
process.exit(0)
