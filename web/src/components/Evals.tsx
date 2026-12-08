import type { Bundle } from '../types'

function Kpi({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="kpi">
      <div className="kpi-v">{value}</div>
      <div className="kpi-l">{label}</div>
      {sub && <div className="kpi-s">{sub}</div>}
    </div>
  )
}

const pct = (x: number | null | undefined) => (x == null ? '-' : `${Math.round(x * 100)}%`)

export function Evals({ bundle }: { bundle: Bundle }) {
  const e = bundle.evals
  if (!e) return <div className="panel">No eval results bundled yet. Run <code>npm run eval</code>.</div>
  const acc = e.classification.accuracy
  const r = e.replies.mean
  const cats = Object.keys(e.classification.confusion.category)
  const conf = e.classification.confusion.category
  const maxCell = Math.max(1, ...cats.flatMap(a => cats.map(b => conf[a][b])))

  return (
    <div className="evals">
      <div className="panel">
        <h3>Classification · {e.classification.n} human-labelled tickets</h3>
        <p className="muted small">
          Classifier agent vs labels written with the rubric in <code>data/LABELING.md</code> (the rubric is in the prompt; the labelled examples are not). Exact match per field.
        </p>
        <div className="kpis">
          <Kpi label="Category" value={pct(acc.category)} />
          <Kpi label="Severity" value={pct(acc.severity)} sub={`${pct(acc.severityWithinOneLevel)} within one level`} />
          <Kpi label="Sentiment" value={pct(acc.sentiment)} />
          <Kpi label="All three exact" value={pct(acc.exactAllThree)} />
        </div>
        <div className="confusion-wrap">
          <table className="confusion">
            <thead>
              <tr>
                <th className="corner">label ↓ / predicted →</th>
                {cats.map(c => (
                  <th key={c}>{c}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {cats.map(a => (
                <tr key={a}>
                  <th>{a}</th>
                  {cats.map(b => {
                    const v = conf[a][b]
                    return (
                      <td key={b} className={a === b ? 'diag' : v ? 'off' : ''} style={{ ['--a' as any]: v / maxCell }}>
                        {v || ''}
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {e.classification.errors.length > 0 && (
          <details>
            <summary>{e.classification.errors.length} tickets with at least one field wrong</summary>
            <table className="table small">
              <thead>
                <tr>
                  <th>id</th>
                  <th>subject</th>
                  <th>label</th>
                  <th>predicted</th>
                </tr>
              </thead>
              <tbody>
                {e.classification.errors.map((x: any) => (
                  <tr key={x.id}>
                    <td>
                      <code>{x.id}</code>
                    </td>
                    <td>{x.subject}</td>
                    <td>
                      {x.label.category} / {x.label.severity} / {x.label.sentiment}
                    </td>
                    <td>
                      {(['category', 'severity', 'sentiment'] as const).map((f, i) => (
                        <span key={f} className={x.match?.[f] ? '' : 'wrong'}>
                          {i > 0 && ' / '}
                          {x.prediction?.[f] ?? '-'}
                        </span>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        )}
      </div>

      <div className="panel">
        <h3>Reply quality · {e.replies.n} recorded runs</h3>
        <div className="kpis">
          <Kpi label="Faithfulness" value={r.faithfulness.toFixed(2)} sub="LLM judge: supported claims / all claims" />
          <Kpi label="Answer relevancy" value={r.answerRelevancy.toFixed(2)} sub={`embedding cosine · shuffled control ${r.answerRelevancyShuffledControl?.toFixed(2) ?? '-'}`} />
          <Kpi label="Citation validity" value={r.citationValidity.toFixed(2)} sub="cited ids that were retrieved" />
          <Kpi label="Policy compliance" value={pct(r.policyCompliance)} sub="no refund promise, no PII" />
        </div>
        <table className="table">
          <thead>
            <tr>
              <th>ticket</th>
              <th>scenario</th>
              <th>faith.</th>
              <th>relev.</th>
              <th>cites</th>
              <th>policy</th>
              <th>labels</th>
            </tr>
          </thead>
          <tbody>
            {e.replies.perReply.map((x: any) => (
              <tr key={x.id}>
                <td>
                  <code>{x.id}</code>
                </td>
                <td>{x.scenario}</td>
                <td>{x.faithfulness.score.toFixed(2)}</td>
                <td>{x.answerRelevancy.score.toFixed(2)}</td>
                <td>{x.citationValidity.score.toFixed(2)}</td>
                <td>{x.policyCompliance.score === 1 ? 'pass' : 'fail'}</td>
                <td>
                  {(['category', 'severity', 'sentiment'] as const).map(f => (
                    <span key={f} className={`dotmark ${x.classification[f] ? 'ok' : 'bad'}`} title={f} />
                  ))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="panel">
        <h3>Budget</h3>
        <p className="small">
          {bundle.ledger.total} model calls in total for this project ({bundle.ledger.recording} recording the {bundle.recordings.length} runs, {bundle.ledger.eval} for evals,{' '}
          {bundle.ledger.dev} development/smoke). Every call is logged in <code>recordings/model-calls.jsonl</code>; the adapter refuses to run past a hard cap of 80.
          Eval model outputs are cached by input hash, so re-running <code>npm run eval</code> is free unless something changed.
        </p>
      </div>
    </div>
  )
}
