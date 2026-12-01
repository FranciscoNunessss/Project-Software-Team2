// What must not survive a change of account, backend or session (FIX-07 to FIX-10): the password session
// of the tokens, the chat in use, the earlier analysis a request names and the analysis the panel shows.
const test = require('node:test')
const assert = require('node:assert/strict')
const { installVscode, secretStore, stub, json, TOKEN, fixture, OPTIONS } = require('./helpers')

const config = { backendUrl: 'http://127.0.0.1:1', confirmExternal: true, chatModel: '', coachMode: 'rewrite', resultView: 'preview' }
const { vscode, log, ui } = installVscode(config)
vscode.extensions = { getExtension: () => ({ packageJSON: { contributes: { commands: [], keybindings: [] } } }) }
const { Backend } = require('../dist/backend.js')
const { Analyser } = require('../dist/analyse.js')
const { ChatService } = require('../dist/chat.js')
const { Dashboard } = require('../dist/dashboard.js')

const OTHER_TOKEN = 'adaptai_pat_' + 'm'.repeat(43)
const sink = () => {
  const out = { text: '' }
  return { out, markdown: text => void (out.text += text), progress: () => {}, button: () => {} }
}
const live = () => new AbortController().signal

/**
 * A backend that keeps the rules of the real one: sessions and chats belong to an account (the token),
 * an earlier analysis must be of the same session, and a message's analysis of the same chat.
 */
async function backendStub(mode = {}) {
  const chats = new Map() // chat id -> account
  const sessions = new Map() // session id -> account
  const analyses = new Map() // analysis id -> session id
  const messages = []
  let count = 0
  const server = await stub((request, response, body) => {
    const send = (data, status = 200) => json(response, data, status)
    const refuse = (status, detail) => send({ detail }, status)
    const account = request.headers.authorization ?? ''
    const sent = body ? JSON.parse(body) : {}
    const path = request.url.split('?')[0]
    if (path === '/api/auth/me') return send({ email: account.endsWith('m') ? 'b@example.invalid' : 'a@example.invalid' })
    if (path === '/api/llm-options') return send(OPTIONS)
    if (path === '/api/features') return send({ prompt_coach: true, chat: true })
    if (path === '/api/prompt-coach/settings') return send({ enabled: !mode.coachOff })
    const drop = session => {
      chats.delete(session)
      sessions.delete(session)
      for (const [id, of] of analyses) if (of === session) analyses.delete(id)
    }
    if (path === '/api/prompt-coach') {
      const answer = () => {
        if (!analyses.has(sent.analysis_id)) return refuse(404, 'analysis_not_found')
        if (mode.coachFails) return refuse(502, 'provider_unavailable')
        return send({ status: 'ok', fallback: false, dropped: 0, open_questions: [], rewrite: 'A better text.', suggestions: [] })
      }
      if (mode.holdCoach) return void (mode.release = answer)
      return answer()
    }
    if (path === '/api/progress/history' && request.method === 'DELETE') {
      for (const [id, owner] of sessions) if (owner === account) drop(id)
      return send({ status: 'deleted' })
    }
    const removed = path.match(/^\/api\/chats\/([^/]+)$/)
    if (removed && request.method === 'DELETE') {
      drop(removed[1])
      response.writeHead(204)
      return response.end()
    }
    if (path === '/api/chats' && request.method === 'POST') {
      const id = `chat-${++count}`
      chats.set(id, account)
      sessions.set(id, account)
      const created = () => send({ id, title: 'New chat', message_count: 0, messages: [] }, 201)
      if (mode.holdChat) return void (mode.release = created)
      return created()
    }
    const detail = path.match(/^\/api\/chats\/([^/]+)$/)
    if (detail) {
      if (mode.holdCheck) return mode.holdCheck(() => refuse(404, 'chat_not_found'))
      if (mode.chatCheck) return refuse(mode.chatCheck, 'unavailable')
      return chats.get(detail[1]) === account ? send({ id: detail[1], title: 'Chat', message_count: 0, messages: [] }) : refuse(404, 'chat_not_found')
    }
    const message = path.match(/^\/api\/chats\/([^/]+)\/messages$/)
    if (message) {
      if (chats.get(message[1]) !== account) return refuse(404, 'chat_not_found')
      if (sent.analysis_id && analyses.get(sent.analysis_id) !== message[1]) return refuse(404, 'analysis_not_found')
      messages.push({ chat: message[1], ...sent })
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      return response.end('event: done\ndata: {"chat":"ok"}\n\n')
    }
    if (path === '/api/analyze') {
      const answer = () => {
        if (mode.analyseFails) return refuse(502, 'provider_unavailable')
        const session = sent.session_id ?? `own-${++count}`
        if (sent.session_id && sessions.get(session) !== account) return refuse(404, 'session_not_found')
        if (sent.previous_analysis_id && analyses.get(sent.previous_analysis_id) !== session) return refuse(422, 'previous_analysis_other_session')
        sessions.set(session, account)
        const id = `a-${++count}`
        analyses.set(id, session)
        return send(fixture({ id, session_id: session }))
      }
      if (mode.hold) return void (mode.release = answer)
      return answer()
    }
    return refuse(404, 'not_found')
  })
  const analysed = () => server.hits.filter(hit => hit.url === '/api/analyze').map(hit => JSON.parse(hit.body))
  const coached = () => server.hits.filter(hit => hit.url === '/api/prompt-coach').map(hit => JSON.parse(hit.body).analysis_id)
  return { server, chats, messages, analyses, analysed, coached }
}

async function setup(mode = {}, memento) {
  config.chatModel = 'server:lmstudio'
  config.coachMode = 'rewrite'
  ui.warning = (_m, _o, buttons) => buttons[0]
  ui.info = () => undefined
  ui.quickPick = items => items[0]
  for (const key of Object.keys(log)) log[key].length = 0
  const stubbed = await backendStub(mode)
  config.backendUrl = stubbed.server.url
  const backend = new Backend(secretStore({ 'adaptai.token': JSON.stringify({ origin: stubbed.server.url, token: TOKEN }) }))
  await backend.load()
  const analyser = new Analyser(backend)
  const chat = new ChatService(backend, analyser, memento)
  return { ...stubbed, backend, analyser, chat }
}

/** The panel over the same objects, as the extension builds it, without a view. */
async function panel(parts) {
  const dash = new Dashboard(parts.backend, parts.analyser, parts.chat, { open: async () => {} })
  await dash.reload() // the panel knows which account it shows
  return dash
}

const memo = initial => {
  const data = new Map(Object.entries(initial))
  return { data, get: key => data.get(key), update: async (key, value) => void data.set(key, value) }
}

// ---- FIX-07 -------------------------------------------------------------------------------------

/** A backend that gives a password session, and records the cookie of every request. */
async function passwordBackend(name, login) {
  const server = await stub((request, response) => {
    if (request.url === '/api/auth/login') {
      const answer = () => json(response, { email: `${name}@example.invalid` }, 200, { 'set-cookie': `session=synthetic-${name}; HttpOnly` })
      return login ? login(answer) : answer()
    }
    json(response, request.url === '/api/auth/me' ? { email: `${name}@example.invalid` } : [])
  })
  return server
}

test('fix_07 the password session of one backend is never sent to another', async () => {
  const a = await passwordBackend('a')
  const b = await passwordBackend('b')
  try {
    config.backendUrl = a.url
    const backend = new Backend(secretStore())
    await backend.load()
    await backend.signInWithToken(TOKEN)
    await backend.startManaging('a@example.invalid', 'synthetic-password')
    assert.equal(backend.managing, true)
    config.backendUrl = b.url
    await backend.signInWithToken(OTHER_TOKEN) // without signing out first
    assert.equal(backend.managing, false)
    await assert.rejects(() => backend.tokenApi('/api/tokens'), error => error.status === 401)
    assert.deepEqual(b.hits.filter(hit => hit.headers.cookie), [], 'the other backend received the session')
  } finally {
    await a.close()
    await b.close()
  }
})

test('fix_07 signing in again on the same backend ends the password session', async () => {
  const a = await passwordBackend('a')
  try {
    config.backendUrl = a.url
    const backend = new Backend(secretStore())
    await backend.load()
    await backend.signInWithToken(TOKEN)
    await backend.startManaging('a@example.invalid', 'synthetic-password')
    await backend.signInWithToken(OTHER_TOKEN)
    assert.equal(backend.managing, false)
  } finally {
    await a.close()
  }
})

test('fix_07 a password confirmed while the sign-in changed opens nothing', async () => {
  let release
  let asked
  const waiting = new Promise(resolve => (asked = resolve))
  const a = await passwordBackend('a', answer => {
    release = answer
    asked()
  })
  try {
    config.backendUrl = a.url
    const backend = new Backend(secretStore())
    await backend.load()
    await backend.signInWithToken(TOKEN)
    const confirming = backend.startManaging('a@example.invalid', 'synthetic-password')
    await waiting
    await backend.signInWithToken(OTHER_TOKEN)
    release()
    await assert.rejects(confirming, /sign-in changed/)
    assert.equal(backend.managing, false)
  } finally {
    await a.close()
  }
})

// ---- FIX-08 -------------------------------------------------------------------------------------

/** An earlier session of the same account, picked with "Continue this session". */
async function continueAnother(analyser) {
  const past = await analyser.analyseText('Summarise the notes of last week', { quiet: true })
  analyser.continueFrom = { sessionId: past.analysis.session_id, previousId: past.analysis.id, title: 'Past' }
}

test("fix_08 after Stop continuing, the next analyses go through and keep to the chat's session", async () => {
  const { server, analyser, chat, analysed } = await setup()
  try {
    const first = await chat.analyseForPage('Plan the release of a small tool')
    await continueAnother(analyser)
    assert.ok(await chat.analyseForPage('Add the open questions to that summary'))
    analyser.continueFrom = undefined
    assert.ok(await chat.analyseForPage('Compare two database designs'), analyser.lastError)
    assert.equal(analysed().at(-1).session_id, chat.current)
    assert.equal(analysed().at(-1).previous_analysis_id, first.analysis.id, "the chat's own earlier analysis")
    const out = sink()
    await chat.analyse('Explain this error message', out, live())
    assert.doesNotMatch(out.out.text, /No analysis was made/)
  } finally {
    await server.close()
  }
})

test('fix_08 a message carries an analysis only of its own chat', async () => {
  const { server, analyser, chat, messages } = await setup()
  try {
    await chat.send('Hello', sink(), live())
    await continueAnother(analyser)
    await chat.analyseForPage('Add the open questions to that summary')
    await chat.send('Add the open questions to that summary', sink(), live())
    assert.equal(chat.outcome, 'ok')
    assert.equal(messages.at(-1).analysis_id, undefined)
    analyser.continueFrom = undefined
    const own = await chat.analyseForPage('Compare two database designs')
    await chat.send('Compare two database designs', sink(), live())
    assert.equal(messages.at(-1).analysis_id, own.analysis.id)
  } finally {
    await server.close()
  }
})

// ---- FIX-09 -------------------------------------------------------------------------------------

test('fix_09 after a change of account the chat starts a new conversation', async () => {
  const parts = await setup()
  const { server, backend, analyser, chat } = parts
  try {
    await panel(parts)
    await chat.analyseForPage('Plan the release of a small tool')
    const first = chat.current
    await backend.signOut()
    await backend.signInWithToken(OTHER_TOKEN)
    assert.equal(chat.current, undefined)
    assert.ok(await chat.analyseForPage('Draft an email to the team'), analyser.lastError)
    assert.notEqual(chat.current, first)
    await chat.send('Say hello', sink(), live())
    assert.equal(chat.outcome, 'ok')
  } finally {
    await server.close()
  }
})

test('fix_09 a change of backend address starts a new conversation', async () => {
  const parts = await setup()
  const { server, chat } = parts
  try {
    const dash = await panel(parts)
    await chat.analyseForPage('Plan the release of a small tool')
    config.backendUrl = 'http://127.0.0.1:1'
    await dash.reload()
    assert.equal(chat.current, undefined)
  } finally {
    await server.close()
  }
})

test('fix_09 Retry forgets the request of the earlier account', async () => {
  const parts = await setup()
  const { server, backend, analyser, chat, analysed } = parts
  try {
    await panel(parts)
    await chat.analyseForPage('Plan the release of a small tool')
    await backend.signOut()
    await backend.signInWithToken(OTHER_TOKEN)
    const before = analysed().length
    await analyser.retry()
    assert.equal(analysed().length, before, 'the text of the earlier account was sent')
    assert.match(log.info.at(-1), /nothing to retry/)
  } finally {
    await server.close()
  }
})

test('fix_09 a conversation kept from an earlier window that is gone is replaced', async () => {
  const memento = memo({ 'adaptai.chatId': 'chat-of-someone-else' })
  const { server, analyser, chat } = await setup({}, memento)
  try {
    assert.ok(await chat.analyseForPage('Plan the release of a small tool'), analyser.lastError)
    assert.notEqual(chat.current, 'chat-of-someone-else')
    assert.equal(memento.data.get('adaptai.chatId'), chat.current)
  } finally {
    await server.close()
  }
})

test('fix_09 a late check of a gone conversation does not drop the one that replaced it', async () => {
  let checks = 0
  let answerLate
  const holdCheck = answer => (++checks === 1 ? setTimeout(answer, 30) : (answerLate = answer))
  const { server, chat } = await setup({ holdCheck }, memo({ 'adaptai.chatId': 'chat-gone' }))
  try {
    const first = chat.analyseForPage('Plan the release of a small tool')
    const second = chat.analyseForPage('Compare two database designs')
    await first
    const replacement = chat.current
    answerLate()
    await second
    assert.equal(chat.current, replacement)
  } finally {
    await server.close()
  }
})

test('fix_09 Retry forgets only a request of the session that was deleted', async () => {
  const { server, analyser, chat, analysed } = await setup()
  try {
    await chat.analyseForPage('Plan the release of a small tool')
    analyser.forgetRequest('another-session')
    await analyser.retry()
    assert.equal(analysed().length, 2)
    await chat.analyseForPage('Compare two database designs')
    analyser.forgetRequest(chat.current)
    await analyser.retry()
    assert.equal(analysed().length, 3, 'a request of a deleted session was sent again')
  } finally {
    await server.close()
  }
})

test('fix_09 a kept conversation that is there is used again, and one that cannot be checked is kept', async () => {
  const kept = memo({})
  const first = await setup({}, kept)
  try {
    await first.chat.send('Hello', sink(), live())
    const id = first.chat.current
    const again = new ChatService(first.backend, first.analyser, kept)
    await again.send('And again', sink(), live())
    assert.equal(again.current, id)
    assert.equal(first.chats.size, 1)
  } finally {
    await first.server.close()
  }
  const unsure = await setup({ chatCheck: 503 }, memo({ 'adaptai.chatId': 'chat-kept' }))
  try {
    await unsure.chat.analyseForPage('Plan the release of a small tool')
    assert.equal(unsure.chat.current, 'chat-kept')
  } finally {
    await unsure.server.close()
  }
})

// ---- FIX-10 -------------------------------------------------------------------------------------

for (const fails of [false, true]) {
  test(`fix_10 the panel shows the earlier analysis the Coach was asked about${fails ? ', with the reason it failed' : ''}`, async () => {
    const parts = await setup({ coachFails: fails })
    const { server, analyser } = parts
    try {
      const dash = await panel(parts)
      await analyser.fromText('make the report better', true)
      await analyser.fromText('list three database risks', true)
      await vscode.env.clipboard.writeText('make the report better')
      await analyser.coachClipboard()
      const { last } = dash.assistantState()
      assert.equal(last.task, 'make the report better')
      if (fails) assert.match(last.coachError, /Prompt Coach failed/)
      else assert.ok(last.coachCard)
    } finally {
      await server.close()
    }
  })
}

// ---- FIX-01, FIX-08, FIX-09: what a request made with commands, and a deletion, leave behind ------

const until = async check => {
  for (let i = 0; i < 400 && !check(); i++) await new Promise(resolve => setTimeout(resolve, 10))
  assert.ok(check(), 'timed out waiting')
}
const past = result => ({ sessionId: result.analysis.session_id, previousId: result.analysis.id, title: 'a past session' })

for (const continued of [true, false]) {
  test(`fix_01 Retry of a command analysis ${continued ? 'stays in the session it continued' : 'with no session gets none'}, whatever was picked since`, async () => {
    const mode = {}
    const { server, analyser, analysed } = await setup(mode)
    try {
      const a = await analyser.fromText('the text of session a')
      const b = await analyser.fromText('the text of session b')
      if (continued) analyser.continueFrom = past(a)
      mode.analyseFails = true
      await analyser.fromText('the text that fails')
      mode.analyseFails = false
      analyser.continueFrom = past(b)
      await analyser.retry()
      assert.equal(analysed().at(-1).session_id, continued ? a.analysis.session_id : undefined)
      assert.equal(analysed().at(-1).previous_analysis_id, continued ? a.analysis.id : undefined)
    } finally {
      await server.close()
    }
  })
}

test('fix_08 a continuation stopped while an analysis runs stays stopped', async () => {
  const mode = {}
  const parts = await setup(mode)
  const { server, analyser, chat } = parts
  try {
    const dash = await panel(parts)
    analyser.continueFrom = past(await chat.analyseForPage('Plan the release of a small tool'))
    mode.hold = true
    const running = chat.analyseForPage('Compare two database designs')
    await until(() => mode.release)
    await dash.handle({ type: 'continueClear' })
    mode.release()
    await running
    assert.equal(analyser.continueFrom, undefined)
  } finally {
    await server.close()
  }
})

test('fix_09 deleting the current chat in the list forgets Retry, the continuation and its analyses', async () => {
  const parts = await setup()
  const { server, analyser, chat, analysed } = parts
  try {
    const dash = await panel(parts)
    dash.confirm = async () => true
    analyser.continueFrom = past(await chat.analyseForPage('Plan the release of a small tool'))
    const id = chat.current
    await dash.handle({ type: 'chatDelete', id })
    assert.equal(analyser.continueFrom, undefined)
    assert.equal(analyser.results.size, 0, 'the panel still shows the deleted analysis')
    await analyser.retry()
    assert.equal(analysed().length, 1, 'Retry sent the request of the deleted chat')
    assert.ok(await chat.analyseForPage('Compare two database designs'), analyser.lastError)
  } finally {
    await server.close()
  }
})

test('fix_09 after Delete all usage history the Coach analyses the text again', async () => {
  const parts = await setup()
  const { server, analyser, analyses, coached } = parts
  try {
    const dash = await panel(parts)
    dash.confirm = async () => true
    await vscode.env.clipboard.writeText('make the report better')
    await analyser.coachClipboard()
    await dash.handle({ type: 'delete', what: 'history' })
    assert.equal(analyser.results.size, 0)
    await vscode.env.clipboard.writeText('make the report better')
    await analyser.coachClipboard()
    assert.equal(coached().length, 2)
    assert.ok(analyses.has(coached().at(-1)), 'the Coach was asked about a deleted analysis')
  } finally {
    await server.close()
  }
})

// ---- FIX-14: an answer that arrives for someone else ---------------------------------------------

const dropped = () => log.info.filter(message => /was dropped/.test(message)).length
const everything = () => JSON.stringify([log.info, log.error, log.warning.map(item => item.message)])
const other = async backend => {
  await backend.signOut()
  await backend.signInWithToken(OTHER_TOKEN)
}

for (const [name, ask] of [['the panel', parts => parts.chat.analyseForPage('private words of the first account')], ['a command', parts => parts.analyser.fromText('private words of the first account')]]) {
  for (const fails of [false, true]) {
    test(`fix_14 an analysis from ${name} that ${fails ? 'fails' : 'ends'} after another sign-in is dropped`, async () => {
      const mode = {}
      const parts = await setup(mode)
      const { server, backend, analyser } = parts
      try {
        await panel(parts)
        mode.hold = true
        const running = ask(parts)
        await until(() => mode.release)
        await other(backend)
        mode.analyseFails = fails
        mode.release()
        assert.equal(await running, undefined)
        assert.equal(analyser.results.size, 0, 'the other account holds the analysis')
        assert.equal(analyser.lastError, undefined)
        assert.equal(dropped(), 1)
        assert.doesNotMatch(everything(), /private words/)
      } finally {
        await server.close()
      }
    })
  }
}

for (const [name, ask] of [['the panel', parts => parts.chat.analyseForPage('private words of the first account')], ['@adaptai /analyse', parts => parts.chat.analyse('private words of the first account', sink(), live())], ['a chat message', parts => parts.chat.send('private words of the first account', sink(), live())]]) {
  test(`fix_14 a chat still being created for ${name} at another sign-in is not used, and the text is not sent`, async () => {
    const mode = { holdChat: true }
    const parts = await setup(mode)
    const { server, backend, chat, analysed, messages } = parts
    try {
      const running = ask(parts)
      await until(() => mode.release)
      await other(backend)
      mode.release()
      await running
      assert.equal(chat.current, undefined, 'the other account is left in that chat')
      assert.equal(analysed().length, 0)
      assert.equal(messages.length, 0)
      assert.equal(server.hits.filter(hit => /\/messages$/.test(hit.url)).length, 0)
    } finally {
      await server.close()
    }
  })
}

test('fix_14 the Coach is not turned on for an account that signed in while it was asked', async () => {
  const mode = { coachOff: true }
  const { server, backend, analyser, coached } = await setup(mode)
  try {
    const result = await analyser.fromText('private words of the first account')
    ui.info = async (_message, rest) => (rest.includes('Turn on') ? (await other(backend), 'Turn on') : undefined)
    assert.equal(await analyser.coach(result, 'rewrite', true), false)
    assert.equal(server.hits.filter(hit => hit.method === 'PUT').length, 0)
    assert.equal(coached().length, 0)
  } finally {
    await server.close()
  }
})

test('fix_14 a text confirmed after the sign-in changed is not sent', async () => {
  const { server, backend, analyser, analysed } = await setup()
  try {
    ui.warning = async (_message, _options, buttons) => (await other(backend), buttons[0])
    config.chatModel = 'server:groq'
    await analyser.fromEditor({ wholeFile: true })
    assert.equal(analysed().length, 0)
    assert.equal(dropped(), 1)
  } finally {
    await server.close()
  }
})

test('fix_14 a Coach answer that arrives after another sign-in writes nothing', async () => {
  const mode = {}
  const { server, backend, analyser } = await setup(mode)
  try {
    await vscode.env.clipboard.writeText('make the report better')
    mode.holdCoach = true
    const running = analyser.coachClipboard()
    await until(() => mode.release)
    await other(backend)
    mode.release()
    const result = await running
    assert.equal(await vscode.env.clipboard.readText(), 'make the report better')
    assert.equal(result.improved, undefined)
    assert.equal(result.coach, undefined)
    assert.equal(dropped(), 1)
  } finally {
    await server.close()
  }
})

// ---- FIX-15: the latest analysis, and one that is gone -------------------------------------------

test('fix_15 the Coach uses the latest analysis of a text', async () => {
  const { server, analyser, coached } = await setup()
  try {
    await analyser.fromText('make the report better', true)
    const latest = await analyser.fromText('make the report better', true)
    await vscode.env.clipboard.writeText('make the report better')
    await analyser.coachClipboard()
    assert.equal(coached().at(-1), latest.analysis.id)
  } finally {
    await server.close()
  }
})

test('fix_15 an analysis deleted elsewhere is analysed again the next time', async () => {
  const { server, analyser, analyses, analysed, coached } = await setup()
  try {
    await analyser.fromText('make the report better', true)
    analyses.clear() // deleted in the web app
    await vscode.env.clipboard.writeText('make the report better')
    await analyser.coachClipboard()
    await analyser.coachClipboard()
    assert.equal(analysed().length, 2)
    assert.ok(analyses.has(coached().at(-1)))
  } finally {
    await server.close()
  }
})
