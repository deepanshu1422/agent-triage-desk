/**
 * Model selection. Three modes, picked by MODEL_MODE (or inferred):
 *
 *   anthropic  – Mastra model router string `anthropic/claude-sonnet-5-5`
 *                (default whenever ANTHROPIC_API_KEY is set).
 *   claude-cli – ClaudeCliLanguageModel: same model, called through the logged-in
 *                Claude Code CLI. Used to produce the committed recordings.
 *   mock       – the same adapter with a scripted runner. Exercises the full
 *                Mastra loop (tool calls, structured output, memory) with zero
 *                model calls. Used by tests and plumbing checks only; the recorder
 *                refuses to write recordings in this mode.
 */
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { MastraModelConfig } from '@mastra/core/llm'
import { ClaudeCliLanguageModel, type CliRunner } from './models/claude-cli'

export const MODEL_ID = 'claude-sonnet-5-5'

export type ModelMode = 'anthropic' | 'claude-cli' | 'mock'

export function modelMode(): ModelMode {
  const m = process.env.MODEL_MODE as ModelMode | undefined
  if (m) return m
  return process.env.ANTHROPIC_API_KEY ? 'anthropic' : 'claude-cli'
}

// --- mock runner -----------------------------------------------------------

function fakeFromSchema(schema: any): unknown {
  if (!schema || typeof schema !== 'object') return null
  if (schema.enum) return schema.enum[0]
  if (schema.anyOf) return fakeFromSchema(schema.anyOf[0])
  const t = Array.isArray(schema.type) ? schema.type[0] : schema.type
  switch (t) {
    case 'object': {
      const o: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(schema.properties ?? {})) o[k] = fakeFromSchema(v)
      return o
    }
    case 'array':
      return schema.minItems ? [fakeFromSchema(schema.items)] : []
    case 'number':
    case 'integer':
      return schema.minimum ?? 0.5
    case 'boolean':
      return false
    default:
      return 'mock'
  }
}

export const mockRunner: CliRunner = async ({ system, prompt }) => {
  const hasTools = system.includes('## Available tools')
  const hasResults = prompt.includes('<tool_result')
  if (hasTools && !hasResults && system.includes('- searchKnowledgeBase')) {
    const custMatch = /customerId[^A-Z]*(C-\d+)/.exec(prompt)
    return {
      result: JSON.stringify({
        type: 'tool_calls',
        tool_calls: [
          { name: 'searchKnowledgeBase', arguments: { query: 'mock query' } },
          ...(custMatch ? [{ name: 'lookupCustomer', arguments: { customerId: custMatch[1] } }] : []),
        ],
      }),
    }
  }
  const schemaMatch = /Final answer JSON schema:\n(.*)/.exec(system)
  if (schemaMatch) {
    return { result: JSON.stringify({ type: 'final', json: fakeFromSchema(JSON.parse(schemaMatch[1])) }) }
  }
  return { result: JSON.stringify({ type: 'final', text: 'mock answer' }) }
}

// --- resolver ----------------------------------------------------------------

let cliModel: ClaudeCliLanguageModel | undefined
let mockModel: ClaudeCliLanguageModel | undefined

/**
 * The adapter implements LanguageModelV2 from @ai-sdk/provider; Mastra bundles its own
 * copy of those types, so the instance is widened to MastraModelConfig here.
 */
export function getModel(): MastraModelConfig {
  switch (modelMode()) {
    case 'anthropic':
      return `anthropic/${MODEL_ID}` as const
    case 'mock':
      mockModel ??= new ClaudeCliLanguageModel({
        model: 'mock',
        runner: mockRunner,
        maxCalls: Number.MAX_SAFE_INTEGER,
        ledgerPath: join(tmpdir(), 'agent-triage-desk-mock-calls.jsonl'),
      })
      return mockModel as unknown as MastraModelConfig
    default:
      cliModel ??= new ClaudeCliLanguageModel({ model: MODEL_ID })
      return cliModel as unknown as MastraModelConfig
  }
}
