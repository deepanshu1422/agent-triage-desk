export interface KbHit {
  articleId: string
  title: string
  url: string
  section: string
  snippet: string
  score: number
}

export interface GuardrailCheck {
  id: string
  passed: boolean
  effect: 'none' | 'review' | 'block'
  detail: string
}

export interface TimelineStep {
  id: string
  status: string
  startedAt: number
  endedAt: number | null
  durationMs: number
  output: any
}

export interface Recording {
  ticket: {
    id: string
    customerId: string
    from: { name: string; email: string }
    subject: string
    body: string
    channel: string
    receivedAt: string
    scenario: string
    expected: { category: string; severity: string; sentiment: string }
  }
  recordedAt: string
  runId: string
  model: { mode: string; id: string; provider: string }
  timeline: TimelineStep[]
  approval: {
    required: boolean
    reasons?: string[]
    suspendPayload?: { reasons: string[]; draft: string; proposedAction: string; actionSummary: string }
    resumeData?: { approved: boolean; reviewer: string; note?: string }
  }
  classification: {
    category: string
    severity: string
    sentiment: string
    confidence: number
    summary: string
    searchQuery: string
  }
  retrieval: { query: string; hits: KbHit[] }
  redaction: { findings: Array<{ type: string; preview: string }>; redactedText: string }
  toolCalls: Array<{ toolName: string; args: any; result: any }>
  draft: {
    reply: string
    citations: string[]
    confidence: number
    proposedAction: 'none' | 'jira' | 'escalate'
    escalationQueue?: string
    actionSummary: string
    internalNote: string
  }
  guardrail: {
    finalReply: string
    blocked: boolean
    needsHuman: boolean
    reasons: string[]
    checks: GuardrailCheck[]
    citations: { cited: string[]; valid: string[]; invalid: string[] }
    redactions: Array<{ type: string; preview: string }>
  }
  final: {
    status: 'sent' | 'rejected'
    reply: string
    mode: 'auto' | 'human'
    reviewer: string
    action: { tool: string; input: any; output: any } | null
  }
  modelCalls: Array<{ id: string; at: string; durationMs: number; kind: string; toolNames: string[] | null; inputTokens: number | null; outputTokens: number | null }>
  totals: { wallMs: number; modelCalls: number; modelMs: number; inputTokens: number; outputTokens: number }
  scores: null | {
    faithfulness: { score: number; reason: string; claims: Array<{ claim: string; verdict: string }> }
    answerRelevancy: { score: number }
    citationValidity: { score: number; reason?: string }
    policyCompliance: { score: number }
    classification: { category: boolean; severity: boolean; sentiment: boolean }
  }
}

export interface Bundle {
  generatedAt: string
  recordings: Recording[]
  evals: any
  kb: Array<{ id: string; title: string; url: string; category: string }>
  customers: Array<{ id: string; company: string; plan: string; region: string; mrrUsd: number }>
  ledger: { total: number; recording: number; eval: number; dev: number; errors: number; costUsd: number }
}
