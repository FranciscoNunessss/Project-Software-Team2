import { useState } from 'react'
import { notifyProgressChange, OUTCOME_REASONS, putOutcome, type OutcomeReason, type TaskOutcome } from './api'
import './TaskOutcome.css'

// Feedback per task (ADR-014): asked once per task, at the end, never per answer. Since the
// revision of 24 Nov 2026 the answer can be changed later in My progress (FeedbackInbox).

/**
 * C04: under the answers of the open task, ask plainly whether it solved the task. The old
 * "✓ Task solved" link read like a status and had no "No". "No" is saved at once (C37); the
 * reason can be added later in My progress.
 */
export function SolvedButton({ models, disabled, onAnswer }: { models?: string; disabled: boolean; onAnswer: (outcome: TaskOutcome) => void }) {
  return (
    <div className="task-solved-question" role="group" aria-label="Did this solve your task?" data-task-solved="">
      <span className="task-solved-label">Did this solve your task?</span>
      <button type="button" className="chip" disabled={disabled} onClick={() => onAnswer('resolved')}>Yes</button>
      <button type="button" className="chip" disabled={disabled} onClick={() => onAnswer('resolved_with_refinement')}>Yes, after refining</button>
      <button type="button" className="chip" disabled={disabled} onClick={() => onAnswer('not_resolved')}>No</button>
      {models && <span className="task-models muted" data-task-models="">{models}.</span>}
    </div>
  )
}

/** "Did the previous task get solved?", asked once when the next task starts. */
export function OutcomeCard({ title, models, question = 'Did the previous task get solved?', disabled, onAnswer }: {
  title: string
  models?: string
  question?: string
  disabled: boolean
  onAnswer: (outcome: TaskOutcome, reason?: OutcomeReason | null) => void
}) {
  const [failed, setFailed] = useState(false)
  const [reason, setReason] = useState<OutcomeReason | null>(null)
  return (
    <section className="outcome-card" aria-label="Feedback on the previous task" data-outcome-card="">
      <p><strong>{question}</strong> <span className="muted">{title}</span></p>
      {models && <p className="muted task-models" data-task-models="">{models}</p>}
      {!failed ? (
        <div className="outcome-actions">
          <button type="button" className="button button-secondary" disabled={disabled} onClick={() => onAnswer('resolved')}>Solved</button>
          <button type="button" className="button button-secondary" disabled={disabled} onClick={() => onAnswer('resolved_with_refinement')}>Solved after refining</button>
          <button type="button" className="button button-secondary" disabled={disabled} onClick={() => setFailed(true)}>Not solved</button>
          <button type="button" className="chat-link" disabled={disabled} onClick={() => onAnswer('skipped')}>Skip</button>
        </div>
      ) : (
        <div className="outcome-actions" role="radiogroup" aria-label="What went wrong? (optional)">
          {(Object.keys(OUTCOME_REASONS) as OutcomeReason[]).map(key => (
            <button type="button" key={key} role="radio" aria-checked={reason === key} className={`chip${reason === key ? ' selected' : ''}`} disabled={disabled} onClick={() => setReason(reason === key ? null : key)}>{OUTCOME_REASONS[key]}</button>
          ))}
          <button type="button" className="button button-primary" disabled={disabled} onClick={() => onAnswer('not_resolved', reason)}>Save</button>
        </div>
      )}
    </section>
  )
}

/** The Assistant page: after the choice is saved, ask once whether the model solved the task. */
export function AssistantOutcome({ analysisId }: { analysisId: string }) {
  const [state, setState] = useState<'open' | 'saving' | 'done' | 'failed'>('open')
  if (state === 'done') return <p role="status" className="muted">Thanks, your feedback is saved in My progress.</p>
  return (
    <>
      <OutcomeCard question="After using the model, did it solve the task?" title="" disabled={state === 'saving'} onAnswer={async (outcome, reason) => {
        setState('saving')
        try { await putOutcome(analysisId, { outcome, reason: reason ?? null }); setState('done'); notifyProgressChange() } catch (failure) { setState('failed') }
      }} />
      {state === 'failed' && <p className="api-error" role="alert">Could not save your feedback.</p>}
    </>
  )
}
