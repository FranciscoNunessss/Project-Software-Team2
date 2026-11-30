// Synthetic Team Scope answers, shaped like backend/app/teams.py, team_dashboard.py, team_learning.py,
// team_goals.py and team_consent.py. Used by team.test.js and team.browser.cjs.
const ORGANISATIONS = [
  {
    id: 'o1', name: 'Acme', demo: false, role: 'admin', allow_pause: true, allow_reset: true,
    groups: [
      { id: 'g1', name: 'Design', role: 'admin', member: false, size: 7 },
      { id: 'g2', name: 'Platform', role: 'admin', member: true, size: 1 },
    ],
  },
  {
    id: 'o2', name: 'Northwind', demo: true, role: 'member', allow_pause: true, allow_reset: true,
    groups: [
      { id: 'g3', name: 'Support', role: 'manager', size: 6 },
      { id: 'g4', name: 'Field', role: 'member', size: null },
    ],
  },
]
const TOTALS = { calls: 90, tokens_in: 12000, tokens_out: 3500, est_cost_eur: 0.42, tasks: 42, acceptance_rate: 62.5, over_sized_rate: 20, under_sized_rate: 5, feedback: 25, resolved_rate: 80, partly_rate: 8, clear_rate: 55, web_tasks: 30, ide_tasks: 12 }
const DASHBOARD = {
  group: { id: 'g1', name: 'Design' }, source: 'stored', usage_source: 'mock', min_group_size: 5, enough_members: true, price_catalog_date: '2026-11-01', totals: TOTALS,
  weeks: [{ week: '2026-11-16', open: false, enough_members: true, ...TOTALS, est_cost_eur: 12.5 }, { week: '2026-11-23', open: true, enough_members: false }],
}
const LEARNING = {
  min_group_size: 5, until: '2026-11-22', enough_members: true,
  dimensions: {
    objective: { enough: true, median: 3, previous: 2, distribution: [0, 1, 4, 1] },
    context: { enough: false },
    constraints: { enough: true, median: 2, previous: 2, distribution: [1, 4, 1, 0] },
    risks: { enough: false },
    ambiguity: { enough: true, median: 1, previous: null, distribution: [5, 1, 0, 0] },
    success_criteria: { enough: true, median: 2, previous: 3, distribution: [2, 3, 1, 0] },
    audience_format: { enough: true, median: 4, previous: 3, distribution: [0, 0, 2, 4] },
  },
  patterns: [{ code: 'missing_dimension', dimension: 'success_criteria', share: 60 }, { code: 'over_sizing', dimension: null, share: 40 }],
  feedback: { enough: true, response_rate: 75 },
  coach: { available: false },
}
const GOAL = { group: 'Design', week: '2026-W49', goal: { code: 'state_success_criteria', enough_members: true, met: 4, tasks: 9 }, suggestions: ['follow_recommendation'] }
const OVERVIEW = {
  usage_source: 'mock', min_group_size: 5, weeks: 4,
  groups: [
    { id: 'g1', name: 'Design', organisation: 'Acme', source: 'stored', enough_members: true, totals: TOTALS },
    { id: 'g3', name: 'Support', organisation: 'Northwind', source: 'mock', enough_members: false, totals: null },
  ],
}
const CONSENT = { enabled: true, consented: false, granted_at: null }
const level = (value, tasks = 6) => ({ level: value, tasks: value ? tasks : 0, confidence: value ? 'medium' : null })
const MIRROR = {
  tasks: 6, overall_level: 2,
  dimensions: { objective: level(3), context: level(null), constraints: level(2), risks: level(null), ambiguity: level(1), success_criteria: level(2), audience_format: level(3) },
  patterns: [
    { code: 'missing_dimension', kind: 'improve', hits: 3, window: 5, dimension: 'success_criteria', caveat: null },
    { code: 'good_model_choice', kind: 'positive', hits: 4, window: 5, dimension: null, caveat: null },
  ],
}
const MY_GOALS = { goals: [{ group: 'Design', week: '2026-W49', goal: { code: 'follow_recommendation', enough_members: true, met: 2, tasks: 8 } }, { group: 'Field', week: '2026-W49', goal: null }] }

const responses = () => ({
  '/api/organisations': ORGANISATIONS,
  '/api/groups/g1/dashboard': DASHBOARD,
  '/api/groups/g1/learning': LEARNING,
  '/api/groups/g1/goal': GOAL,
  '/api/groups/g3/dashboard': { ...DASHBOARD, group: { id: 'g3', name: 'Support' } },
  '/api/groups/g3/learning': LEARNING,
  '/api/groups/g3/goal': { ...GOAL, group: 'Support' },
  '/api/groups/g3/consent': CONSENT,
  '/api/groups/g3/consent/view': MIRROR,
  '/api/groups/g4/consent': CONSENT,
  '/api/groups/g4/consent/view': MIRROR,
  '/api/teams/overview': OVERVIEW,
})

module.exports = { ORGANISATIONS, TOTALS, DASHBOARD, LEARNING, GOAL, OVERVIEW, CONSENT, MIRROR, MY_GOALS, responses }
