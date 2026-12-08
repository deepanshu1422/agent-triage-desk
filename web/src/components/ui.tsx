import { Fragment, useState, type ReactNode } from 'react'

export function fmtMs(ms: number) {
  if (ms < 1000) return `${Math.round(ms)} ms`
  return `${(ms / 1000).toFixed(1)} s`
}

export function Pill({ tone = 'neutral', children }: { tone?: 'neutral' | 'accent' | 'green' | 'amber' | 'red'; children: ReactNode }) {
  return <span className={`pill pill-${tone}`}>{children}</span>
}

export function SeverityPill({ severity }: { severity: string }) {
  const tone = severity === 'critical' ? 'red' : severity === 'high' ? 'amber' : severity === 'medium' ? 'accent' : 'neutral'
  return <Pill tone={tone}>{severity}</Pill>
}

export function Json({ value, collapsed = false }: { value: unknown; collapsed?: boolean }) {
  const text = JSON.stringify(value, null, 2) ?? 'null'
  const [open, setOpen] = useState(!collapsed || text.length < 400)
  return (
    <div className="json">
      <pre className={open ? '' : 'clamped'}>{text}</pre>
      {text.length >= 400 && (
        <button className="link" onClick={() => setOpen(o => !o)}>
          {open ? 'collapse' : `expand (${text.length.toLocaleString()} chars)`}
        </button>
      )}
    </div>
  )
}

/** Tiny renderer for agent replies: paragraphs, numbered/bulleted lines, **bold**, `code`, [kb-NNN] citations. */
export function RichText({ text, kbTitle }: { text: string; kbTitle: (id: string) => { title: string; url: string } | undefined }) {
  const blocks = text.split(/\n{2,}/)
  return (
    <>
      {blocks.map((block, bi) => {
        const lines = block.split('\n')
        const isList = lines.every(l => /^\s*(\d+\.|-|\*)\s+/.test(l))
        if (isList) {
          const ordered = /^\s*\d+\./.test(lines[0])
          const items = lines.map((l, li) => <li key={li}>{inline(l.replace(/^\s*(\d+\.|-|\*)\s+/, ''), kbTitle)}</li>)
          return ordered ? <ol key={bi}>{items}</ol> : <ul key={bi}>{items}</ul>
        }
        return (
          <p key={bi}>
            {lines.map((l, li) => (
              <Fragment key={li}>
                {li > 0 && <br />}
                {inline(l, kbTitle)}
              </Fragment>
            ))}
          </p>
        )
      })}
    </>
  )
}

function inline(s: string, kbTitle: (id: string) => { title: string; url: string } | undefined): ReactNode[] {
  const out: ReactNode[] = []
  const re = /(\*\*[^*]+\*\*|`[^`]+`|\[kb-\d{3}\])/gi
  let last = 0
  let m: RegExpExecArray | null
  let k = 0
  while ((m = re.exec(s))) {
    if (m.index > last) out.push(s.slice(last, m.index))
    const tok = m[0]
    if (tok.startsWith('**')) out.push(<b key={k++}>{tok.slice(2, -2)}</b>)
    else if (tok.startsWith('`')) out.push(<code key={k++}>{tok.slice(1, -1)}</code>)
    else {
      const id = tok.slice(1, -1).toLowerCase()
      const kb = kbTitle(id)
      out.push(
        <span key={k++} className={`cite ${kb ? '' : 'bad'}`} title={kb ? kb.title : 'Unknown article'}>
          {id}
        </span>,
      )
    }
    last = m.index + tok.length
  }
  if (last < s.length) out.push(s.slice(last))
  return out
}
