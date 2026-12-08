/**
 * Run the demo tickets through ticketWorkflow with a real model and save each
 * run to recordings/<ticketId>.json for the replay UI.
 *
 *   npm run record                 # all tickets not yet recorded
 *   npm run record -- T-1003       # one ticket
 *   npm run record -- --force      # re-record everything (spends model calls)
 *
 * Human approval: when a run suspends at `human-review`, this script resumes it
 * with a scripted approval ({ approved: true, reviewer: "demo-reviewer" }) so the
 * recording contains both halves. The suspend payload and the resume are stored
 * separately, which is what the UI's Approve button replays.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import tickets from '../data/tickets-demo.json' with { type: 'json' }
import { modelMode, MODEL_ID } from '../src/mastra/model'
import { onModelCall, setCallLabel, countLedgerCalls, type ModelCallRecord } from '../src/mastra/models/claude-cli'

const args = process.argv.slice(2)
const force = args.includes('--force')
const only = args.filter(a => !a.startsWith('--'))

if (modelMode() === 'mock' && !args.includes('--allow-mock')) {
  console.error('Refusing to write recordings with the mock model. Set ANTHROPIC_API_KEY or use MODEL_MODE=claude-cli.')
  process.exit(1)
}

const outDir = resolve(process.cwd(), process.env.RECORDINGS_DIR ?? 'recordings')
mkdirSync(outDir, { recursive: true })

const { mastra } = await import('../src/mastra/index')
const workflow = mastra.getWorkflow('ticketWorkflow')

const STEP_ORDER = ['redact-input', 'classify', 'retrieve', 'draft', 'guardrail', 'human-review', 'auto-approve', 'finalize']

function stepTimeline(steps: Record<string, any>) {
  return Object.entries(steps)
    .filter(([id]) => STEP_ORDER.includes(id))
    .map(([id, s]) => ({
      id,
      status: s.status,
      startedAt: s.startedAt,
      endedAt: s.endedAt ?? s.suspendedAt ?? null,
      suspendedAt: s.suspendedAt ?? null,
      resumedAt: s.resumedAt ?? null,
      durationMs: (s.endedAt ?? s.suspendedAt ?? s.startedAt) - s.startedAt,
      output: s.output ?? null,
      suspendPayload: s.suspendPayload ?? null,
      resumePayload: s.resumePayload ?? null,
    }))
    .sort((a, b) => STEP_ORDER.indexOf(a.id) - STEP_ORDER.indexOf(b.id))
}

for (const ticket of tickets) {
  if (only.length && !only.includes(ticket.id)) continue
  const file = join(outDir, `${ticket.id}.json`)
  if (existsSync(file) && !force) {
    console.log(`skip ${ticket.id} (already recorded)`)
    continue
  }

  const calls: ModelCallRecord[] = []
  const off = onModelCall(rec => calls.push(rec))
  setCallLabel(`record:${ticket.id}`)
  const before = countLedgerCalls()
  const t0 = Date.now()
  console.log(`\n▶ ${ticket.id} ${ticket.scenario}`)

  const run = await workflow.createRun()
  let result: any = await run.start({ inputData: ticket })
  const firstPass = { status: result.status, steps: stepTimeline(result.steps) }
  let approval: any = { required: false }

  if (result.status === 'suspended') {
    const suspended = result.steps['human-review']
    const decision = { approved: true, reviewer: 'demo-reviewer', note: 'Scripted approval during recording' }
    const pausedAt = Date.now()
    result = await run.resume({ step: 'human-review', resumeData: decision })
    approval = {
      required: true,
      reasons: suspended?.suspendPayload?.reasons ?? [],
      suspendPayload: suspended?.suspendPayload ?? null,
      resumeData: decision,
      resumedAfterMs: Date.now() - pausedAt,
    }
  }
  off()

  if (result.status !== 'success') {
    console.error(`✖ ${ticket.id} ended with status ${result.status}`, result.error ?? '')
    writeFileSync(join(outDir, `${ticket.id}.failed.json`), JSON.stringify(result, null, 2))
    continue
  }

  const steps = stepTimeline(result.steps)
  const get = (id: string) => steps.find(s => s.id === id)?.output
  const recording = {
    schemaVersion: 1,
    ticket,
    recordedAt: new Date(t0).toISOString(),
    runId: run.runId,
    model: { mode: modelMode(), id: MODEL_ID, provider: modelMode() === 'anthropic' ? 'anthropic (Mastra model router)' : 'claude-code-cli adapter' },
    workflowId: 'ticket-workflow',
    timeline: steps,
    firstPassStatus: firstPass.status,
    approval,
    classification: get('classify'),
    retrieval: get('retrieve'),
    redaction: { findings: get('redact-input')?.piiFindings ?? [], redactedText: get('redact-input')?.text },
    toolCalls: get('draft')?.toolCalls ?? [],
    agentSteps: get('draft')?.steps,
    draft: get('draft')?.draft,
    guardrail: get('guardrail'),
    final: result.result,
    modelCalls: calls.map(c => ({
      id: c.id,
      at: c.at,
      durationMs: c.durationMs,
      kind: c.kind,
      toolNames: c.toolNames ?? null,
      inputTokens: c.inputTokens ?? null,
      outputTokens: c.outputTokens ?? null,
      costUsd: c.costUsd ?? null,
    })),
    totals: {
      wallMs: Date.now() - t0,
      modelCalls: countLedgerCalls() - before,
      modelMs: calls.reduce((a, c) => a + c.durationMs, 0),
      inputTokens: calls.reduce((a, c) => a + (c.inputTokens ?? 0), 0),
      outputTokens: calls.reduce((a, c) => a + (c.outputTokens ?? 0), 0),
    },
    scores: existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).scores ?? null : null,
  }
  writeFileSync(file, JSON.stringify(recording, null, 2) + '\n')
  console.log(
    `✔ ${ticket.id} ${recording.classification?.category}/${recording.classification?.severity} ` +
      `→ ${recording.final.status} (${recording.final.mode}) · ${recording.totals.modelCalls} model calls · ${(recording.totals.wallMs / 1000).toFixed(1)}s · ledger ${countLedgerCalls()}`,
  )
}

process.exit(0)
