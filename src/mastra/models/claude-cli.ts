/**
 * ClaudeCliLanguageModel: a LanguageModelV2 adapter that runs each model call
 * through the headless Claude Code CLI (`claude -p --output-format json`).
 *
 * Why it exists: recordings for the replay UI were produced on a machine with
 * a logged-in Claude Code CLI but no ANTHROPIC_API_KEY. With a key set, the
 * project uses Mastra's model router (`anthropic/claude-sonnet-5-5`) instead and
 * this file is not touched (see ../model.ts).
 *
 * How tool calling works: the CLI is started with no built-in tools. The adapter
 * puts the Mastra tool definitions and the conversation into the prompt and asks
 * the model for one JSON envelope back:
 *   {"type":"tool_calls","tool_calls":[{"name":"...","arguments":{...}}]}
 *   {"type":"final","text":"..."}            (plain text answer)
 *   {"type":"final","json":{...}}            (when Mastra asks for structured output)
 * The envelope is mapped onto LanguageModelV2 content parts, so Mastra's agent loop,
 * tool execution, memory, structured output and tracing all run unchanged.
 *
 * Every call is appended to a ledger (recordings/model-calls.jsonl) and a hard cap
 * (MAX_MODEL_CALLS, default 80) stops runaway loops.
 */
import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import type {
  LanguageModelV2,
  LanguageModelV2CallOptions,
  LanguageModelV2Content,
  LanguageModelV2FunctionTool,
  LanguageModelV2Prompt,
  LanguageModelV2StreamPart,
} from '@ai-sdk/provider'

export interface ModelCallRecord {
  id: string
  at: string
  label: string
  model: string
  durationMs: number
  inputTokens?: number
  outputTokens?: number
  costUsd?: number
  kind: 'tool_calls' | 'final' | 'error'
  toolNames?: string[]
  error?: string
}

import { projectRoot as findRoot } from '../lib/paths'
const projectRoot = findRoot()
export const LEDGER_PATH = resolve(projectRoot, 'recordings/model-calls.jsonl')

export function countLedgerCalls(path = LEDGER_PATH): number {
  if (!existsSync(path)) return 0
  return readFileSync(path, 'utf8').split('\n').filter(Boolean).length
}

/** Listeners let the recorder attach model-call metadata to the run it is recording. */
type Listener = (rec: ModelCallRecord) => void
const listeners = new Set<Listener>()
export function onModelCall(fn: Listener): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** Current label for ledger entries (e.g. "record:T-1001:classify"). */
let currentLabel = 'unlabelled'
export function setCallLabel(label: string) {
  currentLabel = label
}

// ---------------------------------------------------------------------------
// Prompt serialization
// ---------------------------------------------------------------------------

function partsToText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((p: any) => {
      if (p.type === 'text') return p.text
      if (p.type === 'reasoning') return ''
      if (p.type === 'file') return `[file: ${p.mediaType}]`
      return ''
    })
    .join('')
}

function toolOutputToJson(output: any): string {
  if (!output) return 'null'
  switch (output.type) {
    case 'json':
    case 'error-json':
      return JSON.stringify(output.value)
    case 'text':
    case 'error-text':
      return JSON.stringify(output.value)
    case 'content':
      return JSON.stringify(output.value)
    default:
      return JSON.stringify(output)
  }
}

export function serializePrompt(prompt: LanguageModelV2Prompt): { system: string; transcript: string } {
  const system: string[] = []
  const lines: string[] = []
  for (const msg of prompt) {
    if (msg.role === 'system') {
      system.push(msg.content)
    } else if (msg.role === 'user') {
      lines.push(`<user>\n${partsToText(msg.content)}\n</user>`)
    } else if (msg.role === 'assistant') {
      for (const part of msg.content as any[]) {
        if (part.type === 'text' && part.text.trim()) {
          lines.push(`<assistant>\n${part.text}\n</assistant>`)
        } else if (part.type === 'tool-call') {
          const args = typeof part.input === 'string' ? part.input : JSON.stringify(part.input)
          lines.push(`<assistant_tool_call id="${part.toolCallId}" name="${part.toolName}">${args}</assistant_tool_call>`)
        } else if (part.type === 'tool-result') {
          lines.push(`<tool_result id="${part.toolCallId}" name="${part.toolName}">${toolOutputToJson(part.output)}</tool_result>`)
        }
      }
    } else if (msg.role === 'tool') {
      for (const part of msg.content as any[]) {
        lines.push(`<tool_result id="${part.toolCallId}" name="${part.toolName}">${toolOutputToJson(part.output)}</tool_result>`)
      }
    }
  }
  return { system: system.join('\n\n'), transcript: lines.join('\n') }
}

function protocolInstructions(opts: LanguageModelV2CallOptions): string {
  const tools = (opts.tools ?? []).filter((t): t is LanguageModelV2FunctionTool => t.type === 'function')
  const choice = opts.toolChoice?.type ?? 'auto'
  const allowTools = tools.length > 0 && choice !== 'none'
  const schema = opts.responseFormat?.type === 'json' ? opts.responseFormat.schema : undefined

  const out: string[] = []
  out.push('## Response protocol (strict)')
  out.push('Reply with exactly one JSON object and nothing else: no prose, no markdown fences.')
  if (allowTools) {
    out.push('To call tools, reply: {"type":"tool_calls","tool_calls":[{"name":"<tool name>","arguments":{...}}]}')
    out.push('You may request several independent tool calls in one reply. Tool results come back as <tool_result> blocks.')
    out.push('Never invent tool results. Only call tools listed below, with arguments that match their input schema.')
  }
  if (choice === 'required') out.push('You MUST call at least one tool in this reply.')
  if (choice === 'tool') out.push(`You MUST call the tool "${(opts.toolChoice as any).toolName}" in this reply.`)
  if (choice !== 'required' && choice !== 'tool') {
    if (schema) {
      out.push('To give your final answer, reply: {"type":"final","json":<object matching the JSON schema below>}')
      out.push(`Final answer JSON schema:\n${JSON.stringify(schema)}`)
    } else {
      out.push('To give your final answer, reply: {"type":"final","text":"<your answer>"}')
    }
  }
  if (allowTools) {
    out.push('## Available tools')
    for (const t of tools) {
      out.push(`- ${t.name}: ${t.description ?? ''}\n  input schema: ${JSON.stringify(t.inputSchema)}`)
    }
  }
  return out.join('\n')
}

// ---------------------------------------------------------------------------
// Response parsing
// ---------------------------------------------------------------------------

export type Envelope =
  | { type: 'tool_calls'; tool_calls: Array<{ name: string; arguments: unknown }> }
  | { type: 'final'; text?: string; json?: unknown }

/** Pull the first balanced top-level JSON object out of a string. */
export function extractJsonObject(raw: string): unknown | undefined {
  const s = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '')
  const start = s.indexOf('{')
  if (start < 0) return undefined
  let depth = 0
  let inStr = false
  let esc = false
  for (let i = start; i < s.length; i++) {
    const c = s[i]
    if (inStr) {
      if (esc) esc = false
      else if (c === '\\') esc = true
      else if (c === '"') inStr = false
      continue
    }
    if (c === '"') inStr = true
    else if (c === '{') depth++
    else if (c === '}') {
      depth--
      if (depth === 0) {
        try {
          return JSON.parse(s.slice(start, i + 1))
        } catch {
          return undefined
        }
      }
    }
  }
  return undefined
}

export function parseEnvelope(raw: string, wantsJson: boolean): Envelope {
  const obj = extractJsonObject(raw) as any
  if (obj && obj.type === 'tool_calls' && Array.isArray(obj.tool_calls)) return obj
  if (obj && obj.type === 'final') return obj
  // Model answered with the bare schema object instead of the envelope.
  if (obj && wantsJson) return { type: 'final', json: obj }
  return { type: 'final', text: raw.trim() }
}

export function envelopeToContent(env: Envelope): { content: LanguageModelV2Content[]; finishReason: 'stop' | 'tool-calls' } {
  if (env.type === 'tool_calls' && env.tool_calls.length > 0) {
    return {
      finishReason: 'tool-calls',
      content: env.tool_calls.map(tc => ({
        type: 'tool-call' as const,
        toolCallId: `call_${randomUUID().slice(0, 8)}`,
        toolName: tc.name,
        input: JSON.stringify(tc.arguments ?? {}),
      })),
    }
  }
  const final = env as Extract<Envelope, { type: 'final' }>
  const text = final.json !== undefined ? JSON.stringify(final.json) : (final.text ?? '')
  return { finishReason: 'stop', content: [{ type: 'text', text }] }
}

// ---------------------------------------------------------------------------
// CLI runner
// ---------------------------------------------------------------------------

export interface CliResult {
  result: string
  inputTokens?: number
  outputTokens?: number
  costUsd?: number
}

export type CliRunner = (args: { system: string; prompt: string; model: string; signal?: AbortSignal }) => Promise<CliResult>

export const runClaudeCli: CliRunner = ({ system, prompt, model, signal }) =>
  new Promise((resolvePromise, reject) => {
    const bin = process.env.CLAUDE_BIN ?? 'claude'
    const child = spawn(
      bin,
      [
        '-p',
        '--output-format', 'json',
        '--model', model,
        '--tools', '',
        '--strict-mcp-config',
        '--setting-sources', '',
        '--no-session-persistence',
        '--system-prompt', system,
      ],
      { stdio: ['pipe', 'pipe', 'pipe'], signal, cwd: process.env.TMPDIR ?? '/tmp' },
    )
    let out = ''
    let err = ''
    child.stdout.on('data', d => (out += d))
    child.stderr.on('data', d => (err += d))
    child.on('error', reject)
    child.on('close', code => {
      try {
        const parsed = JSON.parse(out)
        const entry = Array.isArray(parsed) ? parsed.find((x: any) => x.type === 'result') : parsed
        if (!entry || entry.is_error) throw new Error(entry?.result ?? `claude exited ${code}: ${err.slice(0, 500)}`)
        const u = entry.usage ?? {}
        resolvePromise({
          result: String(entry.result ?? ''),
          inputTokens: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
          outputTokens: u.output_tokens,
          costUsd: entry.total_cost_usd,
        })
      } catch (e) {
        reject(new Error(`claude CLI call failed (exit ${code}): ${(e as Error).message}\n${err.slice(0, 500)}`))
      }
    })
    child.stdin.end(prompt)
  })

// ---------------------------------------------------------------------------
// The model
// ---------------------------------------------------------------------------

export interface ClaudeCliOptions {
  model?: string
  maxCalls?: number
  ledgerPath?: string
  runner?: CliRunner
}

export class ClaudeCliLanguageModel implements LanguageModelV2 {
  readonly specificationVersion = 'v2' as const
  readonly provider = 'claude-code-cli'
  readonly modelId: string
  readonly supportedUrls = {}
  private maxCalls: number
  private ledgerPath: string
  private runner: CliRunner

  constructor(opts: ClaudeCliOptions = {}) {
    this.modelId = opts.model ?? 'claude-sonnet-5-5'
    this.maxCalls = opts.maxCalls ?? Number(process.env.MAX_MODEL_CALLS ?? 80)
    this.ledgerPath = opts.ledgerPath ?? LEDGER_PATH
    this.runner = opts.runner ?? runClaudeCli
  }

  private record(rec: ModelCallRecord) {
    mkdirSync(dirname(this.ledgerPath), { recursive: true })
    appendFileSync(this.ledgerPath, JSON.stringify(rec) + '\n')
    for (const l of listeners) l(rec)
  }

  async doGenerate(options: LanguageModelV2CallOptions) {
    const used = countLedgerCalls(this.ledgerPath)
    if (used >= this.maxCalls) {
      throw new Error(`Model call budget exhausted (${used}/${this.maxCalls}). Raise MAX_MODEL_CALLS to continue.`)
    }
    const { system, transcript } = serializePrompt(options.prompt)
    const fullSystem = `${system}\n\n${protocolInstructions(options)}`
    const prompt = `<conversation>\n${transcript}\n</conversation>\n\nRespond now following the response protocol.`
    const wantsJson = options.responseFormat?.type === 'json'
    const started = Date.now()
    const id = randomUUID()
    if (process.env.DUMP_PROMPTS) {
      appendFileSync(process.env.DUMP_PROMPTS, `\n\n######## ${currentLabel}\n--- SYSTEM ---\n${fullSystem}\n--- PROMPT ---\n${prompt}\n`)
    }
    try {
      const res = await this.runner({ system: fullSystem, prompt, model: this.modelId, signal: options.abortSignal })
      if (process.env.DUMP_PROMPTS) appendFileSync(process.env.DUMP_PROMPTS, `--- RESPONSE ---\n${res.result}\n`)
      const env = parseEnvelope(res.result, wantsJson)
      const { content, finishReason } = envelopeToContent(env)
      this.record({
        id,
        at: new Date(started).toISOString(),
        label: currentLabel,
        model: this.modelId,
        durationMs: Date.now() - started,
        inputTokens: res.inputTokens,
        outputTokens: res.outputTokens,
        costUsd: res.costUsd,
        kind: env.type === 'tool_calls' ? 'tool_calls' : 'final',
        toolNames: env.type === 'tool_calls' ? env.tool_calls.map(t => t.name) : undefined,
      })
      return {
        content,
        finishReason,
        usage: {
          inputTokens: res.inputTokens,
          outputTokens: res.outputTokens,
          totalTokens: (res.inputTokens ?? 0) + (res.outputTokens ?? 0),
        },
        warnings: [],
        request: { body: { system: fullSystem, prompt } },
        response: { id, modelId: this.modelId, timestamp: new Date(started) },
      }
    } catch (e) {
      this.record({
        id,
        at: new Date(started).toISOString(),
        label: currentLabel,
        model: this.modelId,
        durationMs: Date.now() - started,
        kind: 'error',
        error: (e as Error).message.slice(0, 300),
      })
      throw e
    }
  }

  async doStream(options: LanguageModelV2CallOptions) {
    const result = await this.doGenerate(options)
    const stream = new ReadableStream<LanguageModelV2StreamPart>({
      start(controller) {
        controller.enqueue({ type: 'stream-start', warnings: [] })
        controller.enqueue({ type: 'response-metadata', ...result.response })
        result.content.forEach((part, i) => {
          if (part.type === 'text') {
            const tid = `text-${i}`
            controller.enqueue({ type: 'text-start', id: tid })
            controller.enqueue({ type: 'text-delta', id: tid, delta: part.text })
            controller.enqueue({ type: 'text-end', id: tid })
          } else if (part.type === 'tool-call') {
            controller.enqueue({ type: 'tool-input-start', id: part.toolCallId, toolName: part.toolName })
            controller.enqueue({ type: 'tool-input-delta', id: part.toolCallId, delta: part.input })
            controller.enqueue({ type: 'tool-input-end', id: part.toolCallId })
            controller.enqueue(part)
          }
        })
        controller.enqueue({ type: 'finish', finishReason: result.finishReason, usage: result.usage })
        controller.close()
      },
    })
    return { stream, request: result.request, response: { headers: {} } }
  }
}
