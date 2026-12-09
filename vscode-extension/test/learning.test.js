// My progress in the IDE (release plan L18). Requirements PRG-01 to PRG-05 of docs/vscode-extension.md.
const test = require('node:test')
const assert = require('node:assert/strict')
const { installVscode, fixture } = require('./helpers')

const config = { backendUrl: 'http://127.0.0.1:1', webAppUrl: '' }
const { vscode } = installVscode(config)
const { learningView } = require('../dist/learning.js')
const { qualityView } = require('../dist/format.js')
const { Dashboard } = require('../dist/dashboard.js')
const { ApiError } = require('../dist/backend.js')

const dimension = (level, tasks = 6) => ({ level, level_raw: level, tasks, confidence: 'medium', confidence_reasons: ['few_tasks'] })
const INDICATORS = {
  tasks: 8,
  assessed_tasks: 8,
  overall_level: 3,
  dimensions: { objective: dimension(4), context: dimension(2), constraints: dimension(3), risks: dimension(null, 0), ambiguity: dimension(1), success_criteria: dimension(2), audience_format: dimension(3) },
  patterns: [
    { code: 'good_model_choice', kind: 'positive', hits: 4, window: 5, dimension: null, level_from: null, level_to: null, caveat: null },
    { code: 'missing_dimension', kind: 'improve', hits: 3, window: 5, dimension: 'success_criteria', level_from: null, level_to: null, caveat: null },
  ],
  range: { last: null, days: null },
  feedback: { answered: 4, solved: 3 },
  previous: { tasks: 5, overall_level: 2, dimensions: { objective: 4, context: 3 } },
}
const GOAL = { week: '2026-W49', goal: { code: 'state_success_criteria', target: 3, progress: 1, met: false, chosen: false }, alternatives: [] }
const INBOX = { pending: [{ analysis_id: 'a1', title: 'Parse the log', created_at: '2026-11-29T10:00:00Z', outcome: null }], pending_count: 1 }

test('prg_01 three numbers, the radar with its table, the weekly goal and the latest pattern, in the web words', () => {
  const view = learningView('all', INDICATORS, GOAL, INBOX)
  assert.deepEqual(view.numbers.map(n => [n.label, n.value]), [
    ['Estimated savings', 'Not measured yet'],
    ['Tasks solved', '3 of 4'],
    ['Level', 'Proficient ↑'],
  ])
  assert.match(view.numbers[1].sub, /3 of 4 tasks with feedback/)
  assert.deepEqual(view.axes.map(a => [a.name, a.level, a.word]), [
    ['Objective', 4, 'Expert →'],
    ['Context you gave', 2, 'Developing ↓'],
    ['Constraints', 3, 'Proficient'],
    ['Risks', 0, '—'],
    ['Open points', 1, 'Starting'],
    ['Success criteria', 2, 'Developing'],
    ['Audience and format', 3, 'Proficient'],
  ])
  assert.equal(view.axes[3].basis, 'Not needed yet')
  assert.equal(view.axes[0].confidence, 'medium (few tasks)')
  assert.deepEqual(view.goal, { text: 'Say how you will judge the answer in 3 tasks', suggested: true, progress: 1, target: 3, line: '1 of 3 this week' })
  // The latest thing to work on comes before what goes well.
  assert.equal(view.pattern, 'You left out success criteria in 3 of your last 5 tasks where it mattered.')
})

test('prg_01 before five assessed tasks there is no radar and no invented number', () => {
  const few = { ...INDICATORS, tasks: 2, assessed_tasks: 2, overall_level: null, patterns: [], feedback: { answered: 0, solved: 0 }, previous: null }
  const view = learningView('all', few, GOAL, INBOX)
  assert.equal(view.axes, null)
  assert.match(view.radarNote, /After 5 analysed tasks.*You have 2 of 5/)
  assert.deepEqual(view.numbers.map(n => n.value), ['Not measured yet', '—', '—'])
  assert.equal(view.pattern, null)
  const unassessed = learningView('all', { ...INDICATORS, assessed_tasks: 0 }, GOAL, INBOX)
  assert.equal(unassessed.axes, null)
  assert.match(unassessed.radarNote, /not assessed yet/)
})

test('prg_01 a server without the learning views says so and shows no numbers', () => {
  for (const missing of [undefined, {}]) {
    const view = learningView('all', missing, undefined, undefined)
    assert.match(view.note, /not available from this server/)
    assert.equal(view.available, false)
    assert.equal(view.numbers, null)
    assert.equal(view.goal, null)
    assert.deepEqual(view.pending, [])
  }
})

test('prg_02 IDE tasks are shown only when the backend says it filtered them', () => {
  const unfiltered = learningView('ide', INDICATORS, GOAL, INBOX)
  assert.match(unfiltered.note, /cannot filter IDE tasks yet/)
  for (const key of ['numbers', 'axes', 'pattern', 'goal']) assert.equal(unfiltered[key], null, key)
  assert.equal(unfiltered.radarNote, '')
  assert.equal(unfiltered.pending.length, 1, 'the tasks waiting for feedback are a to-do list, not a figure')
  const filtered = learningView('ide', { ...INDICATORS, range: { last: null, days: null, surface: 'ide' } }, GOAL, INBOX)
  assert.equal(filtered.note, '')
  assert.equal(filtered.numbers[2].value, 'Proficient ↑')
  assert.equal(filtered.goal, null, 'the weekly goal counts all tasks, so it is not shown as an IDE figure')
})

// ---- the page's actions ---------------------------------------------------------------------

const calls = []
const posted = []
const answers = []
let responses = {}
const backend = {
  auth: 'token',
  managing: false,
  urlProblem: undefined,
  url: 'http://127.0.0.1:1',
  onDidChangeSession: () => ({}),
  status: async () => ({ email: 'a@b.c', online: true }),
  api: async (path, method = 'GET', body) => {
    calls.push([method, path, body])
    const key = `${method} ${path.split('?')[0]}`
    const value = key in responses ? responses[key] : {}
    if (value instanceof Error) throw value
    return value
  },
}
const analyser = { onDidAnalyse: () => ({}), results: new Map(), forgetRequest() {}, show: async () => {} }
const chat = { current: undefined, list: async () => [], setCurrent: async () => undefined }
const dash = new Dashboard(backend, analyser, chat, { open: async () => {} })
let changed = 0
dash.onLearningChange = () => changed++
const view = {
  visible: true,
  webview: {
    options: {},
    html: '',
    cspSource: 'csp',
    postMessage: async message => {
      posted.push(message)
      if (message.type === 'dialog') setTimeout(() => void dash.handle({ type: 'dialogResult', id: message.id, values: answers.shift() }), 0)
    },
    onDidReceiveMessage: () => ({}),
  },
  onDidChangeVisibility: () => ({}),
  onDidDispose: () => ({}),
}
dash.preload = () => Promise.resolve()
dash.resolveWebviewView(view)
test.beforeEach(() => {
  dash.invalidateTabs()
  calls.length = 0
  posted.length = 0
  answers.length = 0
  changed = 0
  responses = { 'GET /api/sessions': [], 'GET /api/progress/pending': [], 'GET /api/progress/activity': [], 'GET /api/progress/indicators': INDICATORS, 'GET /api/progress/goal': GOAL, 'GET /api/progress/feedback': INBOX }
})
const progressData = () => posted.findLast(m => m.type === 'data' && m.tab === 'progress' && m.mine)

test('prg_02 the filter asks the backend for IDE tasks and back to all tasks', async () => {
  await dash.handle({ type: 'tab', tab: 'progress' })
  assert.ok(calls.some(c => c[1] === '/api/progress/indicators'))
  assert.equal(progressData().mine.surface, 'all')
  calls.length = 0
  await dash.handle({ type: 'progressFilter', surface: 'ide' })
  assert.ok(calls.some(c => c[1] === '/api/progress/indicators?surface=ide'))
  assert.match(progressData().mine.note, /cannot filter IDE tasks yet/)
  await dash.handle({ type: 'progressFilter', surface: 'everything' })
  assert.equal(progressData().mine.surface, 'ide', 'an unknown filter changes nothing')
  await dash.handle({ type: 'progressFilter', surface: 'all' })
  assert.equal(progressData().mine.surface, 'all')
})

test('prg_03 a task without feedback is answered from the tab, only with known answers and listed tasks', async () => {
  await dash.handle({ type: 'tab', tab: 'progress' })
  assert.deepEqual(progressData().mine.pending.map(p => [p.id, p.title]), [['a1', 'Parse the log']])
  calls.length = 0
  for (const bad of [{ id: 'other', outcome: 'resolved' }, { id: 'a1', outcome: 'great' }, { id: 'a1' }]) await dash.handle({ type: 'feedback', ...bad })
  assert.equal(calls.filter(c => c[0] === 'PUT').length, 0)
  await dash.handle({ type: 'feedback', id: 'a1', outcome: 'not_resolved', reason: 'description' })
  assert.deepEqual(calls.find(c => c[0] === 'PUT'), ['PUT', '/api/analyses/a1/outcome', { outcome: 'not_resolved', reason: 'description' }])
  assert.equal(changed, 1, 'the status bar is told')
})

test('prg_03 a reason goes only with "not solved" and only from the fixed list', async () => {
  await dash.handle({ type: 'tab', tab: 'progress' })
  calls.length = 0
  await dash.handle({ type: 'feedback', id: 'a1', outcome: 'resolved', reason: 'quality' })
  assert.deepEqual(calls.find(c => c[0] === 'PUT')[2], { outcome: 'resolved', reason: undefined })
  await dash.handle({ type: 'tab', tab: 'progress' })
  calls.length = 0
  await dash.handle({ type: 'feedback', id: 'a1', outcome: 'not_resolved', reason: 'free text' })
  assert.deepEqual(calls.find(c => c[0] === 'PUT')[2], { outcome: 'not_resolved', reason: undefined })
})

test('prg_04 the link opens the web app, and says what to set when there is no address', async () => {
  vscode.env.opened.length = 0
  await dash.handle({ type: 'openWeb' })
  assert.deepEqual(vscode.env.opened, [])
  assert.match(posted.findLast(m => m.type === 'toast').text, /adaptai\.webAppUrl/)
  config.webAppUrl = 'javascript:alert(1)'
  await dash.handle({ type: 'openWeb' })
  assert.deepEqual(vscode.env.opened, [])
  config.webAppUrl = 'https://adaptai.example'
  await dash.handle({ type: 'openWeb' })
  config.webAppUrl = 'http://localhost:5173'
  await dash.handle({ type: 'openWeb' })
  assert.deepEqual(vscode.env.opened, ['https://adaptai.example', 'http://localhost:5173'])
})

test('prg_03 a list of tasks that cannot be read is not shown as empty', async () => {
  for (const [status, words] of [[500, /could not be loaded/], [404, /not available from this server/]]) {
    dash.invalidateTabs()
    responses['GET /api/progress/feedback'] = new ApiError(status, 'x')
    await dash.handle({ type: 'tab', tab: 'progress' })
    const { mine } = progressData()
    assert.match(mine.pendingNote, words, String(status))
    assert.equal(mine.pendingCount, null, 'no count is made up')
    assert.equal(mine.numbers.length, 3, 'the other figures stay')
  }
  dash.invalidateTabs()
  responses['GET /api/progress/feedback'] = { pending: [], pending_count: 0 }
  await dash.handle({ type: 'tab', tab: 'progress' })
  assert.deepEqual([progressData().mine.pendingNote, progressData().mine.pendingCount], ['', 0])
})

test('prg_03 figures that fail to load are not said to be missing from the server', async () => {
  for (const [status, words] of [[500, /could not be loaded/], [404, /not available from this server/]]) {
    dash.invalidateTabs()
    responses['GET /api/progress/indicators'] = new ApiError(status, 'x')
    await dash.handle({ type: 'tab', tab: 'progress' })
    assert.match(progressData().mine.note, words, String(status))
    assert.equal(progressData().mine.numbers, null)
  }
})

// ---- disputes (PRG-05) ----------------------------------------------------------------------

const TASK = 'Write a parser for the log file. It must not change the public API. Check it with the sample file.'
const quality = scores => Object.fromEntries(Object.entries({ objective: 2, context: 0, constraints: 1, risks: null, ambiguity: 1, success_criteria: 0, audience_format: 2, ...scores }).map(([name, score]) => [name, { score, reason: 'why' }]))
function analysed(overrides = {}) {
  const base = fixture({ provider: 'groq', mode: 'semantic' })
  base.profile.request_quality = quality()
  base.request_quality_summary = { clear: 2, applicable: 6, codes: {}, ceilings: { constraints: 1 } }
  return { ...base, ...overrides }
}
const result = (analysis, task = TASK) => ({ task, analysis, truncated: false, at: 'now', source: 'typed text', coachAvailable: true })
const rows = (analysis, extra) => Object.fromEntries(qualityView(analysis, extra).rows.map(row => [row.key, row]))

test('prg_05 a Missing or Partial part below its ceiling can be disputed while the request is here', () => {
  const found = rows(analysed(), { task: TASK })
  assert.deepEqual(Object.keys(found).filter(key => found[key].dispute), ['context', 'ambiguity', 'success_criteria'])
  assert.match(found.constraints.note, /too short to be clear/)
  const gone = rows(analysed(), { task: '' })
  assert.deepEqual(Object.values(gone).filter(row => row.dispute), [])
  const marks = rows(analysed({ request_quality_summary: { clear: 0, applicable: 6, ceilings: { objective: 1, context: 1 } }, profile: { ...analysed().profile, request_quality: quality({ objective: 1 }) } }), { task: TASK })
  assert.match(marks.objective.note, /asks for a score/)
})

test('prg_05 the passage goes to the backend after consent, and the outcome is shown', async () => {
  analyser.results.set('a1', result(analysed()))
  responses['POST /api/analyses/a1/quality-dispute'] = { dimension: 'success_criteria', accepted: true, score_before: 0, score_after: 1, code: 'x' }
  answers.push({ passage: 'Check it with the sample file.' }, {})
  await dash.handle({ type: 'dispute', id: 'a1', dimension: 'success_criteria' })
  const dialogs = posted.filter(m => m.type === 'dialog')
  assert.match(dialogs[0].fields[0].label, /Copy here the part of your message that covers this/)
  assert.match(dialogs[1].text, /groq/i)
  assert.deepEqual(calls.find(c => c[0] === 'POST'), ['POST', '/api/analyses/a1/quality-dispute', { dimension: 'success_criteria', task: TASK, passage: 'Check it with the sample file.', allow_external: true }])
  const row = rows(analyser.results.get('a1').analysis, { task: TASK, disputes: analyser.results.get('a1').disputes }).success_criteria
  assert.equal(row.word, 'Partial')
  assert.equal(row.note, 'Dispute accepted: now partial.')
  assert.equal(row.dispute, false)
  assert.equal(changed, 1)
})

test('prg_05 a passage of several lines is found in a file with Windows line endings', async () => {
  const task = 'Write a parser (v2) for the log.\r\nCheck it with the sample file.\r\nThen stop.'
  analyser.results.set('a5', result(analysed({ provider: 'lmstudio' }), task))
  responses['POST /api/analyses/a5/quality-dispute'] = { dimension: 'context', accepted: false, score_before: 0, score_after: 0, code: 'x' }
  // The page's text box ends its lines with \n.
  answers.push({ passage: 'Write a parser (v2) for the log.\nCheck it with the sample file.' })
  await dash.handle({ type: 'dispute', id: 'a5', dimension: 'context' })
  const sent = calls.find(c => c[0] === 'POST')?.[2]
  assert.equal(sent?.passage, 'Write a parser (v2) for the log.\r\nCheck it with the sample file.')
  assert.equal(sent.task, task, 'the request goes unchanged: the backend compares it with what it analysed')
})

test('prg_05 a local model needs no consent; a refused dispute says so', async () => {
  analyser.results.set('a2', result(analysed({ id: 'a2', provider: 'lmstudio' })))
  responses['POST /api/analyses/a2/quality-dispute'] = { dimension: 'context', accepted: false, score_before: 0, score_after: 0, code: 'x' }
  answers.push({ passage: 'log file' })
  await dash.handle({ type: 'dispute', id: 'a2', dimension: 'context' })
  assert.equal(posted.filter(m => m.type === 'dialog').length, 1)
  assert.equal(calls.find(c => c[0] === 'POST')[2].allow_external, false)
  assert.match(rows(analyser.results.get('a2').analysis, { task: TASK, disputes: analyser.results.get('a2').disputes }).context.note, /not accepted/)
})

test('prg_05 nothing is sent without consent, with a passage that is not in the request, or for a part that cannot be disputed', async () => {
  analyser.results.set('a3', result(analysed({ id: 'a3' })))
  answers.push({ passage: 'log file' }, undefined)
  await dash.handle({ type: 'dispute', id: 'a3', dimension: 'context' })
  answers.push({ passage: 'something I never wrote' })
  await dash.handle({ type: 'dispute', id: 'a3', dimension: 'context' })
  assert.match(posted.findLast(m => m.type === 'toast').text, /not in the request/)
  answers.push({ passage: 'lo' })
  await dash.handle({ type: 'dispute', id: 'a3', dimension: 'context' })
  for (const dimension of ['objective', 'constraints', 'risks', 'nonsense']) await dash.handle({ type: 'dispute', id: 'a3', dimension })
  await dash.handle({ type: 'dispute', id: 'unknown', dimension: 'context' })
  assert.equal(calls.filter(c => c[0] === 'POST').length, 0)
})

test('prg_05 the backend refusals are said in words', async () => {
  analyser.results.set('a4', result(analysed({ id: 'a4', provider: 'lmstudio' })))
  responses['POST /api/analyses/a4/quality-dispute'] = new ApiError(429, 'dispute_limit_reached')
  answers.push({ passage: 'log file' })
  await dash.handle({ type: 'dispute', id: 'a4', dimension: 'context' })
  assert.match(posted.findLast(m => m.type === 'toast').text, /limit of disputes for today/)
  assert.equal(analyser.results.get('a4').disputes, undefined)
})

test('prg_06 a saving is written only when the server measured it, and a rate only from 5 tasks', () => {
  const numbers = (savings, feedback = INDICATORS.feedback) =>
    learningView('all', { ...INDICATORS, feedback }, GOAL, INBOX, {}, savings).numbers
  assert.equal(numbers(undefined)[0].value, 'Not measured yet')
  assert.equal(numbers({ status: 'off' })[0].value, 'Not measured yet')
  assert.match(numbers({ status: 'incomplete', unpriced: 1, calls: 6 })[0].sub, /1 of 6 calls/)
  const measured = numbers({ status: 'measured', calls: 6, ratio_percent: 12.5, cost_usd: 0.01, top_cost_usd: 0.08, reference_model: 'top', prices_observed_on: '2026-11-06' })[0]
  assert.equal(measured.value, '87.5%')
  assert.match(measured.sub, /catalogue prices of 2026-11-06, not what you paid/)
  assert.equal(numbers({ status: 'measured', calls: 6, ratio_percent: 110, cost_usd: 1, top_cost_usd: 0.9 })[0].value, 'None: 10% dearer')
  assert.equal(numbers(undefined, { answered: 5, solved: 4 })[1].value, '80%')
})
