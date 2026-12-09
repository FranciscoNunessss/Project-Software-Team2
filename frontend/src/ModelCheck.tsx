import { useState } from 'react'
import { api, ApiError, NEED_LABELS, type NeedName } from './api'

// Quick model check: five tasks, one per capability. The person judges each answer before seeing
// the automatic verdict. A first impression, not a measurement.

type Item = { index: number; capability: NeedName; prompt: string; answered: boolean; verdict: 'good' | 'bad' | 'unsure' | null; automatic: boolean | null }
type Check = {
  id: string; items: Item[]
  summary: { total: number; judged: number; good: number; agreed_with_automatic: number; compared_with_automatic: number }
  levels: Record<NeedName, number> | null
}

const EXTERNAL = ['openai', 'claude', 'groq', 'openrouter']

export function ModelCheck({ configurationId, provider, model, onDone }: { configurationId: string; provider: string; model: string; onDone: () => void }) {
  const [check, setCheck] = useState<Check>()
  const [answers, setAnswers] = useState<Record<number, string>>({})
  const [shown, setShown] = useState<number>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const external = EXTERNAL.includes(provider)

  const attempt = async (work: () => Promise<void>) => {
    setBusy(true); setError('')
    try { await work() } catch (failure) { setError(failure instanceof ApiError ? failure.message : 'The check could not continue.') }
    finally { setBusy(false) }
  }
  const start = () => attempt(async () => {
    setCheck(await api<Check>('model-checks', { configuration_id: configurationId, model: provider === 'openrouter' ? model : undefined, allow_external: external }))
    setAnswers({}); setShown(undefined)
  })
  const current = check?.items.find(item => !item.verdict)
  const ask = (index: number) => attempt(async () => {
    const reply = await api<{ answer: string; check: Check }>(`model-checks/${check!.id}/tasks/${index}/run`, { allow_external: external }, AbortSignal.timeout(130000))
    setAnswers(previous => ({ ...previous, [index]: reply.answer }))
    setCheck(reply.check); setShown(undefined)
  })
  const judge = (index: number, verdict: 'good' | 'bad' | 'unsure') => attempt(async () => {
    const next = await api<Check>(`model-checks/${check!.id}/tasks/${index}/verdict`, { verdict })
    setCheck(next); setShown(index)
    if (next.items.every(item => item.verdict)) onDone()
  })
  const last = shown === undefined ? undefined : check?.items[shown]

  return (
    <div className="model-check" data-model-check="">
      {!check && (
        <>
          <p>Five short tasks, one per capability. You read each answer and judge it. {external ? `The tasks are sent to ${provider} with the configured key; nothing of yours is sent.` : 'The tasks run on your local model.'}</p>
          <p className="muted">A first impression, not a measurement. It is used only for you, and only when the model has no other levels.</p>
          <div className="history-actions"><button type="button" className="button button-primary" disabled={busy} onClick={() => void start()} data-model-check-start="">Start: 5 calls to {model}</button></div>
        </>
      )}
      {last?.verdict && (
        <p role="status" data-model-check-automatic="">{NEED_LABELS[last.capability]}: the automatic check says the answer was <strong>{last.automatic ? 'correct' : 'not correct'}</strong>.</p>
      )}
      {check && current && (
        <>
          <p><strong>Task {current.index + 1} of {check.items.length} · {NEED_LABELS[current.capability]}</strong></p>
          <pre>{current.prompt}</pre>
          {answers[current.index] !== undefined ? (
            <>
              <p><strong>Answer of {model}</strong></p>
              <pre data-model-check-answer="">{answers[current.index]}</pre>
              <div className="history-actions">
                <button type="button" className="button button-primary" disabled={busy} onClick={() => void judge(current.index, 'good')}>Good answer</button>
                <button type="button" className="button button-secondary" disabled={busy} onClick={() => void judge(current.index, 'bad')}>Not good</button>
                <button type="button" className="button button-secondary" disabled={busy} onClick={() => void judge(current.index, 'unsure')}>I can't tell</button>
              </div>
            </>
          ) : (
            <div className="history-actions"><button type="button" className="button button-secondary" disabled={busy} onClick={() => void ask(current.index)} data-model-check-ask="">{busy ? 'Waiting for the model…' : 'Ask the model'}</button></div>
          )}
        </>
      )}
      {check && !current && (
        <div data-model-check-result="">
          <p><strong>You judged {check.summary.good} of {check.summary.total} answers good.</strong> The automatic check agreed with you on {check.summary.agreed_with_automatic} of {check.summary.compared_with_automatic}.</p>
          <p className="muted">{check.levels ? 'Saved as a provisional impression: level 2 where you judged the answer good, 1 where not.' : 'No levels: that needs all five judged as good or not good.'}</p>
        </div>
      )}
      {error && <p className="api-error" role="alert">{error}</p>}
    </div>
  )
}
