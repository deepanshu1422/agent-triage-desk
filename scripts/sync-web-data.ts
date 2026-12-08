/** Bundle recordings + eval results into web/src/data/bundle.json so web/ builds standalone. */
import { existsSync, readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import customers from '../src/mastra/data/customers.json' with { type: 'json' }
import kbIndex from '../src/mastra/data/kb-index.json' with { type: 'json' }

const root = process.cwd()
const recDir = join(root, 'recordings')
const recordings = readdirSync(recDir)
  .filter(f => /^T-\d+\.json$/.test(f))
  .sort()
  .map(f => JSON.parse(readFileSync(join(recDir, f), 'utf8')))

const ledger = readFileSync(join(recDir, 'model-calls.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l))
const byPurpose = (prefix: string) => ledger.filter(c => String(c.label).startsWith(prefix)).length
const evals = existsSync(join(root, 'evals/results.json')) ? JSON.parse(readFileSync(join(root, 'evals/results.json'), 'utf8')) : null

const bundle = {
  generatedAt: new Date().toISOString(),
  recordings,
  evals,
  kb: kbIndex.articles,
  customers: customers.map(c => ({ id: c.id, company: c.company, plan: c.plan, region: c.region, mrrUsd: c.mrrUsd })),
  ledger: {
    total: ledger.length,
    recording: byPurpose('record:'),
    eval: byPurpose('eval:'),
    dev: ledger.length - byPurpose('record:') - byPurpose('eval:'),
    errors: ledger.filter(c => c.kind === 'error').length,
    costUsd: Math.round(ledger.reduce((a, c) => a + (c.costUsd ?? 0), 0) * 100) / 100,
  },
}
mkdirSync(join(root, 'web/src/data'), { recursive: true })
writeFileSync(join(root, 'web/src/data/bundle.json'), JSON.stringify(bundle))
console.log(`bundled ${recordings.length} recordings, evals=${!!evals}, ledger=${ledger.length}`)
