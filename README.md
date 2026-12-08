# Agent Triage Desk

**Live demo:** https://agent-triage-desk.vercel.app · **Video walkthrough (2 min):** https://youtu.be/dtYC3KSBCY8

A support-ticket triage agent for a fictional B2B SaaS ("Beacon", a product-analytics tool), built with [Mastra](https://mastra.ai). It reads an inbound ticket and redacts personal data. It then classifies the ticket, retrieves help-center articles, looks up the customer and the status page, and drafts a cited reply. Deterministic guardrails decide whether that reply can go out by itself or has to wait for a person to approve it.

The repo has two parts:

- **`src/mastra/`**: the Mastra project: agents, tools, a workflow with branching and suspend/resume, memory, RAG, scorers and tracing. Run it live with `npm run dev`; Studio opens at http://localhost:4111.
- **`web/`**: a static replay UI (Vite + React). It plays back 12 recorded runs step by step: classification, tool calls with their arguments and results, retrieved citations, guardrail decisions, and the human-approval pause with an Approve button. It also has an Evals tab and an Architecture tab. The browser makes no model calls.

![Workflow graph in Mastra Studio](docs/screenshots/studio-workflow.png)

## Architecture

```
ticket ─► redact-input ─► classify ─► retrieve ─► draft ─► guardrail ─┬─ needsHuman ─► human-review (suspend/resume) ─┐
           (code)        (agent)     (vector)   (agent+tools)  (code)  └─ else ───────► auto-approve ─────────────────┴─► finalize
                                                                                                                          (send + approved side effect)
```

| Piece | What it is |
|---|---|
| `classifierAgent` | No tools, no memory, structured output (`category`, `severity`, `sentiment`, `confidence`, `summary`, `searchQuery`). Its prompt contains the labelling rubric. |
| `triageAgent` | Tools: `searchKnowledgeBase`, `lookupCustomer`, `checkStatusPage`, `createJiraTicket`*, `escalateToHuman`*. Memory: one thread per customer. Returns a structured draft: reply, citations, confidence, proposed action, a note for the reviewer. |
| `ticketWorkflow` | `createStep` × 8, `.branch()`, `.map()`, and `suspend()`/`run.resume()` in `human-review`. |
| RAG | 30 markdown articles, chunked by header with `MDocument` (172 chunks), embedded locally with FastEmbed bge-small (384-d), stored in `LibSQLVector`. |
| Storage | `LibSQLStore` holds memory threads, workflow snapshots (needed for resume) and traces. |
| Observability | `Observability` + `MastraStorageExporter` + `SensitiveDataFilter`, viewable in Studio. |
| Scorers | `faithfulness` (LLM judge), plus `answer-relevancy`, `citation-validity`, `policy-compliance` and `classification-accuracy` (code). |

\* `requireApproval: true`.

### Why each Mastra primitive

- **Workflow, not one big agent.** The triage path is known up front. A workflow gives each stage typed input and output, its own span in the trace, and a place to put rules that must never depend on the model.
- **Two agents.** The classifier is cheap and stateless, and it can be evaluated on its own against labelled data. The triage agent needs tools and memory. Splitting them keeps the classifier's eval honest and its prompt small.
- **Tools with `requireApproval`.** Read-only tools run freely. The side-effecting tools (opening a Jira ticket, escalating) need approval: in Studio chat, Mastra pauses them with a `tool-call-approval` event. In the workflow, the draft step passes `activeTools` with only the read-only tools, so the model cannot call them there. They run in `finalize`, and only after the workflow's own approval step.
- **`.branch()` plus `suspend()`/`resume()`.** The guardrail's `needsHuman` flag picks the path. A suspended run is a snapshot in LibSQL, so approval can come from another process, minutes or days later (`run.resume({ step: 'human-review', resumeData })`).
- **Deterministic guardrails.** PII redaction runs on the inbound ticket *before* any model sees it, and again on the draft. The refund rule needs no judgement: support may never promise refunds or credits, and any refund request is blocked from auto-send and goes to billing. Citations must point at articles that were actually retrieved. Severity, confidence and proposed side effects decide routing. All of it is unit-tested.
- **Memory.** A thread per customer. Recorded ticket T-1005 ("How do I do the same for our second workspace? Can we reuse the Okta app?") only makes sense with T-1003 in context, and it was answered with no extra tool calls.
- **Local embeddings.** The corpus is versioned with the code (`src/mastra/data/kb-index.json`, built by `npm run index-kb`), and no embedding API is needed.

## Eval results (real numbers, `evals/results.json`)

**Classification**: 40 human-labelled tickets (`data/tickets-labelled.json`). The rubric is in `data/LABELING.md`. The classifier prompt contains the rubric definitions but none of the labelled examples.

| Field | Accuracy |
|---|---|
| Category | **100%** (40/40) |
| Severity | **87.5%**, 100% within one level |
| Sentiment | **80%** |
| All three exact | 67.5% |

Most errors are sentiment (negative vs neutral) and one-level severity disagreements. The confusion matrix and every miss are on the Evals tab.

**Reply quality**: the 12 recorded runs.

| Scorer | Mean | How |
|---|---|---|
| Faithfulness | **0.76** | LLM judge: share of claims in the reply that the retrieved articles and tool results support |
| Answer relevancy | **0.85** (shuffled-pair control: 0.66) | bge-small cosine between ticket and reply |
| Citation validity | **0.97** | share of cited article ids that were actually retrieved |
| Policy compliance | **100%** | final reply has no refund/credit promise and no PII |

How to read faithfulness: the judge sees only the retrieved articles and tool outputs. It does not see the ticket itself, the memory thread, or process commitments ("I've sent this to engineering"). So it counts as "unsupported" any claim about the customer's own code snippet (T-1006), next steps the agent promised (T-1004), or the earlier conversation (T-1005). Those three runs account for most of the gap. Next iteration: give the judge the ticket and memory, and exclude next-step statements from the claim list.

## Model calls: how the recordings were made

No `ANTHROPIC_API_KEY` was available on the recording machine. `src/mastra/models/claude-cli.ts` is a small **`LanguageModelV2` adapter** that sends each model call through the logged-in headless Claude Code CLI (`claude -p --output-format json --model claude-sonnet-5-5 --tools ""`). The adapter puts the Mastra tool schemas and the conversation into the prompt and maps a JSON envelope (`tool_calls` or `final`) back to LanguageModelV2 content. Mastra's agent loop, tool execution, structured output, memory and tracing therefore run unchanged. Every call is appended to `recordings/model-calls.jsonl`, and a hard cap (`MAX_MODEL_CALLS`, default 80) stops runaway loops.

**56 model calls in total**: 37 to record the 12 runs (2–3 per ticket), 17 for evals (5 batched classification calls + 12 judge calls), and 2 CLI smoke tests. Mean latency was 6.5 s per call, and the reported cost was about $0.97. Nothing in `recordings/` was written by hand. The human approvals during recording were scripted (`reviewer: "demo-reviewer"`); the UI's Approve button replays that resume.

## Run it

```bash
npm install
npm test                 # 32 Vitest tests: guardrails, redaction, tools, model adapter (no model calls)
npm run typecheck
npm run smoke            # whole workflow end to end with a scripted mock model (no model calls)

# Live (needs ANTHROPIC_API_KEY, or a logged-in `claude` CLI)
npm run dev              # mastra dev → Studio at http://localhost:4111
npm run record -- T-1003 # record one ticket to recordings/T-1003.json
npm run eval             # → evals/results.json (model outputs cached by input hash)

# Replay UI
npm run sync-web         # bundle recordings + evals into web/src/data/bundle.json
cd web && npm install && npm run build   # → web/dist (static)
```

Model selection (`src/mastra/model.ts`):
- With `ANTHROPIC_API_KEY` set, the project uses Mastra's model router string `anthropic/claude-sonnet-5-5`.
- Without a key, it falls back to the CLI adapter.
- `MODEL_MODE=mock` runs the same adapter with a scripted runner, for tests and CI. The recorder refuses to write recordings in mock mode.

## Production notes

- **Cost and rate limits.** About 3 model calls per ticket: a classifier call (~1.6k input tokens), an agent tool-call round, and a draft round (~8k input tokens). Batch classification for backlogs. The draft step's `maxSteps: 5` bounds the agent loop. Put Mastra's model fallbacks (an array of models with retries) in front of provider 429s.
- **Human review.** The suspend payload carries the reasons, the draft and the proposed action, which is enough to render a review queue. Resume can come from Slack, a helpdesk webhook or an internal tool.
- **Observability.** Traces go to LibSQL for Studio today. For production, add the Mastra platform exporter or an OTel/Langfuse/Datadog exporter, and keep `SensitiveDataFilter` on. Score a sample of live traffic by attaching scorers to the agent with `sampling: { type: 'ratio', rate: 0.1 }`.
- **Deployment.** `mastra build` produces a Hono server. Deploy it to Mastra Cloud, or self-host it in a container. Swap LibSQL for Postgres + pgvector, and move workflow execution to workers if approvals pile up.
- **Data.** Redaction happens before the model call. Allow-listed sender emails stay so replies can address the customer.

## Limitations

- The data is fictional: the product, the KB, the CRM, the status page, and the 40 labels, which were written with the rubric by the same author as the KB. Treat the classification numbers as a regression baseline, not a benchmark.
- 12 recorded runs is a small sample. Faithfulness uses the same model family as the agent as the judge, and it does not see memory (see above).
- Answer relevancy is an embedding similarity with a shuffled control, not an LLM judge. It was chosen to save model calls.
- Refund-promise detection uses patterns. It catches the phrasings in the tests, but a determined paraphrase could slip through, which is why every refund *request* goes to a human anyway.
- The CLI adapter emulates tool calling through a JSON protocol. With an API key, native tool calling is used instead.
- The guardrail step was re-run on the recorded drafts after a wording fix to one check's detail text (`npm run reapply-guardrails`). The script refuses to write if any routing decision would change, and none did.

## Layout

```
src/mastra/            agents/ tools/ workflows/ guardrails/ rag/ scorers/ models/ data/
scripts/               record.ts eval.ts index-kb.ts sync-web-data.ts smoke.ts reapply-guardrails.ts
data/                  tickets-demo.json (12) tickets-labelled.json (40) LABELING.md
recordings/            T-*.json + model-calls.jsonl (call ledger)
evals/                 results.json + cache.json
web/                   replay UI
docs/screenshots/      Mastra Studio captures
```

---

Built by Deepanshu Udhwani · [github.com/deepanshu1422](https://github.com/deepanshu1422)
