// The commands against a stub backend: the assessor, consent, secrets, failures, retry, cancel, timeouts,
// the Prompt Coach, diff, apply, task outcome and "use this model". The stub makes every outcome deterministic.
const test = require('node:test')
const assert = require('node:assert/strict')
const { installVscode, secretStore, stub, json, TOKEN, fixture, OPTIONS } = require('./helpers')

const config = { backendUrl: 'http://127.0.0.1:1', confirmExternal: true, coachMode: 'rewrite', improveApply: 'replace', resultView: 'preview', chatModel: '' }
const { vscode, log, ui, editor, progress } = installVscode(config)
const { Backend } = require('../dist/backend.js')
const { Analyser, ANALYSIS_SCHEME } = require('../dist/analyse.js')

const REWRITE = 'Write a two-page report about dogs, for children aged 8 to 10.'

async function backendStub(mode = {}) {
  const server = await stub((request, response, body) => {
    const send = (data, status = 200) => json(response, data, status)
    const parsed = body ? JSON.parse(body) : {}
    if (request.url === '/api/llm-options') return send(mode.options ?? OPTIONS)
    if (request.url === '/api/features') return send({ prompt_coach: mode.coachFeature ?? true, chat: true })
    if (request.url === '/api/prompt-coach/settings') return send({ enabled: mode.coachEnabled ?? true })
    if (request.url === '/api/analyze') return mode.analyze ? mode.analyze(parsed, send) : send(fixture())
    if (request.url === '/api/prompt-coach') {
      if (mode.coach) return mode.coach(parsed, send)
      return send({ status: 'ok', fallback: false, dropped: 0, open_questions: [], rewrite: REWRITE, suggestions: [{ dimension: 'context', kind: 'tip', title: 'Say who it is for', rationale: 'r', quote: null, replacement: null }] })
    }
    if (request.url.endsWith('/accepted') && request.method === 'PUT') return mode.accepted ? mode.accepted(parsed, send) : send({ detail: 'not_found' }, 404)
    if (request.url === '/api/decisions') return mode.decision ? mode.decision(parsed, send) : send({ status: 'recorded' })
    if (request.url.includes('/outcome') && request.method === 'PUT') return mode.outcome ? mode.outcome(parsed, send) : send({ status: 'saved' })
    if (request.url.startsWith('/api/sessions/') && request.method === 'DELETE') return send({ status: 'deleted' })
    send({ detail: 'not_found' }, 404)
  })
  config.backendUrl = server.url
  const backend = new Backend(secretStore({ 'adaptai.token': JSON.stringify({ origin: server.url, token: TOKEN }) }))
  await backend.load()
  return { server, backend, analyser: new Analyser(backend) }
}

const reset = () => {
  config.confirmExternal = true
  config.coachMode = 'rewrite'
  config.improveApply = 'replace'
  config.resultView = 'preview'
  config.chatModel = ''
  ui.warning = (_m, _o, buttons) => buttons[0]
  ui.info = () => undefined
  ui.error = () => undefined
  ui.quickPick = items => items[0]
  progress.cancelAfterMs = undefined
  editor.document.text = 'write something about dogs'
  editor.selectedText = ''
  editor.document.uri = { path: '/work/prompt.md' }
  for (const key of Object.keys(log)) log[key].length = 0
  vscode.env.clipboard.text = ''
}
const bodies = (server, url) => server.hits.filter(hit => hit.url === url).map(hit => (hit.body ? JSON.parse(hit.body) : {}))
const rendered = (analyser, result) => analyser.provideTextDocumentContent({ scheme: ANALYSIS_SCHEME, path: `/${result.analysis.id}.md` })

test('Analyse uses the project assessor, names it in the confirmation, and opens the analysis as a document', async () => {
  reset()
  const { server, analyser } = await backendStub()
  try {
    vscode.env.clipboard.text = 'Compare two API designs and recommend one.'
    const result = await analyser.fromClipboard()
    const [body] = bodies(server, '/api/analyze')
    assert.equal(body.provider, 'auto')
    assert.equal(body.allow_external, true, 'the assessor is external, so the consent is carried')
    assert.equal(body.configuration_id, undefined, 'the chat model is not the analysis model')
    assert.match(log.warning[0].message, /Groq · llama-test, outside your machine/)
    assert.match(log.warning[0].message, /42 characters/)
    assert.equal(result.analysis.recommendation.label, 'Groq · llama-test')
    const preview = log.executed.find(call => call[0] === 'markdown.showPreviewToSide')
    assert.ok(preview, 'the preview opened beside the editor')
    assert.equal(preview[1].scheme, ANALYSIS_SCHEME)
    assert.match(rendered(analyser, result), /^# AdaptAI · Groq · llama-test/)
  } finally {
    await server.close()
  }
})

test('with a local assessor nothing leaves the machine, so there is no dialog for a selection', async () => {
  reset()
  const lm = OPTIONS.options[1]
  const { server, analyser } = await backendStub({ options: { ...OPTIONS, assessment: lm, assessment_chain: [lm.id] } })
  try {
    vscode.env.clipboard.text = 'Compare two API designs and recommend one.'
    await analyser.fromClipboard()
    assert.equal(log.warning.length, 0)
    assert.equal(bodies(server, '/api/analyze')[0].allow_external, false)
  } finally {
    await server.close()
  }
})

test('without an assessor the chat model analyses; a manual choice that is answered by another model is discarded', async () => {
  reset()
  config.chatModel = 'server:lmstudio'
  const { server, analyser } = await backendStub({ options: { ...OPTIONS, assessment: null, assessment_chain: [] }, analyze: (body, send) => send(fixture({ provider: 'groq', configuration_id: 'server:groq' })) })
  try {
    vscode.env.clipboard.text = 'Compare two API designs and recommend one.'
    assert.equal(await analyser.fromClipboard(), undefined)
    const [body] = bodies(server, '/api/analyze')
    assert.equal(body.configuration_id, 'server:lmstudio')
    assert.equal(body.expected_provider, 'lmstudio')
    assert.match(log.error.join(' '), /You chose LM Studio.*came from groq.*discarded/s)
  } finally {
    await server.close()
  }
})

test('cancelling the confirmation sends nothing and says so', async () => {
  reset()
  const { server, analyser } = await backendStub()
  try {
    ui.warning = () => undefined
    vscode.env.clipboard.text = 'Compare two API designs and recommend one.'
    assert.equal(await analyser.fromClipboard(), undefined)
    assert.equal(bodies(server, '/api/analyze').length, 0)
    assert.match(log.info.join(' '), /Nothing was sent/)
  } finally {
    await server.close()
  }
})

test('"do not ask again" is an explicit button, and sending once never switches the check off', async () => {
  reset()
  const { server, analyser } = await backendStub()
  try {
    vscode.env.clipboard.text = 'Compare two API designs and recommend one.'
    await analyser.fromClipboard()
    assert.equal(config.confirmExternal, true)
    ui.warning = (_m, _o, buttons) => buttons.find(label => /do not ask again/.test(label))
    await analyser.fromClipboard()
    assert.equal(config.confirmExternal, false)
  } finally {
    await server.close()
  }
})

test('a whole file always asks, says nothing was selected, and names the file and its size', async () => {
  reset()
  config.confirmExternal = false
  const { server, analyser } = await backendStub()
  try {
    editor.document.text = 'write something about dogs, in detail'
    await analyser.fromEditor()
    assert.match(log.warning[0].message, /Nothing is selected, so the whole content of prompt\.md \(37 characters\)/)
    assert.deepEqual(log.warning[0].buttons, ['Send'])
  } finally {
    await server.close()
  }
})

test('secret-looking text is explained first; secret files are never read or sent', async () => {
  reset()
  const { server, analyser } = await backendStub()
  try {
    ui.warning = () => undefined
    vscode.env.clipboard.text = 'Use this key gsk_' + 'a'.repeat(30) + ' to call the model'
    assert.equal(await analyser.fromClipboard(), undefined)
    assert.match(log.warning[0].message, /Groq API key.*Nothing has been sent yet/s)
    editor.document.uri = { path: '/work/.env' }
    assert.equal(await analyser.fromEditor(), undefined)
    let read = false
    vscode.workspace.fs = { readFile: async () => ((read = true), new Uint8Array()) }
    assert.equal(await analyser.fromUri({ path: '/work/id_rsa' }), undefined)
    assert.equal(read, false)
    assert.equal(bodies(server, '/api/analyze').length, 0)
  } finally {
    await server.close()
  }
})

test('a failed request is an error with the reason and a Retry that repeats the same text', async () => {
  reset()
  let fail = true
  const { server, analyser } = await backendStub({ analyze: (body, send) => (fail ? send({ detail: 'provider_unavailable' }, 502) : send(fixture())) })
  try {
    ui.error = (_m, buttons) => (buttons.includes('Retry') ? 'Retry' : undefined)
    vscode.env.clipboard.text = 'A task that fails first.'
    assert.equal(await analyser.fromClipboard(), undefined)
    await new Promise(resolve => setTimeout(resolve, 50))
    assert.match(log.error[0], /the request for “A task that fails first\.” failed\. Groq could not be reached or failed/)
    fail = false
    vscode.env.clipboard.text = 'something else now'
    await analyser.retry()
    assert.equal(bodies(server, '/api/analyze').at(-1).task, 'A task that fails first.')
    assert.equal(analyser.results.size, 1)
  } finally {
    await server.close()
  }
})

for (const [code, status, pattern] of [
  ['provider_rate_limit', 502, /rate limiting/],
  ['provider_authentication', 502, /refused the credentials/],
  ['external_processing_requires_consent', 403, /did not carry your consent/],
  ['provider_timeout', 502, /took too long/],
]) {
  test(`the error "${code}" is explained in plain words`, async () => {
    reset()
    const { server, analyser } = await backendStub({ analyze: (body, send) => send({ detail: code }, status) })
    try {
      vscode.env.clipboard.text = 'Compare two API designs and recommend one.'
      await analyser.fromClipboard()
      await new Promise(resolve => setTimeout(resolve, 30))
      assert.match(log.error.join(' '), pattern)
    } finally {
      await server.close()
    }
  })
}

test('cancelling is quiet; a timeout is reported as a timeout', async () => {
  reset()
  const { server, analyser } = await backendStub({ analyze: () => {} })
  try {
    vscode.env.clipboard.text = 'Compare two API designs and recommend one.'
    progress.cancelAfterMs = 60
    assert.equal(await analyser.fromClipboard(), undefined)
    assert.equal(log.error.length, 0)
    progress.cancelAfterMs = undefined
    analyser.timeoutMs = 150
    await analyser.fromClipboard()
    await new Promise(resolve => setTimeout(resolve, 30))
    assert.match(log.error.join(' '), /timed out/)
  } finally {
    analyser.timeoutMs = 150_000
    await server.close()
  }
})

// ---- Prompt Coach ---------------------------------------------------------------------------------------

const COACH_EDITS = {
  status: 'ok', fallback: false, dropped: 0, open_questions: ['For whom?'], rewrite: 'REWRITE TEXT',
  suggestions: [
    { dimension: 'context', kind: 'edit', title: 'Add the audience', rationale: 'r', quote: 'something', replacement: 'a report' },
    { dimension: 'domain', kind: 'tip', title: 'Name the topic', rationale: 'r', quote: null, replacement: null },
    { dimension: 'risk', kind: 'edit', title: 'Missing quote', rationale: 'r', quote: 'not in the text', replacement: 'x' },
  ],
}

test('Tips never change the text; Edits apply only quotes that are there; Rewrite replaces everything', async () => {
  reset()
  const { server, analyser } = await backendStub({ coach: (body, send) => send(COACH_EDITS) })
  try {
    vscode.env.clipboard.text = 'write something about dogs'
    const result = await analyser.fromClipboard()
    await analyser.coach(result, 'tips', true)
    assert.equal(result.improved, undefined)
    await analyser.coach(result, 'edits', true)
    assert.equal(result.improved, 'write a report about dogs')
    await analyser.coach(result, 'rewrite', true)
    assert.equal(result.improved, 'REWRITE TEXT')
    assert.match(rendered(analyser, result), /replace “something” with “a report”/)
    assert.match(rendered(analyser, result), /Improved text \(rewrite\)/)
  } finally {
    await server.close()
  }
})

test('the Coach request names the analysis and the exact text analysed', async () => {
  reset()
  const { server, analyser } = await backendStub()
  try {
    vscode.env.clipboard.text = '  write something about dogs  \n'
    const result = await analyser.fromClipboard()
    await analyser.coach(result, 'rewrite', true)
    assert.deepEqual(bodies(server, '/api/prompt-coach')[0], { analysis_id: 'a1', task: 'write something about dogs', mode: 'rewrite', allow_external: true })
  } finally {
    await server.close()
  }
})

test('Improve with "replace" puts the rewrite in the editor; with "diff" it shows the diff and leaves the text alone', async () => {
  reset()
  const { server, analyser } = await backendStub()
  try {
    editor.document.text = '\n  write something about dogs\n'
    await analyser.improveInEditor()
    assert.equal(editor.document.text, `\n  ${REWRITE}\n`, 'the surrounding whitespace is kept')
    config.improveApply = 'diff'
    editor.document.text = 'write something about dogs'
    log.executed.length = 0
    await analyser.improveInEditor()
    const diff = log.executed.find(call => call[0] === 'vscode.diff')
    assert.ok(diff)
    assert.equal(analyser.provideTextDocumentContent(diff[1]), 'write something about dogs')
    assert.equal(analyser.provideTextDocumentContent(diff[2]), REWRITE)
    assert.equal(editor.document.text, 'write something about dogs')
  } finally {
    await server.close()
  }
})

test('imp_01: the diff has its own Apply and Dismiss buttons, so a missed notice does not lose the improvement', async () => {
  reset()
  const { server, analyser } = await backendStub()
  try {
    config.improveApply = 'diff'
    editor.document.text = 'write something about dogs'
    log.executed.length = 0
    await analyser.improveInEditor() // the notice is ignored (ui.info answers nothing)
    const context = log.executed.filter(call => call[0] === 'setContext' && call[1] === 'adaptai.improving')
    assert.equal(context.at(-1)[2], true, 'the buttons show while the diff waits')
    assert.equal(editor.document.text, 'write something about dogs', 'nothing is replaced yet')
    await analyser.applyImprovement()
    assert.equal(editor.document.text, REWRITE)
    assert.equal(log.executed.filter(call => call[0] === 'setContext' && call[1] === 'adaptai.improving').at(-1)[2], false, 'the buttons go away after Apply')
    await analyser.applyImprovement()
    assert.equal(editor.document.text, REWRITE, 'a second Apply has nothing to apply')
    assert.match(log.info.at(-1), /nothing to apply/i)
    // Dismiss leaves the text alone and hides the buttons
    editor.document.text = 'write something about cats'
    await analyser.improveInEditor()
    await analyser.dismissImprovement()
    assert.equal(editor.document.text, 'write something about cats')
    assert.equal(log.executed.filter(call => call[0] === 'setContext' && call[1] === 'adaptai.improving').at(-1)[2], false)
    await analyser.applyImprovement()
    assert.equal(editor.document.text, 'write something about cats', 'a dismissed improvement is not applied')
  } finally {
    await server.close()
  }
})

const accepted = server => server.hits.filter(hit => hit.url.endsWith('/accepted')).map(hit => ({ url: hit.url, method: hit.method, body: JSON.parse(hit.body) }))
const settle = () => new Promise(resolve => setTimeout(resolve, 150))

test('acc_01 Apply and Dismiss on the Coach diff tell the backend once, with the analysis id and no text', async () => {
  reset()
  const { server, analyser } = await backendStub({ accepted: (body, send) => send({ status: 'saved' }) })
  try {
    config.improveApply = 'diff'
    const first = await analyser.improveInEditor()
    assert.deepEqual(accepted(server), [], 'nothing was pressed yet')
    await analyser.applyImprovement()
    await settle()
    assert.deepEqual(accepted(server), [{ url: `/api/prompt-coach/${first.analysis.id}/accepted`, method: 'PUT', body: { accepted: true } }])
    await analyser.applyImprovement()
    await analyser.dismissImprovement()
    await settle()
    assert.equal(accepted(server).length, 1, 'one request per proposal')
    editor.document.text = 'write something about cats'
    await analyser.improveInEditor()
    await analyser.dismissImprovement()
    await settle()
    assert.deepEqual(accepted(server)[1].body, { accepted: false })
    assert.equal(accepted(server).length, 2)
  } finally {
    await server.close()
  }
})

test('acc_01 the Apply button of the notice counts as accepted', async () => {
  reset()
  const { server, analyser } = await backendStub({ accepted: (body, send) => send({ status: 'saved' }) })
  try {
    config.improveApply = 'diff'
    ui.info = message => (/apply the improved prompt/i.test(message) ? 'Apply' : undefined)
    await analyser.improveInEditor()
    await settle()
    assert.deepEqual(accepted(server).map(item => item.body), [{ accepted: true }])
  } finally {
    await server.close()
  }
})

test('acc_01 a proposal that could not replace the text is not reported as accepted', async () => {
  for (const cause of ['changed', 'refused']) {
    reset()
    const { server, analyser } = await backendStub({ accepted: (body, send) => send({ status: 'saved' }) })
    const applyEdit = vscode.workspace.applyEdit
    try {
      config.improveApply = 'diff'
      await analyser.improveInEditor()
      if (cause === 'changed') editor.document.text = 'a completely different text'
      else vscode.workspace.applyEdit = async () => false
      await analyser.applyImprovement()
      await settle()
      assert.deepEqual(accepted(server), [], `reported although the text was ${cause}`)
    } finally {
      vscode.workspace.applyEdit = applyEdit
      await server.close()
    }
  }
})

test('acc_01 Apply after asking the Coach from an analysis is reported; a new file is not', async () => {
  reset()
  const { server, analyser } = await backendStub({ accepted: (body, send) => send({ status: 'saved' }) })
  try {
    ui.info = message => (/improved text ready/i.test(message) ? 'Apply' : undefined)
    ui.quickPick = items => items.find(item => item.mode === 'rewrite') ?? items[0]
    const first = await analyser.fromEditor({ quiet: true })
    await analyser.coachResult(first.analysis.id)
    await settle()
    assert.equal(editor.document.text, REWRITE)
    assert.deepEqual(accepted(server).map(item => item.body), [{ accepted: true }])
    // From the clipboard there is no text to replace.
    ui.info = message => (/improved text ready/i.test(message) ? 'Open as new file' : undefined)
    vscode.env.clipboard.text = 'write something about birds'
    const second = await analyser.fromClipboard(false, true)
    await analyser.coachResult(second.analysis.id)
    await settle()
    assert.equal(accepted(server).length, 1)
  } finally {
    await server.close()
  }
})

test('acc_01 Apply from an analysis closes the waiting diff, so no second answer follows', async () => {
  reset()
  const { server, analyser } = await backendStub({ accepted: (body, send) => send({ status: 'saved' }) })
  try {
    config.improveApply = 'diff'
    const result = await analyser.improveInEditor()
    ui.info = message => (/improved text ready/i.test(message) ? 'Apply' : undefined)
    ui.quickPick = items => items.find(item => item.mode === 'rewrite') ?? items[0]
    await analyser.coachResult(result.analysis.id)
    await analyser.dismissImprovement()
    await settle()
    assert.deepEqual(accepted(server).map(item => item.body), [{ accepted: true }])
  } finally {
    await server.close()
  }
})

test('acc_02 nothing is sent for Not now, for a closed notice, with nothing waiting, or when the text is replaced at once', async () => {
  reset()
  const { server, analyser } = await backendStub({ accepted: (body, send) => send({ status: 'saved' }) })
  try {
    config.improveApply = 'diff'
    ui.info = () => 'Not now'
    await analyser.improveInEditor()
    config.improveApply = 'replace'
    editor.document.text = 'write something about birds'
    await analyser.improveInEditor()
    const fresh = await backendStub({ accepted: (body, send) => send({ status: 'saved' }) })
    await fresh.analyser.dismissImprovement()
    await fresh.analyser.applyImprovement()
    await settle()
    assert.deepEqual(accepted(server), [])
    assert.deepEqual(accepted(fresh.server), [])
    await fresh.server.close()
  } finally {
    await server.close()
  }
})

test('acc_03 an older backend (404 or 405) is ignored; another failure warns once and the text is still applied', async () => {
  for (const status of [404, 405, 500]) {
    reset()
    const { server, analyser } = await backendStub({ accepted: (body, send) => send({ detail: status === 500 ? 'boom' : 'not_found' }, status) })
    try {
      config.improveApply = 'diff'
      await analyser.improveInEditor()
      log.warning.length = 0
      log.error.length = 0
      await analyser.applyImprovement()
      await settle()
      assert.equal(editor.document.text, REWRITE, `Apply did not apply with ${status}`)
      assert.equal(accepted(server).length, 1)
      assert.equal(log.warning.length, status === 500 ? 1 : 0, `warnings with ${status}: ${JSON.stringify(log.warning)}`)
      assert.equal(log.error.length, 0)
    } finally {
      await server.close()
    }
  }
})

test('prj_02 an analysis carries the project context as one short line, the message says so, and the setting turns it off', async () => {
  reset()
  const files = { '/work/package.json': JSON.stringify({ dependencies: { react: '18' }, devDependencies: { vitest: '1', typescript: '5' } }), '/work/tsconfig.json': '{}' }
  vscode.workspace.workspaceFolders = [{ uri: { path: '/work' } }]
  vscode.Uri = { ...(vscode.Uri ?? {}), joinPath: (base, name) => ({ path: `${base.path}/${name}` }) }
  vscode.workspace.fs = { readFile: async uri => { if (!(uri.path in files)) throw new Error('not found'); return new TextEncoder().encode(files[uri.path]) } }
  const { server, analyser } = await backendStub()
  try {
    vscode.env.clipboard.text = 'Compare two API designs and recommend one.'
    log.info.length = 0
    await analyser.fromClipboard()
    const [on] = bodies(server, '/api/analyze')
    assert.equal(on.task_context, 'Project: TypeScript, React, Vitest')
    assert.ok(log.info.some(message => /Project: TypeScript, React, Vitest/.test(message)), 'the message after the analysis does not say what was sent')
    config.projectContext = false
    await analyser.fromClipboard()
    const second = bodies(server, '/api/analyze')[1]
    assert.equal(second.task_context, '', 'the setting is off and something was sent')
    config.projectContext = true
    vscode.workspace.workspaceFolders = undefined
    await analyser.fromClipboard()
    assert.equal(bodies(server, '/api/analyze')[2].task_context, '', 'no folder open and something was sent')
  } finally {
    delete config.projectContext
    vscode.workspace.workspaceFolders = undefined
    await server.close()
  }
})

test('Apply does not overwrite text that changed after the analysis; it opens a new file instead', async () => {
  reset()
  const { server, analyser } = await backendStub()
  try {
    const result = await analyser.fromEditor()
    await analyser.coach(result, 'rewrite', true)
    editor.document.text = 'I typed something else meanwhile'
    let opened
    const saved = vscode.workspace.openTextDocument
    vscode.workspace.openTextDocument = async arg => {
      if (arg && arg.content !== undefined) opened = arg.content
      return editor.document
    }
    await analyser.apply(result)
    vscode.workspace.openTextDocument = saved
    assert.equal(editor.document.text, 'I typed something else meanwhile')
    assert.equal(opened, REWRITE)
  } finally {
    await server.close()
  }
})

test('Coach the clipboard: one confirmation naming both requests, then the improved text on the clipboard', async () => {
  reset()
  const { server, analyser } = await backendStub()
  try {
    vscode.env.clipboard.text = 'write something about dogs'
    await analyser.coachClipboard()
    assert.equal(log.warning.length, 1)
    assert.match(log.warning[0].message, /sent twice: to analyse it, then to ask the Prompt Coach/)
    assert.equal(vscode.env.clipboard.text, REWRITE)
  } finally {
    await server.close()
  }
})

test('the Coach cancelled or failed shows in the analysis, and the analysis stays', async () => {
  reset()
  const { server, analyser } = await backendStub({ coach: (body, send) => send({ detail: 'analysis_not_found' }, 404) })
  try {
    vscode.env.clipboard.text = 'write something about dogs'
    const result = await analyser.fromClipboard()
    await analyser.coach(result, 'rewrite', true)
    assert.match(result.error, /no longer stored/)
    assert.match(rendered(analyser, result), /The Prompt Coach failed:\*\* .*no longer stored/)
    assert.ok(result.analysis)
  } finally {
    await server.close()
  }
})

// ---- the actions of the app --------------------------------------------------------------------------------

test('Task solved sends the outcome, and a reason only when it was not solved', async () => {
  reset()
  const { server, analyser } = await backendStub()
  try {
    vscode.env.clipboard.text = 'write something about dogs'
    const result = await analyser.fromClipboard()
    ui.quickPick = items => items.find(item => item.outcome === 'resolved_with_refinement') ?? items[0]
    await analyser.taskOutcome(result.analysis.id)
    assert.deepEqual(bodies(server, `/api/analyses/${result.analysis.id}/outcome`)[0], { outcome: 'resolved_with_refinement' })
    ui.quickPick = items => items.find(item => item.outcome === 'not_resolved') ?? items.find(item => item.reason === 'description')
    await analyser.taskOutcome(result.analysis.id)
    assert.deepEqual(bodies(server, `/api/analyses/${result.analysis.id}/outcome`)[1], { outcome: 'not_resolved', reason: 'description' })
  } finally {
    await server.close()
  }
})

test('an answer the server refuses is explained (it can be changed later, ADR-014 revision)', async () => {
  reset()
  const { server, analyser } = await backendStub({ outcome: (body, send) => send({ detail: 'analysis_not_found' }, 404) })
  try {
    vscode.env.clipboard.text = 'write something about dogs'
    const result = await analyser.fromClipboard()
    await analyser.taskOutcome(result.analysis.id)
    assert.match(log.error.join(' '), /no longer stored|404|analysis_not_found/)
  } finally {
    await server.close()
  }
})

test('Use this model records the decision and makes it the chat model', async () => {
  reset()
  const { server, analyser } = await backendStub()
  try {
    vscode.env.clipboard.text = 'write something about dogs'
    const result = await analyser.fromClipboard()
    await analyser.useModel(result.analysis.id)
    assert.deepEqual(bodies(server, '/api/decisions')[0], { analysis_id: 'a1', candidate_id: 'groq:gpt-oss-20b' })
    assert.equal(config.chatModel, 'server:groq')
    assert.match(log.info.at(-1), /the chat will use Groq · llama-test/)
  } finally {
    await server.close()
  }
})

test('Copy summary puts the model, its price and the assessor on the clipboard', async () => {
  reset()
  const { server, analyser } = await backendStub()
  try {
    vscode.env.clipboard.text = 'write something about dogs'
    const result = await analyser.fromClipboard()
    await analyser.copySummary(result.analysis.id)
    assert.match(vscode.env.clipboard.text, /AdaptAI recommends: Groq · llama-test \(low cost band/)
    assert.match(vscode.env.clipboard.text, /Assessed by groq · llama-test\./)
  } finally {
    await server.close()
  }
})

test('the CodeLens actions sit on the analysis document, and the Coach one only when the backend has the Coach', async () => {
  reset()
  const { server, analyser } = await backendStub({ coachFeature: false })
  try {
    vscode.env.clipboard.text = 'write something about dogs'
    const result = await analyser.fromClipboard()
    const lenses = analyser.provideCodeLenses({ uri: { scheme: ANALYSIS_SCHEME, path: `/${result.analysis.id}.md` } })
    assert.deepEqual(lenses.map(item => item.command.command), ['adaptai.copySummary', 'adaptai.taskOutcome', 'adaptai.useModel'])
    assert.deepEqual(analyser.provideCodeLenses({ uri: { scheme: 'file', path: '/x.md' } }), [])
  } finally {
    await server.close()
  }
})

test('signed out, an unusable address, no connection: each is said in words and nothing is sent', async () => {
  reset()
  const server = await stub((request, response) => json(response, OPTIONS))
  config.backendUrl = server.url
  const signedOut = new Analyser(new Backend(secretStore()))
  vscode.env.clipboard.text = 'Compare two API designs and recommend one.'
  assert.equal(await signedOut.fromClipboard(), undefined)
  assert.match(log.info[0], /sign in first/)
  assert.equal(server.hits.length, 0)
  await server.close()
  config.backendUrl = 'http://adaptai.example.org'
  const remote = new Analyser(new Backend(secretStore({ 'adaptai.token': JSON.stringify({ origin: 'http://adaptai.example.org', token: TOKEN }) })))
  assert.equal(await remote.fromClipboard(), undefined)
  assert.match(log.error[0], /https/)
})

test('an empty clipboard and an empty file say so', async () => {
  reset()
  const { server, analyser } = await backendStub()
  try {
    assert.equal(await analyser.fromClipboard(), undefined)
    assert.match(log.info.at(-1), /clipboard is empty/)
    editor.document.text = '   '
    assert.equal(await analyser.fromEditor(), undefined)
    assert.match(log.info.at(-1), /is empty/)
  } finally {
    await server.close()
  }
})

test('imp_02 Improve asks for the Coach mode first, the configured one on top, and a cancel sends nothing', async () => {
  reset()
  const { server, analyser } = await backendStub()
  try {
    config.coachMode = 'edits'
    ui.quickPick = () => undefined
    await analyser.improveInEditor()
    assert.equal(log.quickPicks.length, 1, 'no question about the mode')
    assert.deepEqual(log.quickPicks[0].items.map(item => item.mode), ['edits', 'rewrite', 'tips'], 'the configured mode comes first')
    assert.equal(bodies(server, '/api/analyze').length + bodies(server, '/api/prompt-coach').length, 0, 'a cancelled question still sent something')
    ui.quickPick = items => items.find(item => item.mode === 'rewrite')
    await analyser.improveInEditor()
    assert.equal(bodies(server, '/api/prompt-coach').at(-1).mode, 'rewrite', 'the chosen mode is the one sent, not the setting')
    assert.equal(editor.document.text, REWRITE)
    log.quickPicks.length = 0
    ui.quickPick = items => items[0]
    editor.document.text = 'write something about dogs'
    await analyser.improveInEditor()
    assert.equal(log.quickPicks[0].items[0].mode, 'rewrite', 'the last mode used comes first next time')
  } finally {
    await server.close()
  }
})

test('imp_03 Improve in Tips mode changes nothing in the file and shows the tips in the analysis', async () => {
  reset()
  const { server, analyser } = await backendStub()
  try {
    ui.quickPick = items => items.find(item => item.mode === 'tips')
    const before = editor.document.text
    const result = await analyser.improveInEditor()
    assert.equal(bodies(server, '/api/prompt-coach').at(-1).mode, 'tips')
    assert.equal(editor.document.text, before)
    assert.ok(!log.executed.some(call => call[0] === 'vscode.diff'), 'a diff was opened for tips')
    assert.ok(log.executed.some(call => call[0] === 'markdown.showPreviewToSide'), 'the tips were not shown')
    assert.match(rendered(analyser, result), /Say who it is for/)
  } finally {
    await server.close()
  }
})

test('imp_04 the same text is analysed once: a second Improve reuses it and asks the Coach again with its own consent', async () => {
  reset()
  const { server, analyser } = await backendStub()
  try {
    await analyser.improveInEditor()
    const asked = log.warning.length
    assert.equal(bodies(server, '/api/analyze').length, 1)
    editor.document.text = 'write something about dogs'
    await analyser.improveInEditor()
    assert.equal(bodies(server, '/api/analyze').length, 1, 'the text was analysed again')
    assert.equal(bodies(server, '/api/prompt-coach').length, 2)
    assert.equal(bodies(server, '/api/prompt-coach')[1].analysis_id, bodies(server, '/api/prompt-coach')[0].analysis_id)
    assert.equal(log.warning.length, asked + 1, 'the Coach request, now alone, was not confirmed')
    assert.match(log.warning.at(-1).message, /outside your machine/)
    editor.document.text = 'write something about cats'
    await analyser.improveInEditor()
    assert.equal(bodies(server, '/api/analyze').length, 2, 'a different text must be analysed')
  } finally {
    await server.close()
  }
})

// A second Improve of the same text is the one where the Coach decides alone whether to ask.
async function coachTwice(provider, { selected = true, confirmExternal = true } = {}) {
  reset()
  config.confirmExternal = confirmExternal
  if (selected) {
    editor.selection.isEmpty = false
    editor.selectedText = 'write something about dogs'
  }
  const lm = OPTIONS.options[1]
  const { server, analyser } = await backendStub({
    options: { ...OPTIONS, assessment: lm, assessment_chain: [lm.id] },
    analyze: (_body, send) => send(fixture({ provider, configuration_id: `server:${provider}` })),
  })
  try {
    await analyser.improveInEditor()
    const first = log.warning.length
    editor.document.text = 'write something about dogs'
    await analyser.improveInEditor()
    const messages = log.warning.map(item => item.message)
    return { asked: messages, again: messages.slice(first), consent: bodies(server, '/api/prompt-coach').map(body => body.allow_external) }
  } finally {
    editor.selection.isEmpty = true
    await server.close()
  }
}

test('res_02 with a model that is not external the Coach asks nothing about a selection and sends no consent', async () => {
  for (const provider of ['lmstudio', 'ollama', 'demo']) {
    const { asked, consent } = await coachTwice(provider)
    assert.deepEqual(asked, [], `${provider}: a question was asked`)
    assert.deepEqual(consent, [false, false], `${provider}: consent was sent`)
  }
})

test('res_02 a provider the extension does not know still asks before the Coach', async () => {
  const { again, consent } = await coachTwice('somebody-else')
  assert.equal(again.length, 1)
  assert.match(again[0], /outside your machine/)
  assert.deepEqual(consent, [true, true])
})

test('res_02 a whole file still asks when its analysis is used again for the Coach', async () => {
  const local = await coachTwice('lmstudio', { selected: false })
  assert.equal(local.again.length, 1)
  assert.match(local.again[0], /whole content of prompt\.md/)
  assert.doesNotMatch(local.again[0], /outside your machine/)
  const external = await coachTwice('somebody-else', { selected: false, confirmExternal: false })
  assert.equal(external.again.length, 1)
  assert.match(external.again[0], /whole content of prompt\.md.*outside your machine/s)
})

// The text is analysed once, as a whole file; then the Coach is asked about the same text by a command that reuses it.
async function coachReused(provider, command, { confirmExternal = true, cancel = false } = {}) {
  reset()
  config.confirmExternal = confirmExternal
  const lm = OPTIONS.options[1]
  const { server, analyser } = await backendStub({
    options: { ...OPTIONS, assessment: lm, assessment_chain: [lm.id] },
    analyze: (_body, send) => send(fixture({ provider, configuration_id: `server:${provider}` })),
  })
  try {
    await analyser.fromEditor({ wholeFile: true })
    const first = log.warning.length
    if (cancel) ui.warning = () => undefined
    vscode.env.clipboard.text = 'write something about dogs'
    await command(analyser)
    return {
      again: log.warning.slice(first).map(item => item.message),
      consent: bodies(server, '/api/prompt-coach').map(body => body.allow_external),
      analyses: bodies(server, '/api/analyze').length,
      clipboard: vscode.env.clipboard.text,
    }
  } finally {
    await server.close()
  }
}
const fromClipboard = analyser => analyser.coachClipboard()

// The assessor plans one model and another may answer; then the Coach is asked about a whole file.
async function coachQuestion(planned, answered = planned) {
  reset()
  const { server, analyser } = await backendStub({
    options: { ...OPTIONS, assessment: planned, assessment_chain: [planned.id] },
    analyze: (_body, send) => send(fixture({ provider: answered.provider, assessment_model: answered.model, configuration_id: answered.id })),
  })
  try {
    const result = await analyser.fromEditor({ wholeFile: true })
    const first = log.warning.length
    let buttons
    ui.warning = (_m, _o, offered) => (buttons = offered)[0]
    await analyser.coach(result, 'rewrite')
    return { question: log.warning[first].message, buttons }
  } finally {
    await server.close()
  }
}
const [GROQ, LM_STUDIO] = OPTIONS.options

test('res_04 after a handover the question names the model that made the analysis', async () => {
  const local = await coachQuestion(GROQ, LM_STUDIO)
  assert.match(local.question, /LM Studio · local-model/)
  assert.doesNotMatch(local.question, /Groq|outside your machine/)
  const external = await coachQuestion(GROQ, { id: 'server:openai', provider: 'openai', model: 'gpt-test' })
  assert.match(external.question, /OpenAI · gpt-test, outside your machine/)
  assert.doesNotMatch(external.question, /Groq/)
  const sameProvider = await coachQuestion(GROQ, { ...GROQ, id: 'server:groq:other', model: 'other-test' })
  assert.match(sameProvider.question, /Groq · other-test/)
  assert.match((await coachQuestion(GROQ)).question, /Groq · llama-test/)
})

test('res_04 the question says the text goes to the Prompt Coach and its button is Send', async () => {
  for (const planned of [GROQ, LM_STUDIO]) {
    const { question, buttons } = await coachQuestion(planned)
    assert.match(question, /whole content of prompt\.md \(26 characters\) sent to the Prompt Coach/)
    assert.doesNotMatch(question, /analysed/)
    assert.deepEqual(buttons, ['Send'])
  }
})

test('res_03 Coach the clipboard asks an external model its own question when the analysis is used again', async () => {
  const { again, consent, analyses } = await coachReused('somebody-else', fromClipboard)
  assert.equal(analyses, 1)
  assert.equal(again.length, 1)
  assert.match(again[0], /the clipboard text \(26 characters\).*outside your machine/s)
  assert.deepEqual(consent, [true])
})

test('res_03 a cancelled question sends nothing to the Coach and leaves the clipboard', async () => {
  const { consent, clipboard } = await coachReused('somebody-else', fromClipboard, { cancel: true })
  assert.deepEqual(consent, [])
  assert.equal(clipboard, 'write something about dogs')
})

test('res_03 a model that is not external asks nothing about the clipboard text and sends no consent', async () => {
  for (const provider of ['lmstudio', 'ollama', 'demo']) {
    const { again, consent } = await coachReused(provider, fromClipboard)
    assert.deepEqual(again, [], `${provider}: a question was asked`)
    assert.deepEqual(consent, [false], `${provider}: consent was sent`)
  }
})

test('res_03 do not ask again is respected for the clipboard text', async () => {
  const { again, consent } = await coachReused('somebody-else', fromClipboard, { confirmExternal: false })
  assert.deepEqual(again, [])
  assert.deepEqual(consent, [true])
})

test('res_03 the Coach on typed text asks too when the analysis is used again', async () => {
  const { again, consent } = await coachReused('somebody-else', analyser => analyser.coachText('write something about dogs', 'rewrite'))
  assert.equal(again.length, 1)
  assert.match(again[0], /the text you typed.*outside your machine/s)
  assert.deepEqual(consent, [true])
})

// A Coach that answers once and then fails, as a model that stops answering does.
async function coachThenFails(mode = {}) {
  const state = { fail: false }
  const stubbed = await backendStub({
    ...mode,
    coach: (_body, send) => (state.fail
      ? send({ detail: 'provider_unavailable' }, 502)
      : send({ status: 'ok', fallback: false, dropped: 0, open_questions: [], rewrite: REWRITE, suggestions: [] })),
  })
  return { ...stubbed, state }
}
const failures = () => log.warning.filter(item => /Prompt Coach failed/.test(item.message))

test('fix_02 a failed Coach request on an analysis used again is said in a warning', async () => {
  reset()
  const { server, analyser, state } = await coachThenFails()
  try {
    await analyser.improveInEditor('rewrite')
    state.fail = true
    editor.document.text = 'write something about dogs'
    await analyser.improveInEditor('rewrite')
    assert.equal(failures().length, 1, 'the failure was not said')
    assert.match(failures()[0].message, /could not be reached or failed/)
    vscode.env.clipboard.text = 'write something about dogs'
    await analyser.coachClipboard()
    assert.equal(failures().length, 2, 'Coach the clipboard failed in silence')
    assert.equal(vscode.env.clipboard.text, 'write something about dogs')
  } finally {
    await server.close()
  }
})

test('fix_02 a failed Coach request on an analysis is said; a cancelled question adds no failure', async () => {
  reset()
  const { server, analyser, state } = await coachThenFails()
  try {
    vscode.env.clipboard.text = 'write something about dogs'
    const result = await analyser.fromClipboard()
    ui.quickPick = items => items.find(item => item.mode === 'rewrite')
    state.fail = true
    await analyser.coachResult(result.analysis.id)
    assert.equal(failures().length, 1)
    ui.warning = () => undefined // the question before sending is answered with Cancel
    await analyser.coachResult(result.analysis.id)
    assert.equal(failures().length, 1, 'a cancel is not a failure')
  } finally {
    await server.close()
  }
})

test('fix_03 a second Improve that fails leaves the waiting proposal, and Apply still applies it', async () => {
  reset()
  const { server, analyser, state } = await coachThenFails()
  try {
    config.improveApply = 'diff'
    await analyser.improveInEditor('rewrite') // the notice is ignored, so the diff waits
    state.fail = true
    await analyser.improveInEditor('rewrite')
    assert.equal(editor.document.text, 'write something about dogs')
    await analyser.applyImprovement()
    assert.equal(editor.document.text, REWRITE, 'the waiting proposal was lost')
  } finally {
    await server.close()
  }
})

test('fix_03 Tips asked from the analysis leave the waiting proposal', async () => {
  reset()
  const { server, analyser } = await backendStub()
  try {
    config.improveApply = 'diff'
    await analyser.improveInEditor('rewrite') // the notice is ignored, so the diff waits
    ui.quickPick = items => items.find(item => item.mode === 'tips')
    await analyser.coachResult()
    await analyser.applyImprovement()
    assert.equal(editor.document.text, REWRITE, 'Tips took the waiting proposal away')
  } finally {
    await server.close()
  }
})

// A waiting proposal, then a newer rewrite asked from the same analysis. The tabs stand for the diffs VS Code holds open.
async function newerProposal(answer) {
  reset()
  const newer = 'Write a one-page report about cats.'
  let rewrite = REWRITE
  const stubbed = await backendStub({ coach: (_body, send) => send({ status: 'ok', fallback: false, dropped: 0, open_questions: [], rewrite, suggestions: [] }) })
  config.improveApply = 'diff'
  const diffs = () => log.executed.filter(call => call[0] === 'vscode.diff').map(call => ({ input: { original: call[1], modified: call[2] } }))
  const closed = []
  vscode.window.tabGroups = {
    get all() {
      return [{ tabs: diffs().filter(tab => !closed.includes(tab.input.modified.path)) }]
    },
    async close(tabs) {
      closed.push(...[tabs].flat().map(tab => tab.input.modified.path))
    },
  }
  await stubbed.analyser.improveInEditor('rewrite') // the notice is ignored, so the diff waits
  rewrite = newer
  ui.quickPick = items => items.find(item => item.mode === 'rewrite')
  ui.info = message => (/improved text ready/.test(message) ? answer : undefined)
  const done = async () => {
    vscode.window.tabGroups = { all: [], async close() {} }
    await stubbed.server.close()
  }
  return { ...stubbed, newer, closed, diffs, done }
}

test('fix_03 a new proposal that was not shown leaves the waiting one: Apply writes what the diff shows', async () => {
  const { analyser, done } = await newerProposal(undefined)
  try {
    await analyser.coachResult()
    await analyser.applyImprovement()
    assert.equal(editor.document.text, REWRITE, 'Apply wrote a text that no diff showed')
  } finally {
    await done()
  }
})

test('fix_03 showing a new proposal closes the earlier diff, and Apply writes the new one', async () => {
  const { analyser, newer, closed, diffs, done } = await newerProposal('Show diff')
  try {
    await analyser.coachResult()
    assert.equal(diffs().length, 2)
    assert.deepEqual(closed, [diffs()[0].input.modified.path], 'the earlier diff is still open')
    await analyser.applyImprovement()
    assert.equal(editor.document.text, newer)
  } finally {
    await done()
  }
})

test('fix_03 a second Improve closes the earlier diff', async () => {
  const { analyser, closed, diffs, done } = await newerProposal(undefined)
  try {
    await analyser.improveInEditor('rewrite')
    assert.deepEqual(closed, [diffs()[0].input.modified.path])
  } finally {
    await done()
  }
})

test('fix_03 Apply and Dismiss show only on a Coach diff', () => {
  const menu = require('../package.json').contributes.menus['editor/title']
  for (const command of ['adaptai.applyImprovement', 'adaptai.dismissImprovement']) {
    assert.match(menu.find(item => item.command === command).when, /resourceScheme == adaptai-coach/, command)
  }
})

test('fix_04 after a failed or cancelled Coach request no earlier text is offered', async () => {
  reset()
  const { server, analyser, state } = await coachThenFails()
  try {
    vscode.env.clipboard.text = 'write something about dogs'
    const result = await analyser.fromClipboard()
    ui.quickPick = items => items.find(item => item.mode === 'rewrite')
    const offered = () => log.info.filter(message => /improved text ready/.test(message)).length
    await analyser.coachResult(result.analysis.id)
    assert.equal(offered(), 1)
    state.fail = true
    await analyser.coachResult(result.analysis.id)
    assert.equal(offered(), 1, 'the earlier text was offered after a failure')
    state.fail = false
    ui.warning = () => undefined
    await analyser.coachResult(result.analysis.id)
    assert.equal(offered(), 1, 'the earlier text was offered after a cancel')
  } finally {
    await server.close()
  }
})

test('fix_01 Retry after a failed Improve only analyses, so its question announces no Coach request', async () => {
  reset()
  let fail = true
  const { server, analyser } = await backendStub({ analyze: (_body, send) => (fail ? send({ detail: 'provider_unavailable' }, 502) : send(fixture())) })
  try {
    await analyser.improveInEditor('rewrite')
    assert.match(log.warning.at(-1).message, /sent twice/)
    fail = false
    const asked = log.warning.length
    await analyser.retry()
    assert.equal(log.warning.length, asked + 1)
    assert.doesNotMatch(log.warning.at(-1).message, /sent twice/)
    assert.equal(bodies(server, '/api/prompt-coach').length, 0)
  } finally {
    await server.close()
  }
})

test('imp_02 a mode named by the caller (a key binding or a script) is used without asking', async () => {
  reset()
  const { server, analyser } = await backendStub()
  try {
    await analyser.improveInEditor('edits')
    assert.equal(log.quickPicks.length, 0, 'it asked although the mode was given')
    assert.equal(bodies(server, '/api/prompt-coach').at(-1).mode, 'edits')
    await analyser.improveInEditor({ scheme: 'file' }) // a menu passes a Uri: not a mode, so it asks
    assert.equal(log.quickPicks.length, 1)
  } finally {
    await server.close()
  }
})

test('fix_03 Apply on the notice of a replaced proposal writes nothing and says so', async () => {
  reset()
  const { server, analyser } = await backendStub()
  try {
    config.improveApply = 'diff'
    const notices = []
    ui.info = message => (/apply the improved prompt/.test(message) ? new Promise(resolve => notices.push(resolve)) : undefined)
    const first = analyser.improveInEditor('rewrite')
    while (notices.length < 1) await new Promise(resolve => setTimeout(resolve, 10))
    const second = analyser.improveInEditor('rewrite')
    while (notices.length < 2) await new Promise(resolve => setTimeout(resolve, 10))
    notices[0]('Apply')
    await first
    assert.equal(editor.document.text, 'write something about dogs')
    assert.match(log.info.at(-1), /nothing was applied/i)
    notices[1](undefined)
    await second
  } finally {
    await server.close()
  }
})

test('fix_04 after a failed Coach request the panel and the analysis offer no earlier text', async () => {
  reset()
  const { server, analyser, state } = await coachThenFails()
  try {
    vscode.env.clipboard.text = 'write something about dogs'
    const result = await analyser.fromClipboard()
    ui.quickPick = items => items.find(item => item.mode === 'rewrite')
    await analyser.coachResult(result.analysis.id)
    state.fail = true
    await analyser.coachResult(result.analysis.id)
    const shown = require('../dist/dashboard.js').richResult(result)
    assert.match(shown.coachError, /Prompt Coach failed/)
    assert.equal(shown.coachCard, undefined, 'the panel offers the earlier proposal')
    assert.equal(result.improved, undefined)
  } finally {
    await server.close()
  }
})

test('fix_04 a notice acts on the proposal it announced, also after a later request failed', async () => {
  reset()
  const { server, analyser, state } = await coachThenFails()
  try {
    vscode.env.clipboard.text = 'write something about dogs'
    const result = await analyser.fromClipboard()
    ui.quickPick = items => items.find(item => item.mode === 'rewrite')
    let press
    ui.info = message => (/improved text ready/.test(message) && !press ? new Promise(resolve => (press = resolve)) : undefined)
    const first = analyser.coachResult(result.analysis.id)
    while (!press) await new Promise(resolve => setTimeout(resolve, 10))
    state.fail = true
    await analyser.coachResult(result.analysis.id)
    press('Copy')
    await first
    assert.equal(vscode.env.clipboard.text, REWRITE)
  } finally {
    await server.close()
  }
})

// ---- the Coach when its model cannot answer -----------------------------------------------------

const OWN = { id: 'own-1', provider: 'openrouter', label: 'My OpenRouter', model: '', external: true, source: 'user' }
const GENERAL = { status: 'ok', fallback: true, dropped: 0, open_questions: [], rewrite: null, suggestions: [{ dimension: 'context', kind: 'question', title: 'General', rationale: 'r', quote: null, replacement: null }] }
const BETTER = { ...GENERAL, fallback: false, rewrite: REWRITE }

async function limitedCoach({ pick, reason = 'provider_rate_limit', second = BETTER, status = 200 }) {
  reset()
  const sent = []
  const offered = []
  const { server, analyser } = await backendStub({
    options: { ...OPTIONS, options: [...OPTIONS.options, OWN] },
    coach: (body, send) => (sent.push(body), body.configuration_id ? send(second, status) : send({ ...GENERAL, fallback_reason: reason })),
  })
  const original = vscode.window.showQuickPick
  vscode.window.showQuickPick = async items => (offered.push(items.map(item => item.label)), pick(items))
  try {
    const result = await analyser.fromEditor({ wholeFile: true })
    await analyser.coach(result, 'rewrite', true)
    return { sent, offered, coach: result.coach }
  } finally {
    vscode.window.showQuickPick = original
    await server.close()
  }
}

test('a rate limited Coach offers the other models and asks only the Coach again', async () => {
  const { sent, offered, coach } = await limitedCoach({ pick: items => items[0] })
  assert.deepEqual(offered, [['openai/gpt-oss-20b', 'mistralai/mistral-nemo', 'google/gemini-2.5-flash-lite']])
  assert.equal(sent.length, 2)
  assert.equal(sent[1].configuration_id, 'own-1')
  assert.equal(sent[1].model, 'openai/gpt-oss-20b')
  assert.equal(sent[1].allow_external, true)
  assert.equal(coach.fallback, false)
})

test('Escape keeps the general suggestions and sends nothing more', async () => {
  const { sent, coach } = await limitedCoach({ pick: () => undefined })
  assert.equal(sent.length, 1)
  assert.equal(coach.fallback, true)
})

test('a second model that fails too is not offered again', async () => {
  const { sent, offered, coach } = await limitedCoach({ pick: items => items[0], second: { detail: 'provider_not_configured' }, status: 409 })
  assert.equal(sent.length, 2)
  assert.equal(offered.length, 1)
  assert.equal(coach.fallback, true)
})

test('an invalid answer does not offer another model', async () => {
  const { sent, offered } = await limitedCoach({ pick: items => items[0], reason: 'invalid_provider_output' })
  assert.equal(offered.length, 0)
  assert.equal(sent.length, 1)
})

// ---- the analysis when the project's model cannot answer ----------------------------------------

async function limitedAnalysis({ pick, detail = 'provider_rate_limit' }) {
  reset()
  const sent = []
  const offered = []
  const { server, analyser } = await backendStub({
    options: { ...OPTIONS, options: [...OPTIONS.options, OWN] },
    analyze: (body, send) => {
      sent.push(body)
      if (body.configuration_id !== 'own-1') return send({ detail }, 429)
      return send(fixture({ provider: 'openrouter', assessment_model: body.model, configuration_id: 'own-1' }))
    },
  })
  const original = vscode.window.showQuickPick
  vscode.window.showQuickPick = async items => (offered.push(items.map(item => item.label)), pick(items))
  try {
    const result = await analyser.fromEditor({ wholeFile: true })
    return { sent, offered, result }
  } finally {
    vscode.window.showQuickPick = original
    await server.close()
  }
}

test('a rate limited analysis offers the other models and uses the picked one', async () => {
  const { sent, offered, result } = await limitedAnalysis({ pick: items => items[1] })
  assert.deepEqual(offered, [['openai/gpt-oss-20b', 'mistralai/mistral-nemo', 'google/gemini-2.5-flash-lite']])
  assert.equal(sent.length, 2)
  assert.equal(sent[1].model, 'mistralai/mistral-nemo')
  assert.equal(sent[1].allow_external, true)
  assert.equal(result.analysis.assessment_model, 'mistralai/mistral-nemo')
})

test('Escape on the model list sends the request nowhere else', async () => {
  const { sent, result } = await limitedAnalysis({ pick: () => undefined })
  assert.equal(sent.length, 1)
  assert.equal(result, undefined)
})

test('a failure another model cannot fix offers no list', async () => {
  const { sent, offered } = await limitedAnalysis({ pick: items => items[0], detail: 'invalid_provider_output' })
  assert.equal(offered.length, 0)
  assert.equal(sent.length, 1)
})

