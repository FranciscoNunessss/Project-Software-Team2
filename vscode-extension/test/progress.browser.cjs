// My progress and the disputes in a real browser (PRG-01 to PRG-05 of docs/vscode-extension.md).
// Run with `pnpm run test:page`.
const assert = require('node:assert/strict')
const { chromium } = require('../../e2e/node_modules/@playwright/test')
const { installVscode, fixture } = require('./helpers')
const { vscode } = installVscode({})
vscode.extensions = { getExtension: () => ({ packageJSON: { contributes: { commands: [], keybindings: [] } } }) }
const { Dashboard, richResult } = require('../dist/dashboard')
const { learningView } = require('../dist/learning')
const dash = new Dashboard({ auth: 'none', onDidChangeSession: () => {} }, { results: new Map(), onDidAnalyse: () => {} }, {}, {})
const view = { webview: { cspSource: 'https://synthetic.invalid', onDidReceiveMessage: () => {} }, onDidChangeVisibility: () => {}, onDidDispose: () => {} }
dash.resolveWebviewView(view)

const dimension = level => ({ level, level_raw: level, tasks: level ? 6 : 0, confidence: level ? 'medium' : null, confidence_reasons: [] })
const indicators = {
  tasks: 8, assessed_tasks: 8, overall_level: 3,
  dimensions: { objective: dimension(4), context: dimension(2), constraints: dimension(3), risks: dimension(null), ambiguity: dimension(1), success_criteria: dimension(2), audience_format: dimension(3) },
  patterns: [{ code: 'missing_dimension', kind: 'improve', hits: 3, window: 5, dimension: 'success_criteria', level_from: null, level_to: null, caveat: null }],
  range: { last: null, days: null }, feedback: { answered: 4, solved: 3 }, previous: null,
}
const goal = { week: 'w', goal: { code: 'state_success_criteria', target: 3, progress: 1, met: false, chosen: true }, alternatives: [] }
const inbox = { pending: [{ analysis_id: 'a1', title: 'Parse a very long log file name that goes on and on', created_at: '2026-11-29T10:00:00Z' }], pending_count: 1 }
const data = surface => ({ type: 'data', tab: 'progress', mine: learningView(surface, indicators, goal, inbox), activity: [], pending: [], sessions: [], progress: null, dashboard: null, outcomes: null, learning: null, coaching: null })

;(async () => {
  const browser = await chromium.launch({ headless: true })
  const failures = []
  async function check(name, width, run) {
    const page = await browser.newPage({ viewport: { width, height: 800 } })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    try {
      await page.evaluate(() => {
        window.__sent = []
        window.acquireVsCodeApi = () => ({ postMessage: message => window.__sent.push(message), getState: () => ({}), setState: () => {} })
      })
      await page.setContent(view.webview.html)
      const post = async message => {
        await page.evaluate(message => window.dispatchEvent(new MessageEvent('message', { data: message })), message)
        await page.evaluate(() => new Promise(requestAnimationFrame))
      }
      await page.click('[data-tab="progress"]')
      await run(page, post, () => page.evaluate(() => window.__sent.filter(m => !['tab', 'ready', 'selectionAsk'].includes(m.type))))
      assert.deepEqual(errors, [])
      console.log('ok   ' + name)
    } catch (error) {
      failures.push(name)
      console.error('FAIL ' + name + '\n' + error.stack)
    } finally { await page.close() }
  }
  for (const width of [300, 900]) {
    await check(`prg_01 at ${width}px the three numbers, the radar, its table, the goal and the pattern are shown and fit`, width, async (page, post) => {
      await post(data('all'))
      const text = await page.locator('#main').innerText()
      for (const part of ['Estimated savings', 'Not measured yet', 'Tasks solved', '3 of 4', 'Proficient', 'Say how you will judge the answer in 3 tasks', '1 of 3 this week', 'You left out success criteria in 3 of your last 5 tasks']) assert.ok(text.includes(part), part)
      assert.equal(await page.locator('svg.radar text').count(), 7)
      assert.equal(await page.locator('table.levels tbody tr').count(), 7)
      const clipped = await page.locator('svg.radar').evaluate(svg => {
        const { x, width } = svg.viewBox.baseVal
        return [...svg.querySelectorAll('text')].filter(t => { const b = t.getBBox(); return b.x < x || b.x + b.width > x + width }).map(t => t.textContent)
      })
      assert.deepEqual(clipped, [], 'every radar label is whole')
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false, 'no sideways scroll')
    })
  }
  await check('prg_02 the filter sends the choice and an unfiltered server shows the note and no numbers', 400, async (page, post, sent) => {
    await post(data('all'))
    await page.getByRole('button', { name: 'IDE tasks' }).click()
    assert.deepEqual(await sent(), [{ type: 'progressFilter', surface: 'ide' }])
    await post(data('ide'))
    const text = await page.locator('#main').innerText()
    assert.match(text, /cannot filter IDE tasks yet/)
    assert.doesNotMatch(text, /75%|this week/)
    assert.equal(await page.locator('svg.radar').count(), 0)
    assert.equal(await page.getByRole('button', { name: 'IDE tasks' }).getAttribute('aria-pressed'), 'true')
  })
  await check('prg_03 and prg_04 a task is answered with its reason, and the link opens the web app', 340, async (page, post, sent) => {
    await post(data('all'))
    await page.getByRole('button', { name: 'Solved', exact: true }).click()
    await page.getByLabel(/Why was it not solved/).selectOption('instructions')
    await page.getByRole('button', { name: 'Not solved' }).click()
    await page.getByRole('button', { name: 'Open the web app' }).click()
    assert.deepEqual(await sent(), [
      { type: 'feedback', id: 'a1', outcome: 'resolved' },
      { type: 'feedback', id: 'a1', outcome: 'not_resolved', reason: 'instructions' },
      { type: 'openWeb' },
    ])
  })
  await check('prg_01 the other figures stay folded until asked for, and stay open after a refresh', 600, async (page, post) => {
    await post(data('all'))
    assert.equal(await page.getByText('Choices to confirm (0)').isVisible(), false)
    await page.getByText('More figures (all tasks)').click()
    assert.equal(await page.getByText('Choices to confirm (0)').isVisible(), true)
    await post(data('all'))
    assert.equal(await page.getByText('Choices to confirm (0)').isVisible(), true)
  })
  await check('prg_01 the progress report can still be opened as a document', 600, async (page, post, sent) => {
    await post(data('all'))
    await page.getByText('More figures (all tasks)').click()
    await page.getByRole('button', { name: 'Open as a document' }).click()
    assert.deepEqual(await sent(), [{ type: 'progress' }])
  })
  await check('prg_01 a server without the learning views keeps the other figures in sight', 600, async (page, post) => {
    await post({ ...data('all'), mine: learningView('all', undefined, undefined, undefined) })
    assert.match(await page.locator('#main').innerText(), /not available from this server/)
    assert.equal(await page.getByText('Choices to confirm (0)').isVisible(), true)
  })
  await check('prg_03 a list that could not be read is not drawn as empty', 340, async (page, post) => {
    await post({ ...data('all'), mine: learningView('all', indicators, goal, undefined, { inbox: true }) })
    const text = await page.locator('#main').innerText()
    assert.match(text, /tasks without feedback could not be loaded/i)
    assert.doesNotMatch(text, /No task is waiting|Tasks without feedback \(/)
  })
  await check('prg_05 the analysis panel offers the dispute only where it is allowed', 1000, async (page, post, sent) => {
    const analysis = fixture()
    analysis.profile.request_quality = Object.fromEntries(['objective', 'context', 'constraints', 'risks', 'ambiguity', 'success_criteria', 'audience_format'].map(name => [name, { score: name === 'context' ? 0 : name === 'constraints' ? 1 : 2, reason: 'why' }]))
    analysis.request_quality_summary = { clear: 5, applicable: 7, ceilings: { constraints: 1 } }
    const last = richResult({ task: 'A request', analysis, truncated: false, at: 'now', source: 'typed text', coachAvailable: false })
    const assistant = { type: 'data', tab: 'analyse', options: [], chats: [], messages: [], chatModel: '', auto: null, assessment: null, streaming: false, analysing: false, last }
    await page.click('[data-tab="analyse"]')
    await post(assistant)
    await page.locator('.composer2 textarea').fill('A request')
    await page.locator('.composer2').getByRole('button', { name: 'Analyse' }).click()
    await post(assistant)
    assert.equal(await page.getByRole('button', { name: 'Dispute' }).count(), 1)
    assert.match(await page.locator('body').innerText(), /too short to be clear/)
    await page.getByRole('button', { name: 'Dispute' }).click()
    assert.deepEqual((await sent()).filter(m => m.type === 'dispute'), [{ type: 'dispute', id: 'a1', dimension: 'context' }])
  })
  await check('view_02 the Analyse tab analyses the typed text and the editor sources, and shows the result', 340, async (page, post, sent) => {
    const empty = { type: 'data', tab: 'analysis', analysing: false, busy: false, coachBusy: false, streaming: false }
    await page.click('[data-tab="analysis"]')
    await post(empty)
    await page.locator('#analysis-text').fill('Write a parser')
    await page.getByRole('button', { name: 'Analyse this text' }).click()
    for (const name of ['From selection', 'From file', 'From clipboard', 'Coach my selection']) await page.getByRole('button', { name }).click()
    assert.deepEqual(await sent(), [
      { type: 'analyse', text: 'Write a parser' },
      { type: 'analyseFrom', source: 'selection' },
      { type: 'analyseFrom', source: 'file' },
      { type: 'analyseFrom', source: 'clipboard' },
      { type: 'analyseFrom', source: 'coach' },
    ])
    await post({ type: 'assistantState', data: { analysing: true, busy: true } })
    assert.match(await page.locator('#main').innerText(), /Assessing/)
    const last = richResult({ task: 'Write a parser', analysis: fixture(), truncated: false, at: 'now', source: 'typed text', coachAvailable: false })
    await post({ type: 'assistantState', data: { analysing: false, busy: false, last } })
    const text = await page.locator('#main').innerText()
    assert.match(text, /GPT-OSS 20B/)
    assert.equal(await page.locator('#analysis-text').inputValue(), 'Write a parser', 'the typed text stays')
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false, 'no sideways scroll')
  })
  await check('view_02 with the Prompt Coach installed the Analyse tab still shows the result and offers it', 340, async (page, post, sent) => {
    // The Analyse tab has none of the chat's list of models, so the Coach card must not depend on it.
    const last = richResult({ task: 'Write a parser', analysis: fixture(), truncated: false, at: 'now', source: 'typed text', coachAvailable: true })
    await page.click('[data-tab="analysis"]')
    await post({ type: 'data', tab: 'analysis', analysing: false, busy: false, coachBusy: false, streaming: false, last })
    const text = await page.locator('#main').innerText()
    assert.doesNotMatch(text, /Could not display/)
    assert.match(text, /sends this task to the model that assesses your requests/)
    await page.getByRole('button', { name: 'Improve with Prompt Coach' }).click()
    assert.deepEqual((await sent()).filter(m => m.type === 'coach'), [{ type: 'coach', text: 'Write a parser', mode: 'rewrite' }])
  })
  await browser.close()
  if (failures.length) process.exit(1)
})()
