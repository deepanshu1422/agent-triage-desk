import { fastembed } from '@mastra/fastembed'

export const EMBED_MODEL = 'fastembed/bge-small-en-v1.5'

/** Local embeddings via FastEmbed (ONNX). No network calls after the first model download. */
export async function embedTexts(values: string[]): Promise<number[][]> {
  const out: number[][] = []
  for (let i = 0; i < values.length; i += 64) {
    const res = await fastembed.doEmbed({ values: values.slice(i, i + 64) } as any)
    out.push(...(res.embeddings as number[][]))
  }
  return out
}

export function cosine(a: number[], b: number[]): number {
  let dot = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]
    na += a[i] * a[i]
    nb += b[i] * b[i]
  }
  return dot / (Math.sqrt(na) * Math.sqrt(nb) || 1)
}
