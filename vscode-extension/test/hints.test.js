// The Coach hint in the editor (release plan UX4). Requirements HNT-01 to HNT-03 of docs/vscode-extension.md.
const test = require('node:test')
const assert = require('node:assert/strict')
const manifest = require('../package.json')
const { installVscode, fixture } = require('./helpers')

const config = {}
const { vscode, log, editor } = installVscode(config)
const items = []
vscode.StatusBarAlignment = { Left: 1, Right: 2 }
vscode.window.createStatusBarItem = () => {
  const item = { visible: false, show() { this.visible = true }, hide() { this.visible = false }, dispose() {} }
  items.push(item)
  return item
}
const listeners = []
const listen = callback => (listeners.push(callback), { dispose() {} })
vscode.window.onDidChangeTextEditorSelection = listen
vscode.window.onDidChangeActiveTextEditor = listen
vscode.workspace.onDidChangeConfiguration = listen

const { missingParts, EditorHint } = require('../dist/hints.js')
const { Analyser } = require('../dist/analyse.js')

const ALL = ['expected result', 'constraints', 'how to check it']

test('hnt_01 the fixed rules name what seems to be missing, in English and in Portuguese', () => {
  assert.deepEqual(missingParts('Write a parser for the log file'), ALL)
  assert.deepEqual(missingParts('Escreve um programa para ler o ficheiro de registos'), ALL)
  assert.deepEqual(missingParts('Write a parser that returns a list of errors. Do not add dependencies. Check it with the sample file.'), [])
  assert.deepEqual(missingParts('Escreve um leitor que devolve a lista de erros, sem novas dependências, e confirma com um teste.'), [])
  assert.deepEqual(missingParts('Write a parser that must not change the public API'), ['expected result', 'how to check it'])
  assert.deepEqual(missingParts('Preciso de uma tabela como resultado do ficheiro'), ['constraints', 'how to check it'])
})

test('hnt_01 a few words or no text give no hint', () => {
  for (const text of ['', '   ', 'parser', 'the log']) assert.deepEqual(missingParts(text), [])
})

function open(languageId = 'markdown', scheme = 'file', path = '/work/prompt.md') {
  editor.document.languageId = languageId
  editor.document.uri = { scheme, path }
  return editor
}
function select(text) {
  editor.selectedText = text
  editor.selection.isEmpty = !text
}

test('hnt_01 a selection in a prompt shows the hint in the status bar, and nothing is sent', t => {
  const hint = new EditorHint()
  t.after(() => hint.dispose())
  const item = items.at(-1)
  open()
  select('Write a parser for the log file')
  hint.update(editor)
  assert.equal(item.visible, true)
  assert.equal(item.text, '$(lightbulb) Prompt: missing expected result, constraints, how to check it')
  assert.equal(item.command, 'adaptai.improvePrompt')
  assert.match(item.tooltip, /Nothing was sent/)
  assert.deepEqual(log.executed, [])
  for (const [languageId, scheme] of [['plaintext', 'file'], ['typescript', 'untitled']]) {
    open(languageId, scheme)
    hint.update(editor)
    assert.equal(item.visible, true, `${languageId} ${scheme}`)
  }
})

test('hnt_01 no hint in code, in AdaptAI documents, in files with secrets, without a selection or when nothing is missing', t => {
  const hint = new EditorHint()
  t.after(() => hint.dispose())
  const item = items.at(-1)
  select('Write a parser for the log file')
  for (const [languageId, scheme, path] of [['typescript', 'file', '/work/a.ts'], ['markdown', 'adaptai-analysis', '/a.md'], ['plaintext', 'file', '/work/.env']]) {
    open('markdown')
    hint.update(editor)
    open(languageId, scheme, path)
    hint.update(editor)
    assert.equal(item.visible, false, path)
  }
  open()
  for (const text of ['', 'Write a parser that returns a list, without dependencies, and test it.']) {
    select(text)
    hint.update(editor)
    assert.equal(item.visible, false)
  }
  hint.update(undefined)
  assert.equal(item.visible, false)
})

test('hnt_02 the Coach list shows the same missing parts, or the dimensions the analysis scored low', async () => {
  const analyser = new Analyser({ onDidChangeSession: () => ({}) })
  vscode.window.showQuickPick = async (list, options) => void log.quickPicks.push({ items: list, options })
  open()
  select('Write a parser for the log file')
  await analyser.improveInEditor()
  assert.match(log.quickPicks.at(-1).options.placeHolder, /^Missing: expected result, constraints, how to check it\. How should/)
  const analysis = fixture()
  analysis.profile.request_quality = { objective: { score: 2, reason: '' }, context: { score: 0, reason: '' }, constraints: { score: 1, reason: '' }, risks: { score: null, reason: '' } }
  analyser.results.set('a1', { task: 'Write a parser for the log file', analysis })
  await analyser.improveInEditor()
  assert.match(log.quickPicks.at(-1).options.placeHolder, /^Analysis: missing Context you gave; partial Constraints\. How should/)
  select('Another request about the log file')
  await analyser.improveInEditor()
  assert.match(log.quickPicks.at(-1).options.placeHolder, /^Missing: /, 'a different text uses the local rules')
})

test('hnt_03 the setting turns the hint off, in the status bar and in the Coach list; it is on by default', async t => {
  assert.equal(manifest.contributes.configuration.properties['adaptai.editorHints'].default, true)
  const hint = new EditorHint()
  t.after(() => hint.dispose())
  const item = items.at(-1)
  open()
  select('Write a parser for the log file')
  config.editorHints = false
  hint.update(editor)
  assert.equal(item.visible, false)
  const analyser = new Analyser({ onDidChangeSession: () => ({}) })
  vscode.window.showQuickPick = async (list, options) => void log.quickPicks.push({ items: list, options })
  await analyser.improveInEditor()
  assert.equal(log.quickPicks.at(-1).options.placeHolder, 'How should the Prompt Coach help with the selected text?')
  delete config.editorHints
  hint.update(editor)
  assert.equal(item.visible, true)
})
