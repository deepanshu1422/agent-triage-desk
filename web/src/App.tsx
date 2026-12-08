import { useEffect, useState } from 'react'
import bundleJson from './data/bundle.json'
import type { Bundle } from './types'
import { Replay } from './components/Replay'
import { Evals } from './components/Evals'
import { Architecture } from './components/Architecture'
import { SeverityPill } from './components/ui'

const bundle = bundleJson as unknown as Bundle

const SCREENSHOTS = [
  { src: 'screenshots/studio-agent.png', caption: 'Triage agent in Studio: tools, memory, model' },
  { src: 'screenshots/studio-workflow.png', caption: 'ticket-workflow graph with the branch and human-review step' },
  { src: 'screenshots/studio-workflow-run.png', caption: 'A recorded run of ticket-workflow, step by step' },
  { src: 'screenshots/studio-traces.png', caption: 'Workflow traces from the 12 recorded runs' },
  { src: 'screenshots/studio-scorers.png', caption: 'Registered scorers' },
  { src: 'screenshots/studio-trace-detail.png', caption: 'One trace: workflow steps, agent run, tool calls' },
]

type Tab = 'inbox' | 'evals' | 'architecture'

function outcome(r: Bundle['recordings'][number]) {
  if (r.guardrail.blocked) return { label: 'blocked → approved', tone: 'red' }
  if (r.approval.required) return { label: 'human approved', tone: 'amber' }
  return { label: 'auto-sent', tone: 'green' }
}

function useTheme() {
  const [theme, setTheme] = useState<'light' | 'dark' | null>(() => {
    try {
      return (localStorage.getItem('theme') as 'light' | 'dark' | null) ?? null
    } catch {
      return null
    }
  })
  useEffect(() => {
    if (theme) document.documentElement.dataset.theme = theme
    else delete document.documentElement.dataset.theme
    try {
      if (theme) localStorage.setItem('theme', theme)
    } catch {
      /* private mode */
    }
  }, [theme])
  const isDark = theme ? theme === 'dark' : window.matchMedia?.('(prefers-color-scheme: dark)').matches
  return { isDark, toggle: () => setTheme(isDark ? 'light' : 'dark') }
}

export default function App() {
  const [tab, setTab] = useState<Tab>(() => (location.hash.slice(1) as Tab) || 'inbox')
  const [selected, setSelected] = useState(bundle.recordings[0]?.ticket.id)
  const { isDark, toggle } = useTheme()
  const [screens, setScreens] = useState<typeof SCREENSHOTS>([])

  useEffect(() => {
    location.hash = tab
  }, [tab])

  useEffect(() => {
    Promise.all(SCREENSHOTS.map(s => fetch(s.src, { method: 'HEAD' }).then(r => (r.ok && r.headers.get('content-type')?.startsWith('image') ? s : null)).catch(() => null))).then(xs =>
      setScreens(xs.filter(Boolean) as typeof SCREENSHOTS),
    )
  }, [])

  const rec = bundle.recordings.find(r => r.ticket.id === selected) ?? bundle.recordings[0]

  return (
    <div className="app">
      <header className="top">
        <div className="brand">
          <span className="logo" aria-hidden>
            <svg viewBox="0 0 32 32" width="28" height="28">
              <rect width="32" height="32" rx="8" fill="var(--accent)" />
              <path d="M8 11h16M8 16h11M8 21h7" stroke="white" strokeWidth="2.5" strokeLinecap="round" />
            </svg>
          </span>
          <div>
            <h1>Agent Triage Desk</h1>
            <div className="tagline">A Mastra support-triage agent for a B2B SaaS · replay of real recorded runs</div>
          </div>
        </div>
        <nav className="tabs" role="tablist">
          {(['inbox', 'evals', 'architecture'] as Tab[]).map(t => (
            <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>
              {t === 'inbox' ? 'Inbox' : t === 'evals' ? 'Evals' : 'Architecture'}
            </button>
          ))}
        </nav>
        <button className="btn ghost theme" onClick={toggle} aria-label="Toggle dark mode">
          {isDark ? 'Light' : 'Dark'}
        </button>
      </header>

      <div className="notice">
        Replay mode: every model output, tool call and score below was recorded from a live run of the Mastra workflow ({rec?.model.id}). Nothing is generated in your browser.
      </div>

      {tab === 'inbox' && rec && (
        <main className="inbox">
          <aside className="list" aria-label="Tickets">
            <div className="list-head">
              <span>Inbox</span>
              <span className="muted small">{bundle.recordings.length} tickets</span>
            </div>
            {bundle.recordings.map(r => {
              const o = outcome(r)
              const c = bundle.customers.find(x => x.id === r.ticket.customerId)
              return (
                <button key={r.ticket.id} className={`item ${r.ticket.id === rec.ticket.id ? 'sel' : ''}`} onClick={() => setSelected(r.ticket.id)}>
                  <div className="item-top">
                    <span className="item-from">{c?.company ?? r.ticket.from.name}</span>
                    <span className="muted small">{r.ticket.id}</span>
                  </div>
                  <div className="item-subj">{r.ticket.subject}</div>
                  <div className="item-scn muted small">{r.ticket.scenario}</div>
                  <div className="item-tags">
                    <SeverityPill severity={r.classification.severity} />
                    <span className="pill pill-neutral">{r.classification.category}</span>
                    <span className={`pill pill-${o.tone}`}>{o.label}</span>
                  </div>
                </button>
              )
            })}
          </aside>
          <section className="detail">
            <Replay key={rec.ticket.id} rec={rec} bundle={bundle} />
          </section>
        </main>
      )}

      {tab === 'evals' && (
        <main className="page">
          <Evals bundle={bundle} />
        </main>
      )}

      {tab === 'architecture' && (
        <main className="page">
          <Architecture screenshots={screens} />
        </main>
      )}

      <footer className="foot">
        Built by Deepanshu Udhwani · <a href="https://github.com/deepanshu1422">github.com/deepanshu1422</a>
      </footer>
    </div>
  )
}
