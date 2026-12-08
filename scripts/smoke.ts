/** Plumbing check with the mock model: zero real model calls. */
import tickets from '../data/tickets-demo.json' with { type: 'json' }
const { mastra } = await import('../src/mastra/index')
const id = process.argv[2] ?? 'T-1003'
const t = tickets.find(x => x.id === id)!
const wf = mastra.getWorkflow('ticketWorkflow')
const run = await wf.createRun()
const res = await run.start({ inputData: t })
console.log(JSON.stringify(res, null, 1).slice(0, 6000))
if (res.status === 'suspended') {
  const r2 = await run.resume({ step: 'human-review', resumeData: { approved: true, reviewer: 'smoke' } })
  console.log('RESUMED', r2.status, JSON.stringify((r2 as any).result).slice(0, 800))
}
process.exit(0)
