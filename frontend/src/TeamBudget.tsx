import { useEffect, useState, type FormEvent } from 'react'
import { api } from './api'
import { Button, Card } from './ui'
import { euros, tokens } from './teamFigures'

// Group budget (WS3 T6, ADR-016): a monthly limit in estimated cost and/or tokens, with a warning
// threshold. Group totals only, and only once enough members use AdaptAI this month.

type Limit = { used: number; limit: number; percent: number; state: 'ok' | 'warning' | 'over' }
type BudgetState = 'none' | 'unknown' | 'ok' | 'warning' | 'over'
export type Budget = {
  month: string; min_group_size: number; usage_source: string; enough_members: boolean
  budget: { cost_limit_eur: number | null; token_limit: number | null; warn_percent: number } | null
  spent: { cost_eur: number; tokens: number } | null
  state: BudgetState; cost: Limit | null; tokens: Limit | null
}
export type BudgetAlert = { id: string; name: string; state: 'warning' | 'over'; month: string; cost: Limit | null; tokens: Limit | null }

const STATE_TEXT: Record<BudgetState, string> = {
  none: 'No budget set', unknown: 'Not enough members', ok: 'Within budget', warning: 'Near the budget', over: 'Over budget',
}

/** One line per limit that triggered the alert, e.g. "cost 85% of €100.00". */
export function alertText(alert: BudgetAlert) {
  const parts = [
    alert.cost && alert.cost.state !== 'ok' ? `estimated cost at ${alert.cost.percent}% of ${euros(alert.cost.limit)}` : '',
    alert.tokens && alert.tokens.state !== 'ok' ? `tokens at ${alert.tokens.percent}% of ${tokens(alert.tokens.limit)}` : '',
  ].filter(Boolean)
  return `${alert.name} is ${alert.state === 'over' ? 'over its budget' : 'near its budget'} for ${alert.month}: ${parts.join(', ')}.`
}

export function TeamBudget({ groupId }: { groupId: string }) {
  const [data, setData] = useState<Budget>()
  const [editing, setEditing] = useState(false)
  const [cost, setCost] = useState('')
  const [tokenLimit, setTokenLimit] = useState('')
  const [warn, setWarn] = useState('80')
  const [error, setError] = useState('')

  const show = (body: Budget) => {
    setData(body)
    setCost(body.budget?.cost_limit_eur?.toString() ?? '')
    setTokenLimit(body.budget?.token_limit?.toString() ?? '')
    setWarn(String(body.budget?.warn_percent ?? 80))
  }
  useEffect(() => {
    const controller = new AbortController()
    setError('')
    api<Budget>(`groups/${groupId}/budget`, undefined, controller.signal).then(show)
      .catch(() => { if (!controller.signal.aborted) setError('Could not load the budget') })
    return () => controller.abort()
  }, [groupId])

  const save = async (event: FormEvent) => {
    event.preventDefault(); setError('')
    const body = {
      cost_limit_eur: cost.trim() ? Number(cost) : null,
      token_limit: tokenLimit.trim() ? Math.round(Number(tokenLimit)) : null,
      warn_percent: Math.round(Number(warn)),
    }
    try { show(await api<Budget>(`groups/${groupId}/budget`, body, undefined, 'PUT')); setEditing(false) }
    catch { setError('Could not save the budget. Set a cost or a token limit above zero, and a threshold from 1 to 100%.') }
  }
  const clear = async () => {
    if (!window.confirm('Remove the monthly budget of this group?')) return
    try { show(await api<Budget>(`groups/${groupId}/budget`, undefined, undefined, 'DELETE')); setEditing(false) }
    catch { setError('Could not remove the budget') }
  }

  if (!data) return error ? <p className="api-error" role="alert">{error}</p> : null
  const alerting = data.state === 'warning' || data.state === 'over'
  return <section data-team-budget={data.state}>
    <div className="section-heading"><h2>Monthly budget</h2></div>
    {error && <p className="api-error" role="alert">{error}</p>}
    <Card className="team-card">
      <div className="team-card-head">
        <h2>{data.month}</h2>
        <span className={`team-budget-state team-budget-${data.state}`} role={alerting ? 'alert' : undefined}>{STATE_TEXT[data.state]}</span>
      </div>
      {data.budget === null && <p className="muted">Set a limit for this calendar month in estimated cost, tokens or both. Managers see a notice on the Team page when the group reaches the warning threshold or goes over.</p>}
      {data.state === 'unknown' && <p className="muted">Spend appears once at least {data.min_group_size} people in this group use AdaptAI this month, so nobody can be singled out.</p>}
      {data.usage_source === 'mock' && data.budget !== null && <p className="team-mock" role="note">Spend uses the demo token and cost numbers until real usage records arrive.</p>}
      {(data.cost || data.tokens) && <div className="team-budget-bars">
        {data.cost && <Meter label="Estimated cost" used={euros(data.cost.used)} limit={euros(data.cost.limit)} item={data.cost} warn={data.budget!.warn_percent} />}
        {data.tokens && <Meter label="Tokens" used={tokens(data.tokens.used)} limit={tokens(data.tokens.limit)} item={data.tokens} warn={data.budget!.warn_percent} />}
      </div>}
      {data.budget && !editing && <p className="muted">Warning at {data.budget.warn_percent}% of the budget. Resets on the 1st of each month.</p>}
      {editing ? <form className="team-inline-form" onSubmit={event => void save(event)}>
        <label>Estimated cost (€) <input type="number" min="0.01" step="0.01" inputMode="decimal" value={cost} onChange={event => setCost(event.target.value)} placeholder="No limit" data-budget-cost="" /></label>
        <label>Tokens <input type="number" min="1" step="1" inputMode="numeric" value={tokenLimit} onChange={event => setTokenLimit(event.target.value)} placeholder="No limit" data-budget-tokens="" /></label>
        <label>Warn at (%) <input type="number" min="1" max="100" step="1" value={warn} onChange={event => setWarn(event.target.value)} data-budget-warn="" /></label>
        <Button type="submit" size="sm" disabled={!cost.trim() && !tokenLimit.trim()}>Save</Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => { setEditing(false); show(data) }}>Cancel</Button>
      </form> : <div className="team-actions">
        <Button size="sm" variant="secondary" onClick={() => setEditing(true)}>{data.budget ? 'Change budget' : 'Set a budget'}</Button>
        {data.budget && <Button size="sm" variant="ghost" onClick={() => void clear()}>Remove</Button>}
      </div>}
    </Card>
  </section>
}

function Meter({ label, used, limit, item, warn }: { label: string; used: string; limit: string; item: Limit; warn: number }) {
  return <div className="team-budget-meter">
    <div className="team-budget-meter-line"><span>{label}</span><span>{used} of {limit} · {item.percent}%</span></div>
    <div className={`team-budget-track team-budget-${item.state}`} role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(item.percent, 100)}>
      <span style={{ width: `${Math.min(item.percent, 100)}%` }} />
      <i style={{ left: `${warn}%` }} aria-hidden="true" />
    </div>
  </div>
}

/** On the Team page: groups the caller runs that crossed the threshold or the budget this month. */
export function BudgetAlerts() {
  const [alerts, setAlerts] = useState<BudgetAlert[]>([])
  useEffect(() => {
    const controller = new AbortController()
    api<{ alerts: BudgetAlert[] }>('teams/budget-alerts', undefined, controller.signal).then(body => setAlerts(body.alerts)).catch(() => undefined)
    return () => controller.abort()
  }, [])
  return <>{alerts.map(alert => <p key={alert.id} className={`team-budget-alert team-budget-${alert.state}`} role="alert" data-budget-alert={alert.state}>{alertText(alert)}</p>)}</>
}
