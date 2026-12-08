import { describe, expect, it } from 'vitest'
import { activeIncidents, findCustomer, stableId } from '../src/mastra/data/crm'
import { collapseByArticle } from '../src/mastra/rag/kb'
import { checkStatusPage, createJiraTicket, escalateToHuman, lookupCustomer } from '../src/mastra/tools'

const ctx = {} as any

describe('CRM + status page data', () => {
  it('finds customers case-insensitively', () => {
    expect(findCustomer('c-1001')?.company).toBe('Acme Logistics')
    expect(findCustomer('C-9999')).toBeUndefined()
  })

  it('filters active incidents by region and component', () => {
    expect(activeIncidents({ region: 'eu' }).map(i => i.id)).toContain('INC-2291')
    expect(activeIncidents({ region: 'us' }).map(i => i.id)).not.toContain('INC-2291')
    expect(activeIncidents({ component: 'webhook' }).map(i => i.id)).toEqual(['INC-2290'])
  })

  it('makes stable ids', () => {
    expect(stableId('SUP', 'x')).toBe(stableId('SUP', 'x'))
    expect(stableId('SUP', 'x')).toMatch(/^SUP-\d{4}$/)
  })
})

describe('tools', () => {
  it('lookupCustomer returns plan and incidents in the customer region', async () => {
    const r: any = await lookupCustomer.execute!({ customerId: 'C-1001' }, ctx)
    expect(r.found).toBe(true)
    expect(r.customer.plan).toBe('enterprise')
    expect(r.activeIncidentsInRegion.some((i: any) => i.id === 'INC-2291')).toBe(true)
  })

  it('lookupCustomer handles unknown ids', async () => {
    const r: any = await lookupCustomer.execute!({ customerId: 'C-0000' }, ctx)
    expect(r).toEqual({ found: false, activeIncidentsInRegion: [] })
  })

  it('checkStatusPage lists active and recently resolved incidents', async () => {
    const r: any = await checkStatusPage.execute!({ region: 'us' }, ctx)
    expect(r.active.every((i: any) => i.regions.includes('us'))).toBe(true)
    expect(r.recentlyResolved.length).toBeGreaterThan(0)
  })

  it('side-effecting tools are marked requireApproval', () => {
    expect((createJiraTicket as any).requireApproval).toBe(true)
    expect((escalateToHuman as any).requireApproval).toBe(true)
  })

  it('createJiraTicket and escalateToHuman return deterministic refs', async () => {
    const j: any = await createJiraTicket.execute!(
      { customerId: 'C-1005', summary: 'Webhook 401 after rotation', description: 'd', priority: 'P2', component: 'Webhooks' },
      ctx,
    )
    expect(j.key).toMatch(/^SUP-\d{4}$/)
    const e: any = await escalateToHuman.execute!({ customerId: 'C-1001', queue: 'on-call', reason: 'outage', priority: 'urgent' }, ctx)
    expect(e.responseTargetMinutes).toBe(15)
  })
})

describe('retrieval post-processing', () => {
  it('collapses chunk hits to one hit per article, best score first, sections in document order', () => {
    const hits = collapseByArticle(
      [
        { id: 'kb-008#3', score: 0.8, metadata: { id: 'kb-008#3', articleId: 'kb-008', title: 'Okta', url: 'u', section: 'Step 3', text: 'T > S\nthree' } },
        { id: 'kb-008#1', score: 0.7, metadata: { id: 'kb-008#1', articleId: 'kb-008', title: 'Okta', url: 'u', section: 'Step 1', text: 'T > S\none' } },
        { id: 'kb-010#0', score: 0.75, metadata: { id: 'kb-010#0', articleId: 'kb-010', title: 'SSO errors', url: 'u2', section: 'Intro', text: 'T > S\nerr' } },
      ],
      4,
    )
    expect(hits.map(h => h.articleId)).toEqual(['kb-008', 'kb-010'])
    expect(hits[0].section).toBe('Step 1 / Step 3')
    expect(hits[0].snippet).toBe('one\nthree')
    expect(hits[0].score).toBe(0.8)
  })
})
