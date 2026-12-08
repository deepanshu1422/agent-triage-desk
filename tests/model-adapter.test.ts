import { describe, expect, it } from 'vitest'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ClaudeCliLanguageModel, extractJsonObject, parseEnvelope, serializePrompt } from '../src/mastra/models/claude-cli'

describe('Claude CLI adapter', () => {
  it('extracts JSON even when wrapped in fences or prose', () => {
    expect(extractJsonObject('```json\n{"a":{"b":"}"}}\n```')).toEqual({ a: { b: '}' } })
    expect(extractJsonObject('Sure! {"type":"final","text":"hi"} thanks')).toEqual({ type: 'final', text: 'hi' })
  })

  it('parses tool-call and final envelopes; bare objects count as structured output', () => {
    expect(parseEnvelope('{"type":"tool_calls","tool_calls":[{"name":"x","arguments":{}}]}', false).type).toBe('tool_calls')
    expect(parseEnvelope('{"category":"bug"}', true)).toEqual({ type: 'final', json: { category: 'bug' } })
    expect(parseEnvelope('plain text answer', false)).toEqual({ type: 'final', text: 'plain text answer' })
  })

  it('serializes tool calls and results into the transcript', () => {
    const { system, transcript } = serializePrompt([
      { role: 'system', content: 'sys' },
      { role: 'user', content: [{ type: 'text', text: 'hello' }] },
      { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'lookupCustomer', input: { customerId: 'C-1' } }] },
      { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'c1', toolName: 'lookupCustomer', output: { type: 'json', value: { found: true } } }] },
    ] as any)
    expect(system).toBe('sys')
    expect(transcript).toContain('<assistant_tool_call id="c1" name="lookupCustomer">{"customerId":"C-1"}')
    expect(transcript).toContain('<tool_result id="c1" name="lookupCustomer">{"found":true}')
  })

  it('maps a tool-call envelope to LanguageModelV2 content and enforces the call budget', async () => {
    const ledgerPath = join(tmpdir(), `ledger-${Date.now()}.jsonl`)
    const model = new ClaudeCliLanguageModel({
      maxCalls: 1,
      ledgerPath,
      runner: async () => ({ result: '{"type":"tool_calls","tool_calls":[{"name":"lookupCustomer","arguments":{"customerId":"C-1001"}}]}' }),
    })
    const opts: any = {
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
      tools: [{ type: 'function', name: 'lookupCustomer', inputSchema: { type: 'object' } }],
    }
    const res = await model.doGenerate(opts)
    expect(res.finishReason).toBe('tool-calls')
    expect(res.content[0]).toMatchObject({ type: 'tool-call', toolName: 'lookupCustomer', input: '{"customerId":"C-1001"}' })
    await expect(model.doGenerate(opts)).rejects.toThrow(/budget exhausted/)
  })
})
