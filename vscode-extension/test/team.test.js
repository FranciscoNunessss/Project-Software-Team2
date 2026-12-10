// Team Scope in the IDE, read only. Requirements TEAM-01 to TEAM-08 of docs/vscode-extension.md.
const test = require('node:test')
const assert = require('node:assert/strict')
const { installVscode } = require('./helpers')

installVscode({ backendUrl: 'http://127.0.0.1:1', webAppUrl: '' })
const { loadTeam, teamGoals } = require('../dist/team.js')
const { Dashboard } = require('../dist/dashboard.js')
const { ApiError } = require('../dist/backend.js')
const { startDiagnostics, beginTiming, diagnosticSamples, stopDiagnostics } = require('../dist/diagnostics.js')
const team = require('./team-data')

/** A backend stand-in: answers by path without the query, and records every path asked. */
function reader(responses) {
  const asked = []
  const get = async path => {
    asked.push(path)
    const value = responses[path.split('?')[0]]
    if (value instanceof Error) throw value
    if (value === undefined) throw new ApiError(404, 'Not Found')
    return value
  }
  return { get, asked }
}
const all = () => team.responses()
const page = async (route, responses = all()) => loadTeam(route, reader(responses).get)

test('team_01 organisations and groups with their role and size, in the web app words', async () => {
  const view = await page({ view: 'list' })
  assert.equal(view.note, '')
  assert.deepEqual(view.organisations.map(o => [o.name, o.tag]), [['Acme', 'Admin'], ['Northwind', 'Demo · Member']])
  assert.deepEqual(view.organisations[0].groups.map(g => [g.name, g.detail, g.dashboard, g.sharing]), [
    ['Design', 'You run this organisation · 7 members', true, false],
    ['Platform', 'You run this organisation · 1 member', true, true],
  ])
  assert.deepEqual(view.organisations[1].groups.map(g => [g.name, g.detail, g.dashboard, g.sharing]), [
    ['Support', 'Manager · 6 members', true, true],
    ['Field', 'Member', false, true],
  ])
  assert.equal(view.compare, true)
  assert.match(view.web, /web app, after signing in there/)
})

test('team_01 nobody’s organisation, an empty organisation and a server without Team Scope say what to do', async () => {
  const none = await page({ view: 'list' }, { '/api/organisations': [] })
  assert.match(none.note, /You are in no organisation yet.*web app/)
  assert.equal(none.compare, false)
  const empty = await page({ view: 'list' }, { '/api/organisations': [{ id: 'o', name: 'New', demo: false, role: 'admin', groups: [] }, { id: 'p', name: 'Other', demo: false, role: 'member', groups: [] }] })
  assert.deepEqual(empty.organisations.map(o => o.empty), ['No groups yet.', 'You are in no group of this organisation.'])
  const older = await page({ view: 'list' }, {})
  assert.equal(older.note, 'Team is not available from this server.')
  assert.deepEqual(older.organisations, [])
  assert.equal(older.web, '')
  await assert.rejects(page({ view: 'list' }, { '/api/organisations': new ApiError(500, 'boom') }), /500/, 'a broken server is not "no teams"')
})

test('team_02 the dashboard has the totals, the weeks and the demo notes', async () => {
  const r = reader(all())
  const view = await loadTeam({ view: 'dashboard', id: 'g1', weeks: 8 }, r.get)
  assert.ok(r.asked.includes('/api/groups/g1/dashboard?weeks=8'))
  assert.equal(view.name, 'Design')
  assert.equal(view.weeks, 8)
  assert.match(view.lead, /fewer than 5 people using AdaptAI shows no numbers/)
  assert.deepEqual(view.notes, ['Tokens and cost are demo numbers until real usage records arrive (WS1 gateway). The other figures are the group\'s own.'])
  assert.equal(view.notEnough, null)
  assert.deepEqual(view.tiles.map(t => [t.label, t.value]), [
    ['Tokens', '15.5k'], ['Estimated cost', '€0.4200'], ['Solved at once', '80%'], ['Took the recommendation', '62.5%'], ['Clearly framed', '55%'], ['Web and IDE tasks', '30 / 12'],
  ])
  assert.equal(view.tiles[0].detail, '12.0k in · 3.5k out')
  assert.equal(view.tiles[1].detail, 'Estimated at catalog prices of 2026-11-01')
  assert.equal(view.tiles[3].detail, 'Over-sized 20% · under-sized 5%')
  assert.deepEqual(view.table, [
    { week: '2026-11-16', cells: ['15.5k', '€12.50', '80%', '62.5%', '20% / 5%'] },
    { week: '2026-11-23 (so far)', cells: null },
  ])
})

test('team_02 a group under the minimum size shows no number, and demo data says so', async () => {
  const responses = all()
  responses['/api/groups/g1/dashboard'] = { ...team.DASHBOARD, source: 'mock', enough_members: false, totals: null, weeks: [{ week: '2026-11-23', open: false, enough_members: false }] }
  const view = await page({ view: 'dashboard', id: 'g1', weeks: 4 }, responses)
  assert.deepEqual(view.notes, ['Demo data: these numbers are synthetic.'])
  assert.match(view.notEnough, /at least 5 people in this group use AdaptAI in the same week/)
  assert.deepEqual(view.tiles, [])
  assert.deepEqual(view.table, [], 'like the web app, no table without totals')
})

test('team_02 unknown figures are a dash, and a mock group has no stored-only tiles', async () => {
  const responses = all()
  responses['/api/groups/g1/dashboard'] = { ...team.DASHBOARD, source: 'mock', usage_source: 'mock', price_catalog_date: null, totals: { ...team.TOTALS, resolved_rate: null, feedback: null, web_tasks: null, ide_tasks: null } }
  const view = await page({ view: 'dashboard', id: 'g1', weeks: 4 }, responses)
  assert.deepEqual(view.tiles.map(t => t.label), ['Tokens', 'Estimated cost', 'Solved at once', 'Took the recommendation'])
  assert.deepEqual([view.tiles[1].detail, view.tiles[2].value, view.tiles[2].detail], ['Estimated', '—', 'Not enough members answered'])
})

test('team_03 how the group learns: levels, trend, distribution, patterns with advice, rates and goal', async () => {
  const { learning } = await page({ view: 'dashboard', id: 'g1', weeks: 4 })
  assert.match(learning.lead, /Closed weeks up to 2026-11-22\. Each number needs at least 5 people/)
  assert.equal(learning.axes.length, 7)
  assert.deepEqual(learning.axes.slice(0, 2).map(a => [a.name, a.level]), [['Objective', 3], ['Context you gave', 0]])
  assert.deepEqual(learning.rows.slice(0, 2), [
    { name: 'Objective', level: 'Proficient', detail: 'Trend ↑ up · Starting 0 · Developing 1 · Proficient 4 · Expert 1' },
    { name: 'Context you gave', level: '—', detail: 'Not enough members' },
  ])
  assert.deepEqual(learning.patterns.map(p => p.text), ['60% leave out success criteria.', '40% choose a bigger model than recommended.'])
  assert.match(learning.patterns[0].advice, /^Advice for the team: Before you send, add one sentence for the missing part\./)
  assert.deepEqual(learning.tiles.map(t => [t.label, t.value, t.detail]), [
    ['Feedback response rate', '75%', 'Share of tasks with feedback: how far to trust the numbers'],
    ['Coach suggestions accepted', '—', 'Not recorded yet'],
  ])
  assert.deepEqual(learning.goal, { text: 'Say how you will judge the answer in 3 tasks', progress: '4 of 9 tasks this week met it.' })
})

test('team_03 without enough members every learning figure says so', async () => {
  const responses = all()
  responses['/api/groups/g1/learning'] = { min_group_size: 5, until: '2026-11-22', enough_members: false, dimensions: {}, patterns: [], feedback: { enough: false }, coach: { available: true, enough: false } }
  responses['/api/groups/g1/goal'] = { group: 'Design', week: 'w', goal: { code: 'follow_recommendation', enough_members: false, met: null, tasks: null } }
  const { learning } = await page({ view: 'dashboard', id: 'g1', weeks: 4 }, responses)
  assert.equal(learning.axes, null)
  assert.match(learning.radarNote, /Not assessed yet: fewer than 5 members/)
  assert.deepEqual(learning.patterns, [])
  assert.equal(learning.tiles[1].detail, 'Not enough members')
  assert.equal(learning.goal.progress, 'Progress appears once at least 5 members have tasks this week.')
  const noGoal = await page({ view: 'dashboard', id: 'g1', weeks: 4 }, { ...all(), '/api/groups/g1/goal': { group: 'Design', week: 'w', goal: null } })
  assert.equal(noGoal.learning.goal, null)
})

test('team_04 the groups a person runs, side by side', async () => {
  const r = reader(all())
  const view = await loadTeam({ view: 'compare', weeks: 12 }, r.get)
  assert.ok(r.asked.includes('/api/teams/overview?weeks=12'))
  assert.deepEqual(view.groups, [{ name: 'Design', organisation: 'Acme' }, { name: 'Support', organisation: 'Northwind' }])
  assert.deepEqual(view.rows.map(row => row.label), ['Tokens', 'Estimated cost', 'Tasks', 'Solved at once', 'Solved after refining', 'Took the recommendation', 'Over-sized', 'Under-sized'])
  assert.deepEqual(view.rows[0].cells, ['15.5k', 'Not enough members'])
  assert.match(view.notes[0], /demo numbers/)
})

test('team_05 a member sees their sharing state and what the managers would see', async () => {
  const view = await page({ view: 'sharing', id: 'g4', weeks: 4 })
  assert.equal(view.name, 'Field')
  assert.match(view.lead, /never see your tasks or anything you wrote/)
  assert.equal(view.off, null)
  assert.equal(view.state, 'Not shared. Managers cannot see you individually.')
  assert.equal(view.mirror.title, 'What your managers would see')
  assert.equal(view.mirror.summary, '6 counted tasks · level Developing')
  assert.equal(view.mirror.axes.length, 7)
  assert.deepEqual(view.mirror.rows[0], { name: 'Objective', level: 'Proficient', basis: '6 tasks' })
  assert.deepEqual(view.mirror.rows[1], { name: 'Context you gave', level: '—', basis: '—' })
  assert.deepEqual(view.mirror.patterns, [
    'To work on: Left out success criteria in 3 of the last 5 tasks where it mattered.',
    'Going well: Followed the recommendation and solved the task in 4 of the last 5 tasks.',
  ])
})

test('team_05 shared since a date, and a version without the individual view', async () => {
  const shared = await page({ view: 'sharing', id: 'g4', weeks: 4 }, { ...all(), '/api/groups/g4/consent': { enabled: true, consented: true, granted_at: 1764000000 } })
  assert.equal(shared.state, `Shared since ${new Date(1764000000000).toLocaleDateString()}.`)
  assert.equal(shared.mirror.title, 'What your managers see')
  const r = reader({ ...all(), '/api/groups/g4/consent': { enabled: false, consented: false, granted_at: null } })
  const off = await loadTeam({ view: 'sharing', id: 'g4', weeks: 4 }, r.get)
  assert.equal(off.off, 'The individual view is not switched on in this version: managers see group totals only.')
  assert.equal(off.state, null)
  assert.equal(off.mirror, null)
  assert.equal(r.asked.some(path => path.endsWith('/consent/view')), false)
})

test('team_06 team goals are written like in the web app', () => {
  assert.deepEqual(teamGoals(team.MY_GOALS), [{ title: 'Design: team goal', text: 'Use the recommended model in 3 tasks', progress: '2 of 8 tasks this week met it.' }])
  for (const missing of [undefined, {}, { goals: [] }]) assert.deepEqual(teamGoals(missing), [])
})

test('team_07 only groups of the list and views the role allows are asked for', async () => {
  for (const route of [{ view: 'dashboard', id: 'nope', weeks: 4 }, { view: 'dashboard', id: 'g4', weeks: 4 }, { view: 'sharing', id: 'g1', weeks: 4 }]) {
    const r = reader(all())
    const view = await loadTeam(route, r.get)
    assert.equal(view.view, 'list', JSON.stringify(route))
    assert.equal(view.note, 'This view is not available to you.')
    assert.deepEqual(r.asked, ['/api/organisations'])
  }
  for (const route of [{ view: 'dashboard', id: 'g3', weeks: 4 }, { view: 'sharing', id: 'g3', weeks: 4 }, { view: 'compare', weeks: 4 }]) {
    const r = reader(all())
    await loadTeam(route, r.get)
    assert.equal(r.asked.some(path => /member-views|\/members|invites/.test(path)), false)
  }
})

test('team_08 a refusal is a sentence, and a part that fails does not hide the others', async () => {
  const refused = await page({ view: 'dashboard', id: 'g1', weeks: 4 }, { ...all(), '/api/groups/g1/dashboard': new ApiError(403, 'team_role_required') })
  assert.equal(refused.view, 'dashboard')
  assert.equal(refused.error, 'Your role in this group does not allow this view.')
  assert.deepEqual(refused.tiles, [])
  const noLearning = await page({ view: 'dashboard', id: 'g1', weeks: 4 }, { ...all(), '/api/groups/g1/learning': new ApiError(404, 'Not Found') })
  assert.equal(noLearning.error, '')
  assert.equal(noLearning.tiles.length, 6)
  assert.equal(noLearning.learning, null)
  assert.equal(noLearning.learningNote, 'Could not load the learning figures.')
  const gone = await page({ view: 'sharing', id: 'g4', weeks: 4 }, { ...all(), '/api/groups/g4/consent': new ApiError(409, 'not_a_group_member') })
  assert.equal(gone.error, 'You are not a member of this group, so there is nothing to share.')
  const noMirror = await page({ view: 'sharing', id: 'g4', weeks: 4 }, { ...all(), '/api/groups/g4/consent/view': new ApiError(404, 'member_view_off') })
  assert.equal(noMirror.state, 'Not shared. Managers cannot see you individually.')
  assert.equal(noMirror.mirror.error, 'The individual view is not switched on in this version.')
  const compare = await page({ view: 'compare', weeks: 4 }, { ...all(), '/api/teams/overview': new ApiError(404, 'group_not_found') })
  assert.equal(compare.error, 'This group is not available to you any more.')
})

// ---- the page's actions ---------------------------------------------------------------------

const calls = []
const posted = []
let responses = {}
let session = () => {}
const backend = {
  auth: 'token',
  managing: false,
  urlProblem: undefined,
  url: 'http://127.0.0.1:1',
  onDidChangeSession: listener => ((session = listener), {}),
  status: async () => ({ email: 'a@b.c', online: true }),
  api: async (path, method = 'GET') => {
    calls.push([method, path])
    const value = responses[path.split('?')[0]]
    if (value instanceof Error) throw value
    return value ?? {}
  },
}
const dash = new Dashboard(backend, { onDidAnalyse: () => ({}), results: new Map(), forgetRequest() {} }, { current: undefined, list: async () => [], setCurrent: async () => undefined }, {})
dash.preload = () => Promise.resolve()
dash.resolveWebviewView({ visible: true, webview: { options: {}, html: '', cspSource: 'csp', postMessage: async message => void posted.push(message), onDidReceiveMessage: () => ({}) }, onDidChangeVisibility: () => ({}), onDidDispose: () => ({}) })
test.beforeEach(() => {
  dash.invalidateTabs()
  dash.teamRoute = { view: 'list', weeks: 4 }
  calls.length = 0
  posted.length = 0
  responses = all()
})
const shown = () => posted.findLast(m => m.type === 'data' && m.tab === 'team' && m.team)?.team

test('team_01 the Team tab loads the list', async () => {
  await dash.handle({ type: 'tab', tab: 'team' })
  assert.equal(shown().view, 'list')
  assert.deepEqual(calls, [['GET', '/api/organisations']])
})

test('team_02 opening a group, changing the period and going back', async () => {
  await dash.handle({ type: 'tab', tab: 'team' })
  await dash.handle({ type: 'teamOpen', view: 'dashboard', id: 'g1' })
  assert.equal(shown().name, 'Design')
  await dash.handle({ type: 'teamWeeks', weeks: 12 })
  assert.equal(shown().weeks, 12)
  assert.ok(calls.some(([, path]) => path === '/api/groups/g1/dashboard?weeks=12'))
  await dash.handle({ type: 'teamOpen', view: 'dashboard', id: 'g3' })
  assert.equal(shown().name, 'Support', 'never the figures of the group opened before')
  await dash.handle({ type: 'teamOpen', view: 'list' })
  assert.equal(shown().view, 'list')
  await dash.handle({ type: 'teamOpen', view: 'compare' })
  assert.equal(shown().view, 'compare')
  assert.deepEqual([...new Set(calls.map(([method]) => method))], ['GET'])
})

test('team_07 odd messages from the page are ignored', async () => {
  await dash.handle({ type: 'tab', tab: 'team' })
  calls.length = 0
  for (const message of [{ type: 'teamOpen', view: 'members', id: 'g1' }, { type: 'teamOpen', view: 'dashboard' }, { type: 'teamOpen', view: 'dashboard', id: 'g'.repeat(101) }, { type: 'teamWeeks', weeks: 40 }, { type: 'teamWeeks', weeks: '4' }]) await dash.handle(message)
  assert.deepEqual(calls, [])
})

test('team_07 signing out or in as someone else starts again from the list', async () => {
  await dash.handle({ type: 'tab', tab: 'team' })
  await dash.handle({ type: 'teamOpen', view: 'dashboard', id: 'g1' })
  dash.sessionEpoch++
  dash.syncScope()
  assert.deepEqual(dash.teamRoute, { view: 'list', weeks: 4 })
})

test('team_06 Progress shows the team goals under All tasks only', async () => {
  responses = { '/api/progress/team-goals': team.MY_GOALS, '/api/sessions': [], '/api/progress/pending': [] }
  dash.surface = 'all'
  await dash.handle({ type: 'tab', tab: 'progress' })
  const mine = () => posted.findLast(m => m.type === 'data' && m.tab === 'progress' && m.mine).mine
  assert.deepEqual(mine().teamGoals.map(g => g.title), ['Design: team goal'])
  calls.length = 0
  await dash.handle({ type: 'progressFilter', surface: 'ide' })
  assert.deepEqual(mine().teamGoals, [])
  assert.equal(calls.some(([, path]) => path === '/api/progress/team-goals'), false)
  dash.surface = 'all'
})

test('team_07 the warm-up does not read the teams', async () => {
  delete dash.preload
  await dash.preload()
  assert.equal(calls.some(([, path]) => /organisations|teams|groups/.test(path) && !path.includes('team-goals')), false)
  dash.preload = () => Promise.resolve()
})

test('the Team tab and its routes are named in the latency report, without identifiers', () => {
  startDiagnostics()
  for (const route of ['team', '/api/organisations', '/api/teams/overview?weeks=4', '/api/progress/team-goals', '/api/groups/private-group/dashboard?weeks=4', '/api/groups/private-group/learning', '/api/groups/private-group/goal', '/api/groups/private-group/consent', '/api/groups/private-group/consent/view', '/api/groups/private-group/private-part']) beginTiming(route.startsWith('/') ? 'api' : 'reload', route)()
  assert.deepEqual(diagnosticSamples().map(s => s.route), ['team', '/api/organisations', '/api/teams/overview', '/api/progress/team-goals', '/api/groups/:id/dashboard', '/api/groups/:id/learning', '/api/groups/:id/goal', '/api/groups/:id/consent', '/api/groups/:id/consent/view', 'other'])
  stopDiagnostics()
})
