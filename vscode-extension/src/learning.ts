/** The learning views of the backend (WS4), in the words the web app uses (frontend/src/MyLearning.tsx and educatorCards.ts). */
import type { QualityDimension } from './api'

export type Level = number | null

export const LEVEL_NAMES = ['', 'Starting', 'Developing', 'Proficient', 'Expert']

export const levelName = (level: Level | undefined): string | undefined => (level ? LEVEL_NAMES[level] || undefined : undefined)

export const DIMENSION_LABELS: Record<QualityDimension, string> = {
  objective: 'Objective',
  context: 'Context you gave',
  constraints: 'Constraints',
  risks: 'Risks',
  ambiguity: 'Open points',
  success_criteria: 'Success criteria',
  audience_format: 'Audience and format',
}

export const GOAL_TEXT: Record<string, string> = {
  state_objective: 'State the result you want in 3 tasks',
  state_context: 'Give the background the model needs in 3 tasks',
  state_constraints: 'State your limits (scope, tools, time, style) in 3 tasks',
  state_risks: 'Say what could go wrong or is sensitive in 3 tasks',
  state_ambiguity: 'Resolve or flag the open points in 3 tasks',
  state_success_criteria: 'Say how you will judge the answer in 3 tasks',
  state_audience_format: 'Say who the answer is for and its format in 3 tasks',
  follow_recommendation: 'Use the recommended model in 3 tasks',
  one_model_per_chat: 'Stay with one model in 3 chats',
}

const CONFIDENCE_REASONS: Record<string, string> = { few_tasks: 'few tasks', varied_scores: 'varied scores', less_stable_dimension: 'harder to assess reliably' }
const MIN_TASKS = 5

type DimensionIndicator = { level: Level; tasks: number; confidence: string | null; confidence_reasons: string[] }
export type Pattern = { code: string; kind: 'improve' | 'positive'; hits: number; window: number; dimension: string | null; level_from: Level; level_to: Level; caveat: string | null }
/** GET /api/progress/indicators. `range.surface` is there only when the backend filtered by surface (plan task E0b). */
export type Indicators = {
  tasks: number
  assessed_tasks: number
  overall_level: Level
  dimensions: Record<string, DimensionIndicator>
  patterns: Pattern[]
  range: { last: number | null; days: number | null; surface?: string | null }
  feedback: { answered: number; solved: number }
  previous: { tasks: number; overall_level: Level; dimensions: Record<string, Level> } | null
}
export type WeeklyGoal = { week: string; goal: { code: string; target: number; progress: number; met: boolean; chosen: boolean }; alternatives: string[] }
export type Inbox = { pending: { analysis_id: string; title: string; created_at: string }[]; pending_count: number }

export type Surface = 'all' | 'ide'

export type LearningView = {
  surface: Surface
  /** False when the server has no learning views: the page then shows its other figures unfolded. */
  available: boolean
  note: string
  numbers: { label: string; value: string; sub: string }[] | null
  axes: { name: string; level: number; word: string; basis: string; confidence: string }[] | null
  radarNote: string
  pattern: string | null
  goal: { text: string; suggested: boolean; progress: number; target: number; line: string } | null
  pending: { id: string; title: string; when: string }[]
  /** Null when the list was not read: then `pendingNote` says why (PRG-03). */
  pendingCount: number | null
  pendingNote: string
}

/** The requests that failed for another reason than a server without that view. */
export type Unread = { indicators?: boolean; inbox?: boolean }

const dimensionLabel = (name: string | null) => (name ? DIMENSION_LABELS[name as QualityDimension] ?? name : '')

export function patternText(p: Pattern): string {
  const of = `${p.hits} of your last ${p.window}`
  switch (p.code) {
    case 'missing_dimension':
      return `You left out ${dimensionLabel(p.dimension).toLowerCase()} in ${of} tasks where it mattered.`
    case 'improving_dimension':
      return `${dimensionLabel(p.dimension)} improved from ${LEVEL_NAMES[p.level_from ?? 0]} to ${LEVEL_NAMES[p.level_to ?? 0]}.`
    case 'over_sizing':
      return `In ${of} tasks you chose a bigger model than recommended and it worked. A smaller one might have done it for less; this is a possible saving, not a proven one.`
    case 'under_sizing':
      return `In ${of} tasks you chose a smaller model than recommended and the task was not solved.${p.caveat === 'model_or_request' ? ' The way the task was described may also have played a part.' : ''}`
    case 'good_model_choice':
      return `You followed the recommendation and solved the task in ${of} tasks.`
    case 'coach_ignored':
      return `You turned down the Coach's rewrite in ${of} tasks where it found at least 2 gaps.`
    case 'coach_pays_off':
      return `In your tasks, accepting the Coach's rewrite went together with solving more tasks (${p.hits} of ${p.window} accepted rewrites solved). This is a correlation, not proof that the Coach caused it.`
    case 'long_chats':
      return `${of} solved chats needed more than twice your usual number of answers.`
    case 'model_switching':
      return `You switched model in the middle of the chat in ${of} chats.`
    default:
      return p.code
  }
}

function trend(now: Level, before: Level | undefined): string {
  if (!now || !before) return ''
  return now > before ? ' ↑' : now < before ? ' ↓' : ' →'
}

const isIndicators = (value: Partial<Indicators> | undefined): value is Indicators => Boolean(value && value.dimensions && Array.isArray(value.patterns) && value.feedback)

/** GET /api/progress/savings (FR-30). Absent from a server that does not have it. */
export type Savings = {
  status: 'off' | 'unavailable' | 'not_enough' | 'incomplete' | 'measured'
  calls?: number; unpriced?: number; min_calls?: number; reference_model?: string; prices_observed_on?: string
  ratio_percent?: number | null; cost_usd?: number | null; top_cost_usd?: number | null
}
const MIN_RATE_TASKS = 5

/** The same words as the web app; a figure only when the server measured one. */
export function savingsNumber(data: Savings | undefined): { label: string; value: string; sub: string } {
  const label = 'Estimated savings'
  const none = (sub: string) => ({ label, value: 'Not measured yet', sub })
  if (data?.status === 'unavailable') return none('The price reference does not match the catalogue, so nothing is claimed.')
  if (data?.status === 'not_enough') return none(`After ${data.min_calls} model calls with token counts. You have ${data.calls}.`)
  if (data?.status === 'incomplete') return none(`${data.unpriced} of ${data.calls} calls have no token count or no price, so no figure is shown.`)
  if (data?.status === 'measured' && typeof data.ratio_percent === 'number') {
    const saved = Math.round((100 - data.ratio_percent) * 10) / 10
    return { label, value: saved >= 0 ? `${saved}%` : `None: ${-saved}% dearer`, sub: `${data.calls} calls: US$${data.cost_usd?.toFixed(4)} against US$${data.top_cost_usd?.toFixed(4)} on ${data.reference_model} with the same tokens. Estimated at catalogue prices of ${data.prices_observed_on}, not what you paid; answer quality is not checked.` }
  }
  return none('Not switched on for this server. Until then no saving is claimed.')
}

/** What the Progress tab shows (PRG-01 to PRG-03). A figure the backend did not give is never made up. */
export function learningView(surface: Surface, indicators: Partial<Indicators> | undefined, goal: Partial<WeeklyGoal> | undefined, inbox: Partial<Inbox> | undefined, unread: Unread = {}, savings?: Savings): LearningView {
  const listed = Array.isArray(inbox?.pending)
  const pending = (inbox?.pending ?? []).map(item => ({ id: item.analysis_id, title: item.title || 'Untitled task', when: item.created_at }))
  // PRG-03: a list that was not read is not an empty one.
  const pendingCount = listed ? inbox?.pending_count ?? pending.length : null
  const pendingNote = listed ? '' : unread.inbox ? 'Your tasks without feedback could not be loaded. Try again in a moment.' : 'Tasks without feedback are not available from this server.'
  const view: LearningView = { surface, available: true, note: '', numbers: null, axes: null, radarNote: '', pattern: null, goal: null, pending, pendingCount, pendingNote }
  if (!isIndicators(indicators)) {
    view.available = false
    view.note = unread.indicators ? 'Your learning figures could not be loaded. Try again in a moment.' : 'Your learning figures are not available from this server.'
    return view
  }
  // PRG-02: an older backend ignores the filter and answers for every task.
  if (surface === 'ide' && indicators.range?.surface !== 'ide') {
    view.note = 'This server cannot filter IDE tasks yet, so no figure is shown for them. Choose All tasks to see your figures.'
    return view
  }
  const { answered, solved } = indicators.feedback
  view.numbers = [
    savingsNumber(savings),
    {
      label: 'Tasks solved',
      value: answered >= MIN_RATE_TASKS ? `${Math.round((100 * solved) / answered)}%` : answered > 0 ? `${solved} of ${answered}` : '—',
      sub: answered > 0 ? `${solved} of ${answered} tasks with feedback, at once or after refining` : 'Answer "Did this solve your task?" to see this.',
    },
    {
      label: 'Level',
      value: indicators.overall_level ? `${LEVEL_NAMES[indicators.overall_level]}${trend(indicators.overall_level, indicators.previous?.overall_level)}` : '—',
      sub: indicators.overall_level ? `Based on ${indicators.tasks} tasks` : `After ${MIN_TASKS} assessed tasks`,
    },
  ]
  // The radar waits for assessed tasks, not just analysed ones: 8 analyses with 1 scored would show it empty.
  if (indicators.tasks >= MIN_TASKS && !indicators.assessed_tasks) view.radarNote = 'How you describe tasks is not assessed yet: the assessment of request quality is not switched on in this version, so there are no levels.'
  else if (indicators.assessed_tasks < MIN_TASKS) {
    const count = indicators.tasks < MIN_TASKS
      ? `You have ${indicators.tasks} of ${MIN_TASKS} tasks so far.`
      : `You have ${indicators.assessed_tasks} of ${MIN_TASKS} assessed tasks so far. ${indicators.tasks - indicators.assessed_tasks} of your ${indicators.tasks} tasks have no quality scores yet.`
    view.radarNote = `Your learning profile is on its way. After ${MIN_TASKS} analysed tasks this shows the 7 dimensions of how you describe tasks. ${count}`
  }
  else {
    view.axes = (Object.keys(DIMENSION_LABELS) as QualityDimension[]).map(name => {
      const item = indicators.dimensions[name]
      const level = item?.level ?? 0
      const reasons = item?.confidence_reasons ?? []
      return {
        name: DIMENSION_LABELS[name],
        level,
        word: level ? `${LEVEL_NAMES[level]}${trend(level, indicators.previous?.dimensions[name])}` : '—',
        basis: item?.tasks ? `${item.tasks} ${item.tasks === 1 ? 'task' : 'tasks'}` : 'Not needed yet',
        confidence: item?.confidence ? `${item.confidence}${reasons.length ? ` (${reasons.map(reason => CONFIDENCE_REASONS[reason] ?? reason).join(', ')})` : ''}` : '—',
      }
    })
  }
  // The patterns carry no date: the first one to work on, else the first that goes well.
  const latest = indicators.patterns.find(p => p.kind === 'improve') ?? indicators.patterns[0]
  view.pattern = latest ? patternText(latest) : null
  // The weekly goal counts every task, so it is left out of the IDE figures.
  if (surface === 'all' && goal?.goal) {
    const { code, target, progress, met, chosen } = goal.goal
    view.goal = { text: GOAL_TEXT[code] ?? code, suggested: !chosen, progress, target, line: met ? `Done: ${progress} of ${target}. Well done.` : `${progress} of ${target} this week` }
  }
  return view
}

/** Why the backend refused a dispute (backend/app/learning_experience.py). */
export const DISPUTE_REFUSALS: Record<string, string> = {
  task_changed: 'This is not the request that was analysed. Analyse it again.',
  dispute_window_closed: 'The time to dispute this analysis has passed.',
  already_disputed: 'This part was already disputed.',
  nothing_to_dispute: 'There is nothing to dispute here.',
  dispute_capped: 'This request cannot score higher on this part. Add detail and analyse it again.',
  dispute_limit_reached: 'You reached the limit of disputes for today.',
  passage_not_in_task: 'That passage is not in the request you analysed.',
  quality_not_found: 'This analysis has no score to dispute.',
}
