/**
 * Knowledge-base retrieval.
 *
 * Build time (`npm run index-kb`): markdown articles are chunked with MDocument
 * (markdown strategy, split on headers) and embedded locally with FastEmbed
 * (bge-small-en-v1.5, 384 dims). The result is committed as kb-index.json so the
 * corpus is versioned with the code and no embedding API is needed.
 *
 * Run time: chunks are upserted once into the Mastra vector store (LibSQLVector)
 * and queried by cosine similarity. Results are collapsed to the best chunk per
 * article so citations are per article.
 */
import type { MastraVector } from '@mastra/core/vector'

export interface KbChunk {
  id: string
  articleId: string
  title: string
  url: string
  category: string
  section: string
  text: string
  embedding: number[]
}

export interface KbIndex {
  model: string
  dimension: number
  builtAt: string
  articles: Array<{ id: string; title: string; url: string; category: string }>
  chunks: KbChunk[]
}

export interface KbHit {
  articleId: string
  title: string
  url: string
  section: string
  snippet: string
  score: number
}

export type EmbedFn = (texts: string[]) => Promise<number[][]>

export const KB_INDEX_NAME = 'kb_chunks'

export class KnowledgeBase {
  private ready: Promise<void> | undefined

  constructor(
    private index: KbIndex,
    private vector: MastraVector,
    private embed: EmbedFn,
  ) {}

  get articles() {
    return this.index.articles
  }

  private ensureIndexed(): Promise<void> {
    return (this.ready ??= (async () => {
      const existing = await this.vector.listIndexes()
      if (existing.includes(KB_INDEX_NAME)) {
        const stats = await this.vector.describeIndex({ indexName: KB_INDEX_NAME })
        if (stats.count === this.index.chunks.length) return
        await this.vector.deleteIndex({ indexName: KB_INDEX_NAME })
      }
      await this.vector.createIndex({ indexName: KB_INDEX_NAME, dimension: this.index.dimension, metric: 'cosine' })
      await this.vector.upsert({
        indexName: KB_INDEX_NAME,
        ids: this.index.chunks.map(c => c.id),
        vectors: this.index.chunks.map(c => c.embedding),
        metadata: this.index.chunks.map(({ embedding: _e, ...meta }) => meta),
      })
    })())
  }

  async search(query: string, topK = 4): Promise<KbHit[]> {
    await this.ensureIndexed()
    const [queryVector] = await this.embed([query])
    const raw = await this.vector.query({ indexName: KB_INDEX_NAME, queryVector, topK: topK * 4 })
    return collapseByArticle(raw, topK)
  }
}

/**
 * Group chunk hits by article. The article's score is its best chunk; the snippet
 * joins up to `maxChunks` matching sections in document order so a how-to answer
 * sees neighbouring steps, not one isolated step.
 */
export function collapseByArticle(
  raw: Array<{ id?: string; score: number; metadata?: Record<string, any> }>,
  topK: number,
  maxChunks = 3,
): KbHit[] {
  const groups = new Map<string, Array<{ order: number; score: number; m: Record<string, any> }>>()
  for (const r of raw) {
    const m = r.metadata ?? {}
    const order = Number(String(m.id ?? r.id ?? '').split('#')[1] ?? 0)
    const g = groups.get(m.articleId) ?? []
    g.push({ order, score: r.score, m })
    groups.set(m.articleId, g)
  }
  const hits: KbHit[] = []
  for (const [articleId, g] of groups) {
    const top = [...g].sort((a, b) => b.score - a.score).slice(0, maxChunks)
    const best = top[0]
    const inOrder = [...top].sort((a, b) => a.order - b.order)
    hits.push({
      articleId,
      title: best.m.title,
      url: best.m.url,
      section: inOrder.map(c => c.m.section).join(' / '),
      snippet: inOrder
        .map(c => String(c.m.text ?? '').split('\n').slice(1).join('\n'))
        .join('\n')
        .slice(0, 1600),
      score: Math.round(best.score * 1000) / 1000,
    })
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, topK)
}
