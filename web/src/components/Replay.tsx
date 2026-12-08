import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Bundle, Recording } from '../types'
import { Json, Pill, RichText, SeverityPill, fmtMs } from './ui'

type BeatKind = 'ticket' | 'redact' | 'classify' | 'retrieve' | 'tool' | 'draft' | 'guardrail' | 'review' | 'auto' | 'finalize'

interface Beat {
  key: string
  kind: BeatKind
  title: string
  stepId: string
  realMs: number
  toolIndex?: number
}

function stepMs(rec: Recording, id: string) {
  return rec.timeline.find(s => s.id === id)?.durationMs ?? 0
}

export function buildBeats(rec: Recording): Beat[] {
  const beats: Beat[] = [
    { key: 'ticket', kind: 'ticket', title: 'Ticket received', stepId: 'input', realMs: 0 },
    { key: 'redact', kind: 'redact', title: 'Redact PII before the model sees it', stepId: 'redact-input', realMs: stepMs(rec, 'redact-input') },
    { key: 'classify', kind: 'classify', title: 'Classify', stepId: 'classify', realMs: stepMs(rec, 'classify') },
    { key: 'retrieve', kind: 'retrieve', title: 'Retrieve help-center context', stepId: 'retrieve', realMs: stepMs(rec, 'retrieve') },
  ]
  const draftMs = stepMs(rec, 'draft')
  const n = rec.toolCalls.length
  rec.toolCalls.forEach((t, i) => {
    beats.push({ key: `tool-${i}`, kind: 'tool', title: `Agent calls ${t.toolName}`, stepId: 'draft', realMs: draftMs / (n + 2), toolIndex: i })
  })
  beats.push({ key: 'draft', kind: 'draft', title: 'Agent drafts a cited reply', stepId: 'draft', realMs: (draftMs * 2) / (n + 2) })
  beats.push({ key: 'guardrail', kind: 'guardrail', title: 'Guardrails', stepId: 'guardrail', realMs: stepMs(rec, 'guardrail') })
  if (rec.approval.required) beats.push({ key: 'review', kind: 'review', title: 'Human approval', stepId: 'human-review', realMs: 0 })
  else beats.push({ key: 'auto', kind: 'auto', title: 'Auto-approved', stepId: 'auto-approve', realMs: stepMs(rec, 'auto-approve') })
  beats.push({ key: 'finalize', kind: 'finalize', title: rec.final.status === 'sent' ? 'Reply sent' : 'Rejected', stepId: 'finalize', realMs: stepMs(rec, 'finalize') })
  return beats
}

const SPEEDS = [1, 2, 4] as const

export function Replay({ rec, bundle }: { rec: Recording; bundle: Bundle }) {
  const beats = useMemo(() => buildBeats(rec), [rec])
  const reviewIdx = beats.findIndex(b => b.kind === 'review')
  const [shown, setShown] = useState(1)
  const [approved, setApproved] = useState(false)
  const [playing, setPlaying] = useState(true)
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]>(1)
  const endRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    setShown(1)
    setApproved(false)
    setPlaying(true)
  }, [rec])

  const waitingForApproval = reviewIdx >= 0 && shown > reviewIdx && !approved
  const done = shown >= beats.length

  useEffect(() => {
    if (!playing || done || waitingForApproval) return
    const next = beats[shown]
    // Real step durations, compressed: model calls take 3-15 s live.
    const delay = Math.min(2600, Math.max(650, next.realMs / 6)) / speed
    const t = setTimeout(() => setShown(s => s + 1), delay)
    return () => clearTimeout(t)
  }, [playing, shown, done, waitingForApproval, beats, speed])

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }, [shown, approved])

  const customer = bundle.customers.find(c => c.id === rec.ticket.customerId)
  const kbTitle = (id: string) => bundle.kb.find(k => k.id === id)

  function skipToEnd() {
    setApproved(true)
    setShown(beats.length)
  }

  return (
    <div className="replay">
      <div className="replay-head">
        <div>
          <div className="eyebrow">
            {rec.ticket.id} · {rec.ticket.scenario}
          </div>
          <h2>{rec.ticket.subject}</h2>
          <div className="meta-row">
            <span>
              {rec.ticket.from.name} · {customer?.company}
            </span>
            {customer && <Pill tone="neutral">{customer.plan}</Pill>}
            {customer && <Pill tone="neutral">{customer.region.toUpperCase()}</Pill>}
            {customer && <span className="muted">${customer.mrrUsd.toLocaleString()} MRR</span>}
          </div>
        </div>
        <div className="controls">
          <button className="btn ghost" onClick={() => setPlaying(p => !p)} disabled={done || waitingForApproval} aria-label={playing ? 'Pause' : 'Play'}>
            {playing ? 'Pause' : 'Play'}
          </button>
          <button
            className="btn ghost"
            onClick={() => {
              setShown(1)
              setApproved(false)
              setPlaying(true)
            }}
          >
            Restart
          </button>
          <div className="seg" role="group" aria-label="Replay speed">
            {SPEEDS.map(s => (
              <button key={s} className={s === speed ? 'on' : ''} onClick={() => setSpeed(s)}>
                {s}x
              </button>
            ))}
          </div>
          <button className="btn ghost" onClick={skipToEnd} disabled={done && (approved || reviewIdx < 0)}>
            Skip to end
          </button>
        </div>
      </div>

      <div className="run-stats">
        <Stat label="Model calls" value={String(rec.totals.modelCalls)} />
        <Stat label="Tool calls" value={String(rec.toolCalls.length)} />
        <Stat label="Tokens in / out" value={`${(rec.totals.inputTokens / 1000).toFixed(1)}k / ${(rec.totals.outputTokens / 1000).toFixed(1)}k`} />
        <Stat label="Wall time (live)" value={fmtMs(rec.totals.wallMs - (rec.approval as any).resumedAfterMs || rec.totals.wallMs)} />
        {rec.scores && <Stat label="Faithfulness" value={rec.scores.faithfulness.score.toFixed(2)} />}
        {rec.scores && <Stat label="Citations valid" value={rec.scores.citationValidity.score.toFixed(2)} />}
      </div>

      <ol className="timeline">
        {beats.slice(0, shown).map((b, i) => (
          <li key={b.key} className={`beat beat-${b.kind} ${i === shown - 1 && !done ? 'current' : ''}`}>
            <div className="rail">
              <span className={`dot dot-${dotTone(b, rec, approved)}`} />
            </div>
            <div className="card">
              <div className="card-head">
                <span className="card-title">{b.title}</span>
                {b.stepId !== 'input' && <code className="step-id">{b.kind === 'tool' ? `tool:${rec.toolCalls[b.toolIndex!].toolName}` : `step:${b.stepId}`}</code>}
                {b.realMs > 0 && b.kind !== 'tool' && <span className="muted small">{fmtMs(b.realMs)}</span>}
              </div>
              <BeatBody beat={b} rec={rec} approved={approved} onApprove={() => setApproved(true)} kbTitle={kbTitle} />
            </div>
          </li>
        ))}
        {!done && !waitingForApproval && (
          <li className="beat pending">
            <div className="rail">
              <span className="dot dot-pending" />
            </div>
            <div className="card ghost-card">
              <span className="shimmer">{beats[shown]?.title}…</span>
            </div>
          </li>
        )}
      </ol>
      <div ref={endRef} />
    </div>
  )
}

function dotTone(b: Beat, rec: Recording, approved: boolean) {
  if (b.kind === 'guardrail') return rec.guardrail.blocked ? 'red' : rec.guardrail.needsHuman ? 'amber' : 'green'
  if (b.kind === 'review') return approved ? 'green' : 'amber'
  if (b.kind === 'redact' && rec.redaction.findings.length) return 'amber'
  if (b.kind === 'tool' || b.kind === 'draft' || b.kind === 'classify') return 'accent'
  return 'green'
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="stat">
      <div className="stat-v">{value}</div>
      <div className="stat-l">{label}</div>
    </div>
  )
}

function BeatBody({
  beat,
  rec,
  approved,
  onApprove,
  kbTitle,
}: {
  beat: Beat
  rec: Recording
  approved: boolean
  onApprove: () => void
  kbTitle: (id: string) => { title: string; url: string } | undefined
}): ReactNode {
  switch (beat.kind) {
    case 'ticket':
      return (
        <div>
          <div className="muted small">
            {rec.ticket.channel} · {new Date(rec.ticket.receivedAt).toUTCString().replace(' GMT', ' UTC')}
          </div>
          <p className="ticket-body">{rec.ticket.body}</p>
        </div>
      )
    case 'redact':
      return rec.redaction.findings.length ? (
        <div>
          <div className="chips">
            {rec.redaction.findings.map((f, i) => (
              <span key={i} className="chip warn">
                {f.type} <code>{f.preview}</code>
              </span>
            ))}
          </div>
          <p className="ticket-body redacted">
            <HighlightRedactions text={rec.redaction.redactedText} />
          </p>
          <div className="muted small">The model only ever receives the redacted text.</div>
        </div>
      ) : (
        <div className="muted">No personal data found. Text passed through unchanged.</div>
      )
    case 'classify': {
      const c = rec.classification
      const e = rec.ticket.expected
      return (
        <div>
          <div className="chips">
            <Pill tone="accent">{c.category}</Pill>
            <SeverityPill severity={c.severity} />
            <Pill tone={c.sentiment === 'angry' ? 'red' : c.sentiment === 'negative' ? 'amber' : c.sentiment === 'positive' ? 'green' : 'neutral'}>{c.sentiment}</Pill>
            <span className="muted small">confidence {c.confidence.toFixed(2)}</span>
          </div>
          <p>{c.summary}</p>
          <div className="muted small">
            Human label: {e.category} / {e.severity} / {e.sentiment}{' '}
            {c.category === e.category && c.severity === e.severity && c.sentiment === e.sentiment ? '· exact match' : '· differs'}
          </div>
        </div>
      )
    }
    case 'retrieve':
      return (
        <div>
          <div className="muted small">
            Vector search · FastEmbed bge-small · LibSQLVector · query: <code>{rec.retrieval.query}</code>
          </div>
          <ul className="hits">
            {rec.retrieval.hits.map(h => (
              <li key={h.articleId}>
                <div className="hit-head">
                  <code>{h.articleId}</code>
                  <a href={h.url} target="_blank" rel="noreferrer" onClick={e => e.preventDefault()} title="Fictional help-center URL">
                    {h.title}
                  </a>
                  <span className="score">
                    <span className="bar" style={{ width: `${Math.max(0, (h.score - 0.5) * 200)}%` }} />
                    {h.score.toFixed(3)}
                  </span>
                </div>
                <div className="muted small">{h.section}</div>
              </li>
            ))}
          </ul>
        </div>
      )
    case 'tool': {
      const t = rec.toolCalls[beat.toolIndex!]
      return (
        <div className="tool">
          <div className="tool-label">args</div>
          <Json value={t.args} />
          <div className="tool-label">result</div>
          <ToolResult name={t.toolName} result={t.result} />
        </div>
      )
    }
    case 'draft':
      return (
        <div>
          <div className="chips">
            <span className="muted small">confidence {rec.draft.confidence.toFixed(2)}</span>
            <Pill tone={rec.draft.proposedAction === 'none' ? 'neutral' : 'amber'}>
              action: {rec.draft.proposedAction}
              {rec.draft.proposedAction === 'escalate' && rec.draft.escalationQueue ? ` → ${rec.draft.escalationQueue}` : ''}
            </Pill>
          </div>
          <div className="reply">
            <RichText text={rec.draft.reply} kbTitle={kbTitle} />
          </div>
          <details>
            <summary>Agent note to reviewer</summary>
            <p className="small">{rec.draft.internalNote}</p>
          </details>
        </div>
      )
    case 'guardrail':
      return (
        <div>
          <ul className="checks">
            {rec.guardrail.checks.map(c => (
              <li key={c.id} className={`check ${c.effect}`}>
                <span className="check-icon">{c.effect === 'block' ? '✕' : c.effect === 'review' ? '!' : '✓'}</span>
                <code>{c.id}</code>
                <span>{c.detail}</span>
              </li>
            ))}
          </ul>
          <div className={`verdict ${rec.guardrail.blocked ? 'red' : rec.guardrail.needsHuman ? 'amber' : 'green'}`}>
            {rec.guardrail.blocked
              ? 'Blocked from auto-send: a person has to approve the policy-safe version.'
              : rec.guardrail.needsHuman
                ? 'Routed to human review.'
                : 'All checks passed: safe to auto-send.'}
          </div>
          {rec.guardrail.finalReply !== rec.draft.reply && (
            <details open>
              <summary>Reply after guardrail edits</summary>
              <div className="reply">
                <RichText text={rec.guardrail.finalReply} kbTitle={kbTitle} />
              </div>
            </details>
          )}
        </div>
      )
    case 'review':
      return (
        <div className={`review ${approved ? 'done' : ''}`}>
          <div className="muted small">
            Workflow suspended at <code>human-review</code>. Snapshot persisted to LibSQL; resumes with{' '}
            <code>run.resume(&#123; step: 'human-review', resumeData &#125;)</code>.
          </div>
          <ul className="reasons">
            {(rec.approval.reasons ?? []).map((r, i) => (
              <li key={i}>{r}</li>
            ))}
          </ul>
          {rec.draft.proposedAction !== 'none' && (
            <div className="small">
              Proposed side effect: <b>{rec.draft.proposedAction === 'jira' ? 'Create Jira ticket' : `Escalate to ${rec.draft.escalationQueue}`}</b> · {rec.draft.actionSummary}
            </div>
          )}
          {approved ? (
            <div className="verdict green">
              Approved by <b>{rec.approval.resumeData?.reviewer}</b>. resumeData: <code>{JSON.stringify({ approved: true, reviewer: rec.approval.resumeData?.reviewer })}</code>
            </div>
          ) : (
            <div className="approve-row">
              <button className="btn primary pulse" onClick={onApprove}>
                Approve &amp; resume
              </button>
              <span className="muted small">The recording continues from the persisted snapshot.</span>
            </div>
          )}
        </div>
      )
    case 'auto':
      return <div className="muted">Low risk, confident, cited, no side effects. No human needed.</div>
    case 'finalize':
      return (
        <div>
          {rec.final.action && (
            <div className="action-card">
              <div className="tool-label">{rec.final.action.tool} (executed after approval)</div>
              <Json value={rec.final.action.output} />
            </div>
          )}
          <div className="reply final">
            <RichText text={rec.final.reply} kbTitle={kbTitle} />
          </div>
          {rec.scores && (
            <div className="score-row">
              <span>faithfulness {rec.scores.faithfulness.score.toFixed(2)}</span>
              <span>relevancy {rec.scores.answerRelevancy.score.toFixed(2)}</span>
              <span>citations {rec.scores.citationValidity.score.toFixed(2)}</span>
              <span>policy {rec.scores.policyCompliance.score === 1 ? 'pass' : 'fail'}</span>
            </div>
          )}
          {rec.scores && rec.scores.faithfulness.claims.some(c => c.verdict !== 'supported') && (
            <details>
              <summary>Judge: claims not supported by retrieved context</summary>
              <ul className="small">
                {rec.scores.faithfulness.claims
                  .filter(c => c.verdict !== 'supported')
                  .map((c, i) => (
                    <li key={i}>
                      <b>{c.verdict}</b>: {c.claim}
                    </li>
                  ))}
              </ul>
            </details>
          )}
        </div>
      )
  }
}

function HighlightRedactions({ text }: { text: string }) {
  const parts = text.split(/(\[REDACTED_[A-Z_]+\])/g)
  return (
    <>
      {parts.map((p, i) =>
        /^\[REDACTED_/.test(p) ? (
          <mark key={i} className="redact-mark">
            {p}
          </mark>
        ) : (
          <span key={i}>{p}</span>
        ),
      )}
    </>
  )
}

function ToolResult({ name, result }: { name: string; result: any }) {
  if (name === 'searchKnowledgeBase' && result?.hits) {
    return (
      <ul className="hits compact">
        {result.hits.map((h: any) => (
          <li key={h.articleId}>
            <code>{h.articleId}</code> {h.title} <span className="muted small">{h.score?.toFixed?.(3)}</span>
          </li>
        ))}
      </ul>
    )
  }
  if (name === 'lookupCustomer' && result?.customer) {
    const c = result.customer
    return (
      <div className="kv">
        <span>company</span>
        <b>{c.company}</b>
        <span>plan</span>
        <b>
          {c.plan} · ${c.mrrUsd?.toLocaleString()} MRR
        </b>
        <span>region</span>
        <b>{c.region}</b>
        <span>CSM</span>
        <b>{c.csm ?? '-'}</b>
        <span>renewal</span>
        <b>{c.renewalDate}</b>
        <span>health</span>
        <b>{c.healthScore}</b>
        <span>incidents</span>
        <b>{result.activeIncidentsInRegion?.map((i: any) => `${i.id} ${i.impact}`).join(', ') || 'none'}</b>
      </div>
    )
  }
  return <Json value={result} collapsed />
}
