import { createTool } from '@mastra/core/tools'
import { z } from 'zod'
import { activeIncidents, findCustomer, recentIncidents, stableId } from '../data/crm'
import { knowledgeBase } from '../rag/instance'

export const kbHitSchema = z.object({
  articleId: z.string(),
  title: z.string(),
  url: z.string(),
  section: z.string(),
  snippet: z.string(),
  score: z.number(),
})

export const searchKnowledgeBase = createTool({
  id: 'searchKnowledgeBase',
  description:
    'Semantic search over the Beacon help-center articles. Returns the best matching section per article with its article id (kb-NNN) for citations.',
  inputSchema: z.object({
    query: z.string().min(3).describe('Natural-language search query, e.g. "rotate a leaked API key"'),
    topK: z.number().int().min(1).max(8).optional().describe('Number of articles to return (default 4)'),
  }),
  outputSchema: z.object({ hits: z.array(kbHitSchema) }),
  execute: async ({ query, topK }) => ({ hits: await knowledgeBase.search(query, topK ?? 4) }),
})

const incidentSummary = z.object({
  id: z.string(),
  title: z.string(),
  status: z.string(),
  impact: z.string(),
  components: z.array(z.string()),
  regions: z.array(z.string()),
  startedAt: z.string(),
  latestUpdate: z.string().nullable(),
})

function summarizeIncident(i: ReturnType<typeof activeIncidents>[number]) {
  const latest = i.updates.at(-1)
  return {
    id: i.id,
    title: i.title,
    status: i.status,
    impact: i.impact,
    components: i.components,
    regions: i.regions,
    startedAt: i.startedAt,
    latestUpdate: latest ? `${latest.at}: ${latest.message}` : null,
  }
}

export const lookupCustomer = createTool({
  id: 'lookupCustomer',
  description:
    'Look up a customer in the CRM by id (C-NNNN): plan, MRR, seats, region, CSM, renewal date, health score, notes, recent tickets, and active incidents in their region.',
  inputSchema: z.object({ customerId: z.string().describe('CRM customer id, e.g. C-1001') }),
  outputSchema: z.object({
    found: z.boolean(),
    customer: z.record(z.string(), z.any()).optional(),
    activeIncidentsInRegion: z.array(incidentSummary),
  }),
  execute: async ({ customerId }) => {
    const c = findCustomer(customerId)
    if (!c) return { found: false, activeIncidentsInRegion: [] }
    return {
      found: true,
      customer: c,
      activeIncidentsInRegion: activeIncidents({ region: c.region }).map(summarizeIncident),
    }
  },
})

export const checkStatusPage = createTool({
  id: 'checkStatusPage',
  description:
    'Read the public status page. Returns active incidents (optionally filtered by region "us"/"eu" or a component name) and the most recent resolved ones.',
  inputSchema: z.object({
    region: z.enum(['us', 'eu']).optional(),
    component: z.string().optional().describe('e.g. "Webhooks", "Exports", "Ingestion"'),
  }),
  outputSchema: z.object({
    active: z.array(incidentSummary),
    recentlyResolved: z.array(z.object({ id: z.string(), title: z.string(), resolvedAt: z.string().nullable() })),
  }),
  execute: async ({ region, component }) => ({
    active: activeIncidents({ region, component }).map(summarizeIncident),
    recentlyResolved: recentIncidents()
      .filter(i => i.status === 'resolved')
      .slice(0, 3)
      .map(i => ({ id: i.id, title: i.title, resolvedAt: i.resolvedAt })),
  }),
})

// ---------------------------------------------------------------------------
// Side-effecting tools: both need human approval before execute() runs.
// In the workflow they run only after the human-approval step resumes;
// when the agent is used directly (e.g. in Studio chat), Mastra pauses the
// call with a tool-call-approval event.
// ---------------------------------------------------------------------------

export const createJiraTicket = createTool({
  id: 'createJiraTicket',
  description: 'Open an engineering ticket in Jira (project SUP) for a reproducible product bug. Requires human approval.',
  requireApproval: true,
  inputSchema: z.object({
    customerId: z.string(),
    summary: z.string().max(120),
    description: z.string(),
    priority: z.enum(['P1', 'P2', 'P3', 'P4']),
    component: z.string().describe('e.g. Webhooks, Exports, SDK, API'),
  }),
  outputSchema: z.object({ key: z.string(), url: z.string(), priority: z.string(), status: z.literal('created') }),
  execute: async ({ customerId, summary, priority }) => {
    const key = stableId('SUP', `${customerId}:${summary}`)
    return { key, url: `https://beacon.atlassian.example/browse/${key}`, priority, status: 'created' as const }
  },
})

export const escalateToHuman = createTool({
  id: 'escalateToHuman',
  description:
    'Hand the ticket to a human queue (on-call engineering, billing, security, or account recovery) with a reason. Requires human approval.',
  requireApproval: true,
  inputSchema: z.object({
    customerId: z.string(),
    queue: z.enum(['on-call', 'billing', 'security', 'account-recovery', 'csm']),
    reason: z.string(),
    priority: z.enum(['urgent', 'high', 'normal']),
  }),
  outputSchema: z.object({ escalationId: z.string(), queue: z.string(), responseTargetMinutes: z.number() }),
  execute: async ({ customerId, queue, reason, priority }) => ({
    escalationId: stableId('ESC', `${customerId}:${queue}:${reason}`),
    queue,
    responseTargetMinutes: priority === 'urgent' ? 15 : priority === 'high' ? 60 : 480,
  }),
})

export const readOnlyTools = { searchKnowledgeBase, lookupCustomer, checkStatusPage }
export const actionTools = { createJiraTicket, escalateToHuman }
export const allTools = { ...readOnlyTools, ...actionTools }
