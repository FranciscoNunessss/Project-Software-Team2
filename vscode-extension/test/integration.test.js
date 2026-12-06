// The extension's real code against a real AdaptAI backend (develop plus the token module) on PostgreSQL,
// in demonstration mode. Skipped unless ADAPTAI_TEST_BACKEND names a disposable backend.
const test = require('node:test')
const assert = require('node:assert/strict')
const { installVscode, secretStore } = require('./helpers')

const URL_ = process.env.ADAPTAI_TEST_BACKEND
const skip = URL_ ? false : 'set ADAPTAI_TEST_BACKEND to a disposable backend'
const config = { backendUrl: URL_ || 'http://127.0.0.1:1', confirmExternal: true, chatModel: '', coachMode: 'rewrite', improveApply: 'replace', resultView: 'preview' }
const { vscode, log, ui } = installVscode(config)
const { Backend, ApiError } = require('../dist/backend.js')
const { Analyser } = require('../dist/analyse.js')
const { ChatService } = require('../dist/chat.js')
const { ProgressReport } = require('../dist/profile.js')
const { loadTeam, teamGoals } = require('../dist/team.js')

const email = `ide-${Date.now()}@example.com`
const password = 'test-password-123'
const store = secretStore()
let backend
let analyser

// Current develop gates tokens/data behind browser-session policy acceptance.
// Exercise that public route for synthetic accounts; never bypass the gate.
async function acceptPolicy(client) {
  const state = await client.api('/api/account/privacy')
  const accepted = await client.api('/api/account/policy-acceptance', 'POST', { version: state.current_version })
  assert.equal(accepted.needs_acceptance, false)
  assert.equal(accepted.accepted_version, state.current_version)
}

const sink = () => {
  const out = { text: '', buttons: [] }
  return { out, markdown: text => void (out.text += text), progress: () => {}, button: command => void out.buttons.push(command) }
}

test('a user registers and signs in with the password: the extension keeps only a token bound to its backend', { skip }, async () => {
  backend = new Backend(store)
  await backend.load()
  const register = await backend.call({ path: '/api/auth/register', method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) }, AbortSignal.timeout(10_000))
  assert.equal(register.status, 201)
  await backend.signOut()
  const beforeAcceptance = await backend.signInWithPassword(email, password)
  assert.equal(beforeAcceptance.auth, 'cookie')
  assert.equal(beforeAcceptance.policy, true, 'fix_16: the reason is known, so the panel can say what to do')
  await acceptPolicy(backend)
  await backend.signOut()
  const result = await backend.signInWithPassword(email, password)
  assert.equal(result.auth, 'token')
  const stored = JSON.parse(store.data.get('adaptai.token'))
  assert.match(stored.token, /^adaptai_pat_/)
  assert.equal(stored.origin, URL_)
  assert.equal(store.data.has('adaptai.session'), false, 'no cookie is kept')
  const status = await backend.status()
  assert.equal(status.email, email)
  assert.equal(status.rejected, false)
  analyser = new Analyser(backend)
})

test('a wrong password and a bad token are refused with a reason, and nothing is stored', { skip }, async () => {
  const fresh = new Backend(secretStore())
  await assert.rejects(() => fresh.signInWithPassword(email, 'wrong-password-123'), error => error instanceof ApiError && error.status === 401)
  await assert.rejects(() => fresh.signInWithToken('adaptai_pat_' + 'x'.repeat(43)), error => error instanceof ApiError && error.status === 401)
  assert.equal(fresh.auth, 'none')
})

test('a token cannot manage tokens, as the backend says', { skip }, async () => {
  const error = await backend.api('/api/tokens').catch(e => e)
  assert.ok(error instanceof ApiError && error.status === 401)
})

test('Analyse (demonstration) goes through the real API and opens as a document with the real fields', { skip }, async () => {
  const result = await analyser.runForTest('Compare two API designs and recommend one, with the trade-offs.')
  assert.equal(result.analysis.mode, 'demonstration')
  assert.ok(result.analysis.recommendation.name)
  await analyser.show(result, false)
  const text = analyser.provideTextDocumentContent({ scheme: 'adaptai-analysis', path: `/${result.analysis.id}.md` })
  assert.match(text, /^# AdaptAI · /)
  assert.match(text, /Demonstration mode/)
  assert.match(text, /## Task profile/)
  global.result = result
})

test('the Prompt Coach answers, and feedback can be saved again or changed without counting the task twice', { skip }, async () => {
  const result = global.result
  await backend.api('/api/prompt-coach/settings', 'PUT', { enabled: true })
  await analyser.coach(result, 'rewrite', true)
  assert.equal(result.error, undefined, result.error)
  assert.ok(result.coach)
  const errorsBefore = log.error.length
  const outcomePath = `/api/analyses/${result.analysis.id}/outcome`
  ui.quickPick = items => items.find(item => item.outcome === 'resolved')
  await analyser.taskOutcome(result.analysis.id)
  assert.match(log.info.at(-1), /saved/)
  await analyser.taskOutcome(result.analysis.id)
  assert.match(log.info.at(-1), /saved/)
  const repeated = await backend.api(outcomePath)
  assert.equal(repeated.outcome, 'resolved')
  assert.equal(repeated.changes, 0, 'a repeated save is not a change of answer')

  ui.quickPick = items => items.find(item => item.outcome === 'resolved_with_refinement')
  await analyser.taskOutcome(result.analysis.id)
  const changed = await backend.api(outcomePath)
  assert.equal(changed.outcome, 'resolved_with_refinement')
  assert.equal(changed.changes, 1)
  const summary = await backend.api('/api/progress/outcomes')
  assert.equal(summary.tasks, 1, 'saving or changing feedback must not duplicate the task')
  assert.equal(summary.resolved, 0)
  assert.equal(summary.resolved_with_refinement, 1, 'only the latest answer counts')
  assert.equal(log.error.length, errorsBefore, 'valid feedback saves show no error')
})

test('acc_04 Apply and Dismiss are recorded by a backend that has E0b: repeated, no warning, 404 without a Coach use', { skip }, async () => {
  const id = global.result.analysis.id
  const warnings = log.warning.length
  await analyser.reportCoach(global.result, true)
  await analyser.reportCoach(global.result, false)
  await analyser.reportCoach(global.result, true)
  assert.equal(log.warning.length, warnings, 'a recorded answer shows no warning')
  assert.deepEqual(await backend.api(`/api/prompt-coach/${id}/accepted`, 'PUT', { accepted: false }), { accepted: false })
  const missing = await backend.api('/api/prompt-coach/no-such-analysis/accepted', 'PUT', { accepted: true }).catch(error => error)
  assert.ok(missing instanceof ApiError && missing.status === 404, 'an analysis without a Coach use is not found')
})

test('the chat streams a real answer, keeps the chat on the backend, lists it and renames it', { skip }, async () => {
  const chat = new ChatService(backend, analyser)
  const out = sink()
  await chat.send('Say hello in one short sentence.', out, new AbortController().signal)
  assert.ok(out.out.text.length > 0, `an answer arrived (${JSON.stringify(out.out.text)})`)
  assert.ok(chat.current)
  const listed = await chat.list()
  assert.ok(listed.some(item => item.id === chat.current))
  const transcript = await chat.transcript(chat.current)
  assert.match(transcript, /## You\n\nSay hello in one short sentence\./)
  await chat.rename(chat.current, 'Integration chat')
  assert.ok((await chat.list()).some(item => item.title === 'Integration chat'))
  const retry = sink()
  await chat.retry(retry, new AbortController().signal)
  assert.ok(retry.out.text.length > 0)
  const id = chat.current
  await chat.remove(id)
  assert.ok(!(await chat.list()).some(item => item.id === id))
})

test('/analyse inside a chat belongs to the chat session, as in the app', { skip }, async () => {
  const chat = new ChatService(backend, analyser)
  config.confirmExternal = false
  const out = sink()
  // The demo backend has no assessor, so the chat model (the demonstration) analyses.
  await chat.analyse('Plan a database migration for a small team', out, new AbortController().signal)
  assert.match(out.out.text, /^# AdaptAI · /)
  const chats = await chat.list()
  assert.ok(chats.some(item => item.id === chat.current))
  await chat.remove(chat.current)
})

test('the profile switches and deletions the page uses work on the real backend, and the report shows the real counts', { skip }, async () => {
  const settings = () => backend.api('/api/context')
  assert.equal((await settings()).save_enabled, false)
  await backend.api('/api/context', 'PUT', { save_enabled: true })
  assert.equal((await settings()).save_enabled, true)
  await backend.api('/api/prompt-coach/settings', 'PUT', { enabled: false })
  assert.equal((await backend.api('/api/prompt-coach/settings')).enabled, false)
  await backend.api('/api/prompt-coach/settings', 'PUT', { enabled: true })
  await backend.api('/api/progress/history', 'DELETE')
  const report = new ProgressReport(backend)
  await report.open()
  const text = report.provideTextDocumentContent()
  assert.match(text, /^# My progress/)
  assert.match(text, /0 sessions · 0 analyses/, 'deleting the history emptied it')
})

test('models: add a local configuration, test it, see it listed, delete it; the evaluations list answers', { skip }, async () => {
  const created = await backend.api('/api/llm-configs', 'POST', { label: 'Local LM Studio', provider: 'lmstudio', model: 'integration-model', enabled: true, is_default: false })
  assert.equal(created.provider, 'lmstudio')
  assert.equal(created.has_key, false)
  assert.ok((await backend.api('/api/llm-configs')).some(item => item.id === created.id), 'the configuration is listed')
  const evaluations = await backend.api('/api/evaluations')
  assert.ok(evaluations.models.length >= 1)
  await backend.api(`/api/llm-configs/${created.id}`, 'DELETE')
  assert.ok(!(await backend.api('/api/llm-configs')).some(item => item.id === created.id))
})

test('a revoked token is reported as rejected, and signing out forgets it', { skip }, async () => {
  const login = await fetch(`${URL_}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) })
  const cookie = login.headers.getSetCookie().map(line => line.split(';')[0]).join('; ')
  const tokens = await (await fetch(`${URL_}/api/tokens`, { headers: { cookie } })).json()
  assert.ok(tokens.length >= 1)
  for (const token of tokens) await fetch(`${URL_}/api/tokens/${token.id}`, { method: 'DELETE', headers: { cookie } })
  const status = await backend.status()
  assert.equal(status.online, true)
  assert.equal(status.rejected, true)
  await backend.signOut()
  assert.equal(backend.auth, 'none')
  assert.equal(store.data.has('adaptai.token'), false)
})

test('registering from the extension signs in, and a password session manages tokens (create, list, revoke)', { skip }, async () => {
  const other = new Backend(secretStore())
  await other.load()
  const mail = `reg-${Date.now()}@example.com`
  const made = await other.register(mail, 'registered-password-1')
  assert.equal(made.auth, 'cookie', 'registration needs browser-session policy acceptance before issuing a token')
  assert.equal(made.policy, true)
  await acceptPolicy(other)
  await other.signOut()
  assert.equal((await other.signInWithPassword(mail, 'registered-password-1')).auth, 'token')
  assert.equal(other.managing, false)
  await assert.rejects(() => other.tokenApi('/api/tokens'), error => error instanceof ApiError && error.status === 401)
  await other.startManaging(mail, 'registered-password-1')
  assert.equal(other.managing, true)
  const created = await other.tokenApi('/api/tokens', 'POST', { name: 'second', expires_in_days: 30 })
  assert.match(created.token, /^adaptai_pat_/)
  const list = await other.tokenApi('/api/tokens')
  assert.ok(list.length >= 2)
  await other.tokenApi(`/api/tokens/${created.id}`, 'DELETE')
  assert.ok((await other.tokenApi('/api/tokens')).find(item => item.id === created.id).revoked)
  await assert.rejects(() => other.tokenApi('/api/chats'), error => error instanceof ApiError && error.status === 0)
  await other.signOut()
  assert.equal(other.managing, false)
})

// Team Scope: the set-up is done with browser sessions, as the web app does it; the extension only reads.
test('team_07 the Team tab reads a real group with a token, and the token changes nothing', { skip }, async () => {
  const browser = async address => {
    let cookie = ''
    const send = async (path, method = 'GET', body) => {
      const answer = await fetch(URL_ + path, { method, headers: { 'content-type': 'application/json', cookie }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(10_000) })
      const set = answer.headers.getSetCookie().map(item => item.split(';')[0])
      if (set.length) cookie = set.join('; ')
      assert.ok(answer.ok, `${method} ${path}: ${answer.status}`)
      return answer.status === 204 ? undefined : answer.json()
    }
    await send('/api/auth/register', 'POST', { email: address, password })
    const state = await send('/api/account/privacy')
    const accepted = await send('/api/account/policy-acceptance', 'POST', { version: state.current_version })
    assert.equal(accepted.needs_acceptance, false)
    return send
  }
  const boss = await browser(`team-boss-${Date.now()}@example.com`)
  const memberEmail = `team-member-${Date.now()}@example.com`
  const member = await browser(memberEmail)
  const organisation = await boss('/api/organisations', 'POST', { name: 'IDE integration' })
  const group = await boss(`/api/organisations/${organisation.id}/groups`, 'POST', { name: 'Readers' })
  const second = await boss(`/api/organisations/${organisation.id}/groups`, 'POST', { name: 'Writers' })
  const invite = await boss(`/api/groups/${group.id}/invites`, 'POST', { role: 'member' })
  await member('/api/invites/accept', 'POST', { token: invite.token })
  await boss(`/api/groups/${group.id}/goal`, 'PUT', { code: 'follow_recommendation' })

  const asExtension = async address => {
    const client = new Backend(secretStore())
    await client.load()
    await client.signInWithPassword(address, password)
    assert.equal(client.auth, 'token')
    return client
  }
  const managerEmail = (await boss('/api/auth/me')).email
  const manager = await asExtension(managerEmail)
  const get = client => path => client.api(path)
  const list = await loadTeam({ view: 'list', weeks: 4 }, get(manager))
  assert.deepEqual(list.organisations.map(o => [o.name, o.tag]), [['IDE integration', 'Admin']])
  assert.deepEqual(list.organisations[0].groups.map(g => [g.name, g.dashboard, g.sharing]), [['Readers', true, false], ['Writers', true, false]])
  assert.equal(list.compare, true)
  const page = await loadTeam({ view: 'dashboard', id: group.id, weeks: 4 }, get(manager))
  assert.equal(page.error, '')
  assert.match(page.notEnough, /Not enough members yet/)
  assert.equal(page.learningNote, '')
  assert.equal(page.learning.goal.text, 'Use the recommended model in 3 tasks')
  const compare = await loadTeam({ view: 'compare', weeks: 4 }, get(manager))
  assert.equal(compare.error, '')
  assert.deepEqual(compare.groups.map(g => g.name).sort(), ['Readers', 'Writers'])

  const reader = await asExtension(memberEmail)
  const own = await loadTeam({ view: 'sharing', id: group.id, weeks: 4 }, get(reader))
  assert.equal(own.error, '')
  if (own.off) assert.equal(own.mirror, null)
  else {
    assert.equal(own.state, 'Not shared. Managers cannot see you individually.')
    assert.equal(own.mirror.error, '')
    assert.match(own.mirror.summary, /^0 counted tasks/)
  }
  assert.equal((await loadTeam({ view: 'dashboard', id: group.id, weeks: 4 }, get(reader))).view, 'list')
  assert.deepEqual(teamGoals(await reader.api('/api/progress/team-goals')).map(g => [g.title, g.text]), [['Readers: team goal', 'Use the recommended model in 3 tasks']])

  // Writes need the browser session: the token the extension keeps is refused.
  for (const [client, path, method, body] of [
    [manager, '/api/organisations', 'POST', { name: 'x' }],
    [manager, `/api/groups/${second.id}/invites`, 'POST', { role: 'member' }],
    [manager, `/api/groups/${group.id}/goal`, 'PUT', { code: 'one_model_per_chat' }],
    [manager, `/api/groups/${group.id}/member-views`, 'GET'],
    [reader, `/api/groups/${group.id}/consent`, 'PUT', { consented: true }],
  ]) {
    const error = await client.api(path, method, body).catch(e => e)
    assert.ok(error instanceof ApiError && error.status === 401, `${method} ${path}`)
  }
})

