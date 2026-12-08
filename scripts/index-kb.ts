/**
 * Chunk + embed the knowledge base into src/mastra/data/kb-index.json.
 * Local embeddings (FastEmbed bge-small), no API calls.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { MDocument } from '@mastra/rag'
import { embedTexts, EMBED_MODEL } from '../src/mastra/rag/embed'
import type { KbChunk, KbIndex } from '../src/mastra/rag/kb'

const dir = join(process.cwd(), 'src/mastra/data/kb')

function parseFrontmatter(src: string) {
  const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(src)
  if (!m) throw new Error('missing frontmatter')
  const meta: Record<string, string> = {}
  for (const line of m[1].split('\n')) {
    const i = line.indexOf(':')
    if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).replace(/#.*$/, '').trim()
  }
  return { meta, body: m[2] }
}

const files = readdirSync(dir).filter(f => f.endsWith('.md')).sort()
const articles: KbIndex['articles'] = []
const pending: Omit<KbChunk, 'embedding'>[] = []

for (const f of files) {
  const { meta, body } = parseFrontmatter(readFileSync(join(dir, f), 'utf8'))
  articles.push({ id: meta.id, title: meta.title, url: meta.url, category: meta.category })
  const doc = MDocument.fromMarkdown(body, { articleId: meta.id })
  const chunks = await doc.chunk({
    strategy: 'markdown',
    headers: [
      ['#', 'h1'],
      ['##', 'section'],
    ],
  })
  chunks.forEach((c, i) => {
    const section = String(c.metadata?.section ?? 'Overview')
    pending.push({
      id: `${meta.id}#${i}`,
      articleId: meta.id,
      title: meta.title,
      url: meta.url,
      category: meta.category,
      section,
      // Title prefix gives short sections enough context for retrieval.
      text: `${meta.title} > ${section}\n${c.text}`,
    })
  })
}

const embeddings = await embedTexts(pending.map(p => p.text))
const index: KbIndex = {
  model: EMBED_MODEL,
  dimension: embeddings[0].length,
  builtAt: new Date().toISOString(),
  articles,
  chunks: pending.map((p, i) => ({ ...p, embedding: embeddings[i].map(v => Math.round(v * 1e5) / 1e5) })),
}
writeFileSync(join(process.cwd(), 'src/mastra/data/kb-index.json'), JSON.stringify(index))
console.log(`Indexed ${articles.length} articles into ${index.chunks.length} chunks (dim ${index.dimension}).`)
