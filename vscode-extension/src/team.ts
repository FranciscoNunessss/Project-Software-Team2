/**
 * Team Scope in the IDE (TEAM-01 to TEAM-08), in the words of the web app (frontend/src/Team*.tsx).
 *
 * Read only: the backend lets a token read team data and never change it, so every change is made in
 * the web app. Only GET requests are made here, for groups of the person's own list.
 */
import type { QualityDimension } from './api'
import { ApiError } from './backend'
import { DIMENSION_LABELS, GOAL_TEXT, LEVEL_NAMES, levelName } from './learning'

type Role = 'admin' | 'manager' | 'member'
type Group = { id: string; name: string; role: Role; size: number | null; member?: boolean }
type Organisation = { id: string; name: string; demo: boolean; role: 'admin' | 'member'; groups: Group[] }
type Figures = { calls?: number; unpriced_calls?: number; partly_rate?: number | null;
  tokens_in: number; tokens_out: number; est_cost_eur: number; tasks: number
  acceptance_rate: number | null; over_sized_rate: number | null; under_sized_rate: number | null
  feedback: number | null; resolved_rate: number | null
  clear_rate?: number | null; web_tasks?: number | null; ide_tasks?: number | null
}
type GroupDashboard = {
  source: string; usage_source: string; min_group_size: number; enough_members: boolean
  weeks: ({ week: string; open: boolean; enough_members: boolean } & Partial<Figures>)[]
  totals: Figures | null; price_catalog_date: string | null
}
type Dimension = { enough: false } | { enough: true; median: number; previous: number | null; distribution: number[] }
type GroupLearning = {
  min_group_size: number; until: string
  dimensions: Record<string, Dimension>
  patterns: { code: string; dimension: string | null; share: number }[]
  feedback: { enough: boolean; response_rate?: number }
  coach: { available: boolean; enough?: boolean; accepted_rate?: number; solved_when_accepted?: number | null; solved_when_not?: number | null }
}
type Goal = { code: string; enough_members: boolean; met: number | null; tasks: number | null }
type TeamGoal = { group: string; goal: Goal | null }
type Overview = { usage_source: string; min_group_size: number; groups: { name: string; organisation: string; totals: Figures | null }[] }
type Consent = { enabled: boolean; consented: boolean; granted_at: number | null }
type MemberView = {
  tasks: number
  overall_level: number | null
  dimensions: Record<string, { level: number | null; tasks: number }>
  patterns: { code: string; kind: 'improve' | 'positive'; hits: number; window: number; dimension: string | null; caveat: string | null }[]
}

export const TEAM_WEEKS = [4, 8, 12]
export type TeamRoute = { view: 'list' | 'dashboard' | 'sharing' | 'compare'; id?: string; weeks: number }

type Axis = { name: string; level: number; word: string }
type Tile = { label: string; value: string; detail: string }
export type TeamList = {
  view: 'list'; note: string; web: string; compare: boolean
  organisations: { name: string; tag: string; empty: string; groups: { id: string; name: string; detail: string; dashboard: boolean; sharing: boolean }[] }[]
}
export type TeamLearningPanel = {
  lead: string; axes: Axis[] | null; radarNote: string
  rows: { name: string; level: string; detail: string }[]
  patterns: { text: string; advice: string }[]
  tiles: Tile[]
  goal: { text: string; progress: string } | null
}
export type TeamDashboardPage = {
  view: 'dashboard'; id: string; name: string; weeks: number; lead: string; error: string; web: string
  notes: string[]; notEnough: string | null; tiles: Tile[]; table: { week: string; cells: string[] | null }[]
  learning: TeamLearningPanel | null; learningNote: string
}
export type TeamSharingPage = {
  view: 'sharing'; id: string; name: string; lead: string; error: string; web: string; off: string | null; state: string | null
  mirror: { title: string; error: string; summary: string; axes: Axis[] | null; rows: { name: string; level: string; basis: string }[]; patterns: string[] } | null
}
export type TeamComparePage = {
  view: 'compare'; weeks: number; lead: string; error: string; notes: string[]
  groups: { name: string; organisation: string }[]; rows: { label: string; cells: string[] }[]
}
export type TeamPage = TeamList | TeamDashboardPage | TeamSharingPage | TeamComparePage

const UNAVAILABLE = 'This view is not available to you.'
const REFUSALS: Record<string, string> = {
  group_not_found: 'This group is not available to you any more.',
  team_role_required: 'Your role in this group does not allow this view.',
  not_a_group_member: 'You are not a member of this group, so there is nothing to share.',
  member_view_off: 'The individual view is not switched on in this version.',
}
// The advice of the web app's educator cards (frontend/src/educatorCards.ts) for the shared patterns.
const ADVICE: Record<string, string> = {
  missing_dimension: 'Before you send, add one sentence for the missing part. The Coach can point it out on your next task.',
  over_sizing: 'Try the recommended model first; switch up only if the answer falls short.',
  under_sizing: 'For tasks like these, start with the recommended model. If the request was vague, the Coach can help too.',
  coach_ignored: 'Read the rewrite before you dismiss it; you can keep only the parts you agree with.',
  long_chats: 'When a chat runs long, note what you had to add, and put it in the first message next time.',
  model_switching: 'Analyse the task first and stay with the recommended model unless it clearly falls short.',
}
const PATTERN_NAMES: Record<string, string> = {
  missing_dimension: 'leave out', over_sizing: 'choose a bigger model than recommended', under_sizing: 'choose a smaller model and do not solve the task',
  coach_ignored: "turn down the Coach's rewrite", long_chats: 'have unusually long chats', model_switching: 'switch model in the middle of a chat',
}
const DIMENSIONS = Object.keys(DIMENSION_LABELS) as QualityDimension[]

const percent = (value: number | null | undefined) => (value === null || value === undefined ? '—' : `${value}%`)
const tokens = (value: number | undefined) => (value === undefined ? '—' : value >= 1000 ? `${(value / 1000).toFixed(1)}k` : String(value))
const euros = (value: number | undefined) => (value === undefined ? '—' : `€${value.toFixed(value < 1 ? 4 : 2)}`)
const dimensionLabel = (name: string | null) => (name ? DIMENSION_LABELS[name as QualityDimension] ?? name : '')

type Get = <T>(path: string) => Promise<T>
type Answer<T> = { data: T; refusal?: undefined } | { data?: undefined; refusal: string }

/** A refusal of the backend becomes a sentence; a rejected session and everything else is thrown. */
async function ask<T>(get: Get, path: string): Promise<Answer<T>> {
  try {
    return { data: await get<T>(path) }
  } catch (error) {
    if (!(error instanceof ApiError) || error.status === 401) throw error
    return { refusal: REFUSALS[error.detail] ?? error.friendly }
  }
}

const managed = (group: Group) => group.role === 'admin' || group.role === 'manager'
// An older server does not say whether an admin is also in the group: then only non-admins are.
const inGroup = (group: Group) => group.member ?? group.role !== 'admin'

function list(organisations: Organisation[], note = ''): TeamList {
  return {
    view: 'list',
    note: note || (organisations.length ? '' : 'You are in no organisation yet. Start one, or open an invite link, in the web app.'),
    web: 'Creating organisations and groups, invites, members and the learning controls are done in the web app, after signing in there.',
    compare: organisations.flatMap(o => o.groups).filter(managed).length > 1,
    organisations: organisations.map(o => ({
      name: o.name,
      tag: `${o.demo ? 'Demo · ' : ''}${o.role === 'admin' ? 'Admin' : 'Member'}`,
      empty: o.groups.length ? '' : o.role === 'admin' ? 'No groups yet.' : 'You are in no group of this organisation.',
      groups: o.groups.map(g => {
        const role = g.role === 'admin' ? 'You run this organisation' : g.role === 'manager' ? 'Manager' : 'Member'
        const size = typeof g.size === 'number' ? ` · ${g.size} member${g.size === 1 ? '' : 's'}` : ''
        return { id: g.id, name: g.name, detail: role + size, dashboard: managed(g), sharing: inGroup(g) }
      }),
    })),
  }
}

function figureTiles(data: GroupDashboard, totals: Figures): Tile[] {
  const tiles: Tile[] = [
    { label: 'Tokens', value: tokens(totals.tokens_in + totals.tokens_out), detail: `${tokens(totals.tokens_in)} in · ${tokens(totals.tokens_out)} out` },
    { label: 'Estimated cost', value: euros(totals.est_cost_eur), detail: `${data.price_catalog_date ? `Estimated at catalog prices of ${data.price_catalog_date}` : 'Estimated'}${totals.unpriced_calls ? `. ${totals.unpriced_calls} of ${totals.calls} calls have no price or token count and are not fully included` : ''}` },
    { label: 'Solved at once', value: percent(totals.resolved_rate), detail: totals.feedback === null ? 'Not enough members answered' : `Plus ${percent(totals.partly_rate)} after refining, of ${totals.feedback} answers to "Did it solve it?"` },
    { label: 'Took the recommendation', value: percent(totals.acceptance_rate), detail: `Over-sized ${percent(totals.over_sized_rate)} · under-sized ${percent(totals.under_sized_rate)}` },
  ]
  if (data.source !== 'stored') return tiles
  const split = totals.web_tasks !== null && totals.web_tasks !== undefined
  tiles.push(
    { label: 'Clearly framed', value: percent(totals.clear_rate), detail: 'Share of request-quality scores that are clear' },
    { label: 'Web and IDE tasks', value: split ? `${totals.web_tasks} / ${totals.ide_tasks}` : '—', detail: split ? 'Web / IDE' : 'Not available yet, or too few people on one side' },
  )
  return tiles
}

/** `until` is the Monday of the open week, so the closed weeks end the day before. */
function lastClosedDay(until: string): string {
  const day = new Date(`${until}T00:00:00Z`)
  if (Number.isNaN(day.getTime())) return until
  day.setUTCDate(day.getUTCDate() - 1)
  return day.toISOString().slice(0, 10)
}

const goalProgress = (goal: Goal) => (goal.enough_members ? `${goal.met} of ${goal.tasks} tasks this week met it.` : 'Progress appears once at least 5 members have tasks this week.')
const goalText = (code: string) => GOAL_TEXT[code] ?? code

function learningPanel(data: GroupLearning, goal: TeamGoal): TeamLearningPanel {
  const items = DIMENSIONS.map(name => {
    const item = data.dimensions[name]
    return { name: DIMENSION_LABELS[name], item: item?.enough ? item : undefined }
  })
  const any = items.some(entry => entry.item)
  const trend = (now: number, before: number | null) => (before === null ? '—' : now > before ? '↑ up' : now < before ? '↓ down' : '→ same')
  return {
    lead: `Closed weeks up to ${lastClosedDay(data.until)}. Each number needs at least ${data.min_group_size} people behind it.`,
    axes: any ? items.map(({ name, item }) => ({ name, level: item?.median ?? 0, word: levelName(item?.median) ?? 'Not enough members' })) : null,
    radarNote: any ? '' : `Not assessed yet: fewer than ${data.min_group_size} members have a level on any dimension.`,
    rows: any
      ? items.map(({ name, item }) => ({
          name,
          level: levelName(item?.median) ?? '—',
          detail: item ? [`Trend ${trend(item.median, item.previous)}`, ...item.distribution.map((count, index) => `${LEVEL_NAMES[index + 1]} ${count}`)].join(' · ') : 'Not enough members',
        }))
      : [],
    patterns: data.patterns.map(p => {
      const missing = p.code === 'missing_dimension' && p.dimension ? ` ${p.dimension === 'context' ? 'context' : dimensionLabel(p.dimension).toLowerCase()}` : ''
      return { text: `${p.share}% ${PATTERN_NAMES[p.code] ?? p.code}${missing}.`, advice: ADVICE[p.code] ? `Advice for the team: ${ADVICE[p.code]}` : '' }
    }),
    tiles: [
      { label: 'Feedback response rate', value: percent(data.feedback.response_rate), detail: 'Share of tasks with feedback: how far to trust the numbers' },
      {
        label: 'Coach suggestions accepted',
        value: percent(data.coach.accepted_rate),
        detail: !data.coach.available ? 'Not recorded yet' : data.coach.enough ? `Solved when accepted ${percent(data.coach.solved_when_accepted)} · when not ${percent(data.coach.solved_when_not)}` : 'Not enough members',
      },
    ],
    goal: goal.goal ? { text: goalText(goal.goal.code), progress: goalProgress(goal.goal) } : null,
  }
}

async function dashboard(get: Get, group: Group, weeks: number): Promise<TeamDashboardPage> {
  const path = `/api/groups/${encodeURIComponent(group.id)}`
  const [main, learning, goal] = await Promise.all([
    ask<GroupDashboard>(get, `${path}/dashboard?weeks=${weeks}`),
    ask<GroupLearning>(get, `${path}/learning?weeks=${weeks}`),
    ask<TeamGoal>(get, `${path}/goal`),
  ])
  const data = main.data
  const minimum = data?.min_group_size ?? 5
  const totals = data?.totals
  const notes: string[] = []
  if (data?.source === 'mock') notes.push('Demo data: these numbers are synthetic.')
  if (data?.source === 'stored' && data.usage_source === 'mock') notes.push("Tokens and cost are demo numbers until real usage records arrive (WS1 gateway). The other figures are the group's own.")
  const panel = data && learning.data && goal.data ? learningPanel(learning.data, goal.data) : null
  return {
    view: 'dashboard',
    id: group.id,
    name: group.name,
    weeks,
    lead: `Totals for the group, by week. A week with fewer than ${minimum} people using AdaptAI shows no numbers, so nobody can be singled out.`,
    error: main.refusal ?? '',
    web: 'Choosing the team goal and seeing the members who share their learning are done in the web app.',
    notes,
    notEnough: data && !data.enough_members ? `Not enough members yet. Numbers appear once at least ${minimum} people in this group use AdaptAI in the same week.` : null,
    tiles: data && totals ? figureTiles(data, totals) : [],
    table: data && totals
      ? data.weeks.map(w => ({
          week: `${w.week}${w.open ? ' (so far)' : ''}`,
          cells: w.enough_members
            ? [tokens((w.tokens_in ?? 0) + (w.tokens_out ?? 0)), euros(w.est_cost_eur), percent(w.resolved_rate), percent(w.acceptance_rate), `${percent(w.over_sized_rate)} / ${percent(w.under_sized_rate)}`]
            : null,
        }))
      : [],
    learning: panel,
    learningNote: data && !panel ? 'Could not load the learning figures.' : '',
  }
}

/** The sentences the member and the manager both read (TeamSharing.tsx). */
function memberPattern(p: MemberView['patterns'][number]): string {
  const dimension = dimensionLabel(p.dimension).toLowerCase()
  const of = `${p.hits} of the last ${p.window}`
  switch (p.code) {
    case 'missing_dimension': return `Left out ${dimension} in ${of} tasks where it mattered.`
    case 'improving_dimension': return `Improved in ${dimension}.`
    case 'over_sizing': return `Chose a bigger model than recommended, and it worked, in ${of} tasks (a possible saving, not a proven one).`
    case 'under_sizing': return `Chose a smaller model than recommended and did not solve the task in ${of} tasks.${p.caveat === 'model_or_request' ? ' The description of the task may also have played a part.' : ''}`
    case 'good_model_choice': return `Followed the recommendation and solved the task in ${of} tasks.`
    case 'coach_ignored': return `Turned down the Coach's rewrite in ${of} tasks with at least 2 gaps.`
    case 'coach_pays_off': return "Accepting the Coach's rewrite went together with solving more tasks (a correlation, not proof)."
    case 'long_chats': return `${of} solved chats needed more than twice the usual number of answers.`
    case 'model_switching': return `Switched model in the middle of the chat in ${of} chats.`
    default: return p.code
  }
}

function mirror(answer: Answer<MemberView>, consented: boolean): NonNullable<TeamSharingPage['mirror']> {
  const title = consented ? 'What your managers see' : 'What your managers would see'
  const data = answer.data
  if (!data) return { title, error: answer.refusal ?? '', summary: '', axes: null, rows: [], patterns: [] }
  const items = DIMENSIONS.map(name => ({ name: DIMENSION_LABELS[name], item: data.dimensions[name] }))
  return {
    title,
    error: '',
    summary: `${data.tasks} counted task${data.tasks === 1 ? '' : 's'} · level ${levelName(data.overall_level) ?? 'not available yet'}`,
    axes: items.some(entry => entry.item?.level) ? items.map(({ name, item }) => ({ name, level: item?.level ?? 0, word: levelName(item?.level) ?? '—' })) : null,
    rows: items.map(({ name, item }) => ({ name, level: levelName(item?.level) ?? '—', basis: item?.tasks ? `${item.tasks} ${item.tasks === 1 ? 'task' : 'tasks'}` : '—' })),
    patterns: data.patterns.map(p => `${p.kind === 'improve' ? 'To work on: ' : 'Going well: '}${memberPattern(p)}`),
  }
}

async function sharing(get: Get, group: Group): Promise<TeamSharingPage> {
  const path = `/api/groups/${encodeURIComponent(group.id)}/consent`
  const answer = await ask<Consent>(get, path)
  const consent = answer.data
  const view = consent?.enabled ? await ask<MemberView>(get, `${path}/view`) : undefined
  const decided = consent && (consent.enabled || consent.consented)
  return {
    view: 'sharing',
    id: group.id,
    name: group.name,
    lead: 'You decide whether the managers of this group see your levels, radar and patterns. They never see your tasks or anything you wrote. Off unless you turn it on; turning it off hides it at once.',
    error: answer.refusal ?? '',
    web: decided ? 'Turn sharing on or off in the web app. Turning it off hides your learning at once.' : '',
    off: consent && !consent.enabled ? 'The individual view is not switched on in this version: managers see group totals only.' : null,
    state: !decided ? null : consent.consented && consent.granted_at ? `Shared since ${new Date(consent.granted_at * 1000).toLocaleDateString()}.` : 'Not shared. Managers cannot see you individually.',
    mirror: consent && view ? mirror(view, consent.consented) : null,
  }
}

const COMPARED: [string, (f: Figures) => string][] = [
  ['Tokens', f => tokens(f.tokens_in + f.tokens_out)],
  ['Estimated cost', f => euros(f.est_cost_eur)],
  ['Tasks', f => String(f.tasks)],
  ['Solved at once', f => percent(f.resolved_rate)],
  ['Solved after refining', f => percent(f.partly_rate)],
  ['Took the recommendation', f => percent(f.acceptance_rate)],
  ['Over-sized', f => percent(f.over_sized_rate)],
  ['Under-sized', f => percent(f.under_sized_rate)],
]

async function compare(get: Get, weeks: number): Promise<TeamComparePage> {
  const answer = await ask<Overview>(get, `/api/teams/overview?weeks=${weeks}`)
  const data = answer.data
  const groups = data?.groups ?? []
  return {
    view: 'compare',
    weeks,
    lead: `The same figures for each group you run. A group with fewer than ${data?.min_group_size ?? 5} people using AdaptAI shows no numbers.`,
    error: answer.refusal ?? '',
    notes: data?.usage_source === 'mock' ? ['Tokens and cost are demo numbers until real usage records arrive (WS1 gateway). Demo organisations are synthetic throughout.'] : [],
    groups: groups.map(g => ({ name: g.name, organisation: g.organisation })),
    rows: groups.length ? COMPARED.map(([label, value]) => ({ label, cells: groups.map(g => (g.totals ? value(g.totals) : 'Not enough members')) })) : [],
  }
}

/** What the Team tab shows for a route. The list is read first: nothing else is asked for outside it. */
export async function loadTeam(route: TeamRoute, get: Get): Promise<TeamPage> {
  let organisations: Organisation[]
  try {
    const answer = await get<Organisation[]>('/api/organisations')
    organisations = Array.isArray(answer) ? answer : []
  } catch (error) {
    if (!(error instanceof ApiError) || (error.status !== 404 && error.status !== 405)) throw error
    return { view: 'list', note: 'Team is not available from this server.', web: '', compare: false, organisations: [] }
  }
  if (route.view === 'list') return list(organisations)
  const groups = organisations.flatMap(o => o.groups)
  if (route.view === 'compare') return groups.filter(managed).length > 1 ? compare(get, route.weeks) : list(organisations, UNAVAILABLE)
  const group = groups.find(g => g.id === route.id)
  if (group && route.view === 'dashboard' && managed(group)) return dashboard(get, group, route.weeks)
  if (group && route.view === 'sharing' && inGroup(group)) return sharing(get, group)
  return list(organisations, UNAVAILABLE)
}

export type MyTeamGoal = { title: string; text: string; progress: string }

/** GET /api/progress/team-goals, shown on the Progress tab next to the person's own goal. */
export function teamGoals(body: { goals?: TeamGoal[] } | undefined): MyTeamGoal[] {
  return (body?.goals ?? []).flatMap(item => (item.goal ? [{ title: `${item.group}: team goal`, text: goalText(item.goal.code), progress: goalProgress(item.goal) }] : []))
}
