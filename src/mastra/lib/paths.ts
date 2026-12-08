import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

/**
 * Project root, found by walking up from cwd. `mastra dev` runs the bundled
 * server from .mastra/output, so cwd alone is not reliable.
 */
export function projectRoot(): string {
  if (process.env.TRIAGE_ROOT) return process.env.TRIAGE_ROOT
  let dir = process.cwd()
  for (let i = 0; i < 8; i++) {
    const pkg = join(dir, 'package.json')
    if (existsSync(pkg)) {
      try {
        if (JSON.parse(readFileSync(pkg, 'utf8')).name === 'agent-triage-desk') return dir
      } catch {
        /* keep walking */
      }
    }
    const up = dirname(dir)
    if (up === dir) break
    dir = up
  }
  return process.cwd()
}

export const dbUrl = () => process.env.MASTRA_DB_URL ?? `file:${resolve(projectRoot(), 'mastra.db')}`
