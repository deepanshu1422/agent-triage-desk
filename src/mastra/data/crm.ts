import customers from './customers.json' with { type: 'json' }
import incidents from './incidents.json' with { type: 'json' }

export type Customer = (typeof customers)[number]
export type Incident = (typeof incidents)[number]

export function findCustomer(id: string): Customer | undefined {
  return customers.find(c => c.id.toLowerCase() === id.trim().toLowerCase())
}

export function activeIncidents(filter: { region?: string; component?: string } = {}): Incident[] {
  return incidents.filter(i => {
    if (i.status === 'resolved') return false
    if (filter.region && !i.regions.includes(filter.region) && !i.regions.includes('all')) return false
    if (filter.component && !i.components.some(c => c.toLowerCase().includes(filter.component!.toLowerCase()))) return false
    return true
  })
}

export function recentIncidents(limit = 5): Incident[] {
  return [...incidents].sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, limit)
}

/** Deterministic short id so mock side effects are stable across replays. */
export function stableId(prefix: string, seed: string, digits = 4): string {
  let h = 2166136261
  for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 16777619)
  return `${prefix}-${String(Math.abs(h) % 10 ** digits).padStart(digits, '0')}`
}
