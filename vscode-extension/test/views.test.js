// One side panel (release plan UX1). Requirements VIEW-01 to VIEW-03 of docs/vscode-extension.md.
const test = require('node:test')
const assert = require('node:assert/strict')
const { installVscode, fixture } = require('./helpers')
const manifest = require('../package.json')

const { log } = installVscode({ backendUrl: 'http://127.0.0.1:1' })
const { Dashboard } = require('../dist/dashboard.js')

const posted = []
const asked = []
let outcome
const analyser = {
  onDidAnalyse: () => ({}),
  results: new Map(), forgetRequest() {},
  lastError: undefined,
  fromEditor: async options => run('editor', options),
  fromClipboard: async (thenCoach, quiet) => run('clipboard', { thenCoach, quiet }),
}
function run(kind, options) {
  asked.push([kind, options])
  return outcome(kind)
}
const backend = { auth: 'token', managing: false, urlProblem: undefined, url: 'http://127.0.0.1:1', onDidChangeSession: () => ({}), status: async () => ({ email: 'a@b.c', online: true }), api: async () => ({}) }
const dash = new Dashboard(backend, analyser, { current: undefined, list: async () => [], setCurrent: async () => undefined }, {})
dash.preload = () => Promise.resolve()
dash.resolveWebviewView({ visible: true, webview: { options: {}, html: '', cspSource: 'csp', postMessage: async message => void posted.push(message), onDidReceiveMessage: () => ({}) }, onDidChangeVisibility: () => ({}), onDidDispose: () => ({}) })
let html
{
  const view = { webview: { cspSource: 'csp', onDidReceiveMessage: () => {} }, onDidChangeVisibility: () => {}, onDidDispose: () => {} }
  const other = new Dashboard({ auth: 'none', onDidChangeSession: () => {} }, { onDidAnalyse: () => {}, results: new Map(), forgetRequest() {} }, {}, {})
  other.resolveWebviewView(view)
  html = view.webview.html
}
test.beforeEach(() => {
  posted.length = 0
  asked.length = 0
  log.executed.length = 0
  analyser.results.clear()
  analyser.lastError = undefined
  outcome = async () => undefined
})

test('view_01 Analyse, Chat and Progress are the main tabs; the others are secondary', () => {
  const nav = html.match(/<nav[^>]*id="nav"[^>]*>([\s\S]*?)<\/nav>/)[1]
  const buttons = [...nav.matchAll(/<button([^>]*)>([^<]*)<\/button>/g)].map(m => [m[2], m[1].match(/data-tab="(\w+)"/)[1], /class="second"/.test(m[1])])
  assert.deepEqual(buttons, [
    ['Analyse', 'analysis', false],
    ['Chat', 'analyse', false],
    ['Progress', 'progress', false],
    ['Team', 'team', true],
    ['Profile', 'profile', true],
    ['LLM config', 'models', true],
    ['Shortcuts', 'shortcuts', true],
  ])
  const views = manifest.contributes.views.adaptai
  assert.deepEqual(views.map(v => v.id), ['adaptai.home'])
  assert.equal(manifest.contributes.viewsContainers.activitybar[0].id, 'adaptai')
})

test('view_02 the selection, the file and the clipboard are analysed in the tab, without opening a document', async () => {
  await dash.handle({ type: 'tab', tab: 'analysis' })
  outcome = async () => {
    const result = { task: 'x', analysis: fixture(), truncated: false, at: 'now', source: 'selection', coachAvailable: false }
    analyser.results.set('a1', result)
    return result
  }
  for (const source of ['selection', 'file', 'clipboard']) await dash.handle({ type: 'analyseFrom', source })
  assert.deepEqual(asked, [
    ['editor', { quiet: true }],
    ['editor', { wholeFile: true, quiet: true }],
    ['clipboard', { thenCoach: false, quiet: true }],
  ])
  const shown = posted.findLast(m => m.type === 'data' && m.tab === 'analysis' && m.last)
  assert.equal(shown.last.id, 'a1')
  assert.equal(shown.analysing, false)
})

test('view_02 the Coach on the selection is the editor Coach; an unknown source does nothing', async () => {
  await dash.handle({ type: 'analyseFrom', source: 'coach' })
  assert.deepEqual(log.executed, [['adaptai.improvePrompt']])
  await dash.handle({ type: 'analyseFrom', source: 'workbench.action.quit' })
  assert.deepEqual(log.executed, [['adaptai.improvePrompt']])
  assert.deepEqual(asked, [])
})

test('view_02 a failed analysis says why in the tab; nothing to analyse leaves no old failure; one at a time', async () => {
  outcome = async () => void (analyser.lastError = 'The model is not reachable.')
  await dash.handle({ type: 'analyseFrom', source: 'clipboard' })
  assert.equal(posted.findLast(m => m.type === 'assistantState').data.analysisError, 'The model is not reachable.')
  outcome = async () => undefined
  await dash.handle({ type: 'analyseFrom', source: 'clipboard' })
  assert.equal(posted.findLast(m => m.type === 'assistantState').data.analysisError, undefined)
  asked.length = 0
  let release
  outcome = () => new Promise(resolve => (release = resolve))
  const first = dash.handle({ type: 'analyseFrom', source: 'selection' })
  await dash.handle({ type: 'analyseFrom', source: 'file' })
  assert.equal(asked.length, 1)
  release()
  await first
})

test('view_03 the commands that open the page open the matching tab', () => {
  const source = require('node:fs').readFileSync(require('node:path').join(__dirname, '../src/extension.ts'), 'utf8')
  assert.match(source, /registerCommand\('adaptai\.openAnalyse', \(\) => dashboard\.open\('analysis'\)\)/)
  assert.match(source, /registerCommand\('adaptai\.openProgress', \(\) => dashboard\.open\('progress'\)\)/)
  for (const command of ['adaptai.openAnalyse', 'adaptai.openProgress']) assert.ok(manifest.contributes.commands.some(c => c.command === command), command)
})
