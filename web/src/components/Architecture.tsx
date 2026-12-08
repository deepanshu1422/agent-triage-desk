function Box({ x, y, w, h, title, sub, kind = 'step' }: { x: number; y: number; w: number; h: number; title: string; sub?: string; kind?: string }) {
  return (
    <g className={`arch-box arch-${kind}`}>
      <rect x={x} y={y} width={w} height={h} rx={10} />
      <text x={x + w / 2} y={y + (sub ? h / 2 - 4 : h / 2 + 5)} textAnchor="middle" className="arch-title">
        {title}
      </text>
      {sub && (
        <text x={x + w / 2} y={y + h / 2 + 14} textAnchor="middle" className="arch-sub">
          {sub}
        </text>
      )}
    </g>
  )
}

function Arrow({ d, dashed = false }: { d: string; dashed?: boolean }) {
  return <path d={d} className={`arch-arrow ${dashed ? 'dashed' : ''}`} markerEnd="url(#arrow)" />
}

const PRIMITIVES = [
  ['Workflow (createWorkflow / createStep)', 'The triage path is known up front, so it is a workflow, not a free-roaming agent. Each step has typed input/output schemas, its own span in the trace, and can be retried or time-travelled in Studio.'],
  ['.branch() + suspend / resume', 'Guardrail output decides the path. human-review calls suspend(); the snapshot is persisted in LibSQL so the approval can come minutes or days later, from another process, via run.resume().'],
  ['Agents', 'Two agents with narrow jobs: a tool-less classifier (cheap, structured output, evaluated on its own) and the triage agent that uses tools and memory to draft the reply.'],
  ['Tools (createTool)', 'Zod-validated CRM, status-page and KB search tools. Side-effecting tools (Jira, escalation) set requireApproval, so in agent chat Mastra pauses with a tool-call-approval event; in the workflow they only run in finalize after approval. The draft step passes activeTools so the model cannot even see them there.'],
  ['RAG (@mastra/rag + LibSQLVector + FastEmbed)', 'Help articles chunked by markdown headers with MDocument, embedded locally (bge-small, 384-d), stored in the same LibSQL database as everything else. Results are grouped per article so citations are stable ids.'],
  ['Memory', 'Thread per customer (resource = customer id). The follow-up ticket T-1005 is answered from the earlier SSO conversation without restating it.'],
  ['Scorers (createScorer)', 'Faithfulness is an LLM judge; relevancy, citation validity, policy compliance and classification accuracy are code. Same scorers run in npm run eval and can be attached to the agent for live sampling.'],
  ['Observability', 'Observability with MastraStorageExporter writes traces for every agent call, tool call and workflow step to storage, viewable in Studio; SensitiveDataFilter scrubs secrets from spans.'],
]

export function Architecture({ screenshots }: { screenshots: Array<{ src: string; caption: string }> }) {
  return (
    <div className="arch">
      <div className="panel">
        <h3>How a ticket flows</h3>
        <svg viewBox="0 0 1000 560" className="arch-svg" role="img" aria-label="Architecture diagram of the Mastra workflow, agents, tools, memory, vector store, scorers and observability">
          <defs>
            <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0,0 L10,5 L0,10 z" className="arch-arrowhead" />
            </marker>
          </defs>

          <text x={20} y={28} className="arch-lane">ticketWorkflow</text>
          <rect x={10} y={38} width={980} height={150} rx={14} className="arch-lane-bg" />

          <Box x={24} y={78} w={100} h={56} title="redact-input" sub="code" />
          <Box x={146} y={78} w={100} h={56} title="classify" sub="agent" kind="model" />
          <Box x={268} y={78} w={100} h={56} title="retrieve" sub="vector search" />
          <Box x={390} y={78} w={100} h={56} title="draft" sub="agent + tools" kind="model" />
          <Box x={512} y={78} w={100} h={56} title="guardrail" sub="code" kind="guard" />
          <Box x={660} y={48} w={130} h={52} title="human-review" sub="suspend / resume" kind="human" />
          <Box x={660} y={116} w={130} h={52} title="auto-approve" sub="all checks pass" />
          <Box x={850} y={78} w={120} h={56} title="finalize" sub="send + side effect" />
          <Arrow d="M124,106 L144,106" />
          <Arrow d="M246,106 L266,106" />
          <Arrow d="M368,106 L388,106" />
          <Arrow d="M490,106 L510,106" />
          <Arrow d="M612,100 C636,100 636,74 658,74" />
          <Arrow d="M612,112 C636,112 636,142 658,142" />
          <Arrow d="M790,74 C820,74 820,100 848,100" />
          <Arrow d="M790,142 C820,142 820,112 848,112" />
          <text x={622} y={64} className="arch-note">needsHuman</text>
          <text x={622} y={160} className="arch-note">else</text>

          {/* Agents */}
          <Box x={110} y={232} w={170} h={58} title="classifierAgent" sub="structured output, no tools" kind="agent" />
          <Box x={330} y={232} w={220} h={58} title="triageAgent" sub="tools + memory + scorers" kind="agent" />
          <Arrow d="M196,134 L196,230" dashed />
          <Arrow d="M440,134 L440,230" dashed />

          {/* Tools */}
          <Box x={330} y={320} w={105} h={44} title="lookupCustomer" kind="tool" />
          <Box x={445} y={320} w={105} h={44} title="checkStatusPage" kind="tool" />
          <Box x={330} y={372} w={220} h={44} title="searchKnowledgeBase" kind="tool" />
          <Box x={580} y={320} w={150} h={44} title="createJiraTicket" sub="requireApproval" kind="danger" />
          <Box x={580} y={372} w={150} h={44} title="escalateToHuman" sub="requireApproval" kind="danger" />
          <Arrow d="M440,290 L440,318" />
          <Arrow d="M550,272 C600,272 640,290 650,318" dashed />
          <Arrow d="M910,134 C910,250 780,342 732,342" dashed />
          <text x={790} y={250} className="arch-note">finalize runs approved action</text>

          {/* Memory + vector */}
          <Box x={110} y={320} w={170} h={44} title="Memory" sub="thread per customer" kind="store" />
          <Arrow d="M330,262 C300,262 290,330 282,338" dashed />
          <Box x={110} y={440} w={250} h={56} title="LibSQLVector + FastEmbed" sub="30 articles · 172 chunks · bge-small" kind="store" />
          <Arrow d="M440,416 C440,440 380,466 362,466" />
          <Arrow d="M318,134 C318,300 240,400 236,438" dashed />

          {/* Storage + obs */}
          <Box x={400} y={440} w={250} h={56} title="LibSQLStore" sub="memory · workflow snapshots · traces" kind="store" />
          <Box x={690} y={440} w={280} h={56} title="Observability → Studio" sub="MastraStorageExporter · SensitiveDataFilter" kind="obs" />
          <Box x={760} y={232} w={210} h={58} title="Scorers" sub="faithfulness · relevancy · citations · policy · classification" kind="obs" />
          <Arrow d="M650,468 L688,468" />
          <Arrow d="M725,186 L725,186" />
        </svg>
        <div className="legend">
          <span><i className="lg lg-model" /> model call</span>
          <span><i className="lg lg-guard" /> deterministic guardrail</span>
          <span><i className="lg lg-human" /> human in the loop</span>
          <span><i className="lg lg-danger" /> side effect, needs approval</span>
          <span><i className="lg lg-store" /> storage</span>
        </div>
      </div>

      <div className="panel">
        <h3>Why each Mastra primitive</h3>
        <div className="prims">
          {PRIMITIVES.map(([t, d]) => (
            <div key={t} className="prim">
              <h4>{t}</h4>
              <p>{d}</p>
            </div>
          ))}
        </div>
      </div>

      {screenshots.length > 0 && (
        <div className="panel">
          <h3>Mastra Studio (local, during recording)</h3>
          <div className="shots">
            {screenshots.map(s => (
              <figure key={s.src}>
                <a href={s.src} target="_blank" rel="noreferrer">
                  <img src={s.src} alt={s.caption} loading="lazy" />
                </a>
                <figcaption>{s.caption}</figcaption>
              </figure>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
