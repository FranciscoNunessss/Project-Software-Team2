// A proposed change opens in the VS Code diff and is applied in one edit only when accepted.
// Requirements APP-01 to APP-04 and APP-07 of docs/vscode-extension.md (release plan task E1). VS Code is a stand-in.
const test = require('node:test')
const assert = require('node:assert/strict')
const { installVscode } = require('./helpers')

const { vscode, log, ui } = installVscode({})
vscode.EndOfLine = { LF: 1, CRLF: 2 }
vscode.TextEditorRevealType = { InCenterIfOutsideViewport: 2 }
const { ChangeDiff, CHANGE_SCHEME } = require('../dist/changediff.js')

let edits
function fakeDocument(lines, eol = 1) {
  const document = {
    lines,
    eol,
    uri: { scheme: 'file', path: '/work/src/a.ts', toString: () => 'file:///work/src/a.ts' },
    get lineCount() { return document.lines.length },
    lineAt: i => ({ text: document.lines[i] }),
    getText: () => document.lines.join(eol === 2 ? '\r\n' : '\n'),
  }
  vscode.workspace.applyEdit = async edit => {
    edits.push(edit.change)
    const { range, text } = edit.change
    const newline = eol === 2 ? '\r\n' : '\n'
    const joined = document.lines.join(newline)
    const off = (l, c) => document.lines.slice(0, l).reduce((n, t) => n + t.length + newline.length, 0) + c
    document.lines = (joined.slice(0, off(range.a, range.b)) + text + joined.slice(off(range.c, range.d))).split(newline)
    return true
  }
  vscode.workspace.textDocuments = [document]
  vscode.workspace.openTextDocument = async () => document
  vscode.window.activeTextEditor = { document }
  return document
}

const reviewing = () => log.executed.filter(call => call[0] === 'setContext' && call[1] === 'adaptai.reviewing').at(-1)?.[2]

// Stand-in for the open tabs: every diff that was opened is a tab until it is closed.
let closed
function fakeTabs() {
  closed = []
  vscode.window.tabGroups = {
    get all() {
      const tabs = log.executed.filter(call => call[0] === 'vscode.diff').map(call => ({ input: { original: call[1], modified: call[2] } }))
      return [{ tabs: tabs.filter(tab => !closed.includes(tab.input.modified.path)) }]
    },
    close: async tab => {
      closed.push(tab.input.modified.path)
      return true
    },
  }
}
const rightOf = n => log.executed.filter(call => call[0] === 'vscode.diff')[n][2]

test.beforeEach(() => {
  fakeTabs()
  edits = []
  log.executed.length = 0
  log.info.length = 0
  log.warning.length = 0
  ui.warning = () => undefined
})

test('app_01 the proposal opens in the VS Code diff and the file is not touched', async () => {
  const document = fakeDocument(['one', 'two', 'three', 'four'])
  const diff = new ChangeDiff()
  await diff.show(1, 2, 'TWO\nTHREE', { uri: document.uri, original: 'two\nthree' })
  const open = log.executed.find(call => call[0] === 'vscode.diff')
  assert.ok(open, 'no diff was opened')
  assert.equal(open[1], document.uri, 'the left side is the file itself')
  assert.equal(open[2].scheme, CHANGE_SCHEME)
  assert.match(open[2].path, /a\.ts$/, 'the right side has the file name, so it gets the language of the file')
  assert.match(open[3], /a\.ts/)
  assert.match(open[3], /lines 2-3/)
  assert.equal(diff.provideTextDocumentContent(open[2]), 'one\nTWO\nTHREE\nfour', 'the right side is the file with the proposal in place of the selected lines')
  assert.deepEqual(document.lines, ['one', 'two', 'three', 'four'])
  assert.equal(edits.length, 0, 'the file was written before Accept')
  assert.equal(reviewing(), true)
})

test('app_02 Accept replaces the selected lines in ONE edit, closes the diff and leaves the buttons off', async () => {
  const document = fakeDocument(['one', 'two', 'three', 'four'])
  const diff = new ChangeDiff()
  await diff.show(1, 2, 'X\nY\nZ', { uri: document.uri, original: 'two\nthree' })
  const right = log.executed.find(call => call[0] === 'vscode.diff')[2]
  vscode.window.activeTextEditor = { document: { uri: right } }
  await diff.accept()
  assert.equal(edits.length, 1, 'Accept must be one edit so one Ctrl+Z undoes it')
  assert.deepEqual(document.lines, ['one', 'X', 'Y', 'Z', 'four'])
  assert.equal(reviewing(), false)
  assert.deepEqual(closed, [right.path], 'the diff stays open')
  await diff.accept()
  assert.equal(edits.length, 1)
  assert.match(log.info.at(-1), /nothing|no proposed change/i)
})

test('app_02 Accept keeps the line ends of the file', async () => {
  const document = fakeDocument(['one', 'two', 'three'], 2)
  const diff = new ChangeDiff()
  await diff.show(1, 1, 'A\nB', { uri: document.uri, original: 'two' })
  await diff.accept()
  assert.equal(document.lines.join('\r\n'), 'one\r\nA\r\nB\r\nthree')
})

test('app_02 Reject closes the diff and changes nothing', async () => {
  const document = fakeDocument(['one', 'two'])
  const diff = new ChangeDiff()
  await diff.show(1, 1, 'TWO', { uri: document.uri, original: 'two' })
  await diff.reject()
  assert.equal(edits.length, 0)
  assert.deepEqual(document.lines, ['one', 'two'])
  assert.equal(reviewing(), false)
  await diff.accept()
  assert.equal(edits.length, 0, 'a rejected proposal was accepted later')
})

test('app_03 only the selected lines are replaced, also when lines outside them changed while the diff was open', async () => {
  const document = fakeDocument(['one', 'two', 'three'])
  const diff = new ChangeDiff()
  await diff.show(1, 1, 'TWO', { uri: document.uri, original: 'two' })
  document.lines[0] = 'one EDITED'
  document.lines[2] = 'three EDITED'
  await diff.accept()
  assert.deepEqual(document.lines, ['one EDITED', 'TWO', 'three EDITED'])
})

test('app_07 selected lines that changed while the model answered: nothing is shown, Ask again reopens the question', async () => {
  const document = fakeDocument(['one', 'two CHANGED', 'three'])
  ui.warning = (_message, _options, buttons) => buttons[0]
  const diff = new ChangeDiff()
  await diff.show(1, 1, 'TWO', { uri: document.uri, original: 'two' })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(log.executed.some(call => call[0] === 'vscode.diff'), false, 'a diff was opened for stale code')
  assert.match(log.warning.at(-1).message, /changed while the model was answering/)
  assert.deepEqual(log.warning.at(-1).buttons, ['Ask again'])
  assert.ok(log.executed.some(call => call[0] === 'adaptai.suggestChange'))
})

test('app_07 selected lines that changed after the proposal: Accept does nothing and Ask again reopens the question', async () => {
  const document = fakeDocument(['one', 'two', 'three'])
  const diff = new ChangeDiff()
  await diff.show(1, 1, 'TWO', { uri: document.uri, original: 'two' })
  document.lines[1] = 'two EDITED'
  ui.warning = (_message, _options, buttons) => buttons[0]
  await diff.accept()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(edits.length, 0, 'Accept replaced code that changed')
  assert.deepEqual(document.lines, ['one', 'two EDITED', 'three'])
  assert.match(log.warning.at(-1).message, /changed since the proposal/)
  assert.deepEqual(log.warning.at(-1).buttons, ['Ask again'])
  assert.ok(log.executed.some(call => call[0] === 'adaptai.suggestChange'))
  assert.equal(reviewing(), false)
})

test('app_04 a second proposal in the same file replaces the first', async () => {
  const document = fakeDocument(['one', 'two', 'three'])
  const diff = new ChangeDiff()
  await diff.show(0, 0, 'FIRST', { uri: document.uri, original: 'one' })
  await diff.show(2, 2, 'SECOND', { uri: document.uri, original: 'three' })
  await diff.accept()
  assert.deepEqual(document.lines, ['one', 'two', 'SECOND'])
  await diff.accept()
  assert.equal(edits.length, 1)
})

test('app_04 Accept and Reject with nothing waiting say so and change nothing', async () => {
  fakeDocument(['one'])
  const diff = new ChangeDiff()
  await diff.accept()
  assert.match(log.info.at(-1), /no proposed change|nothing/i)
  await diff.reject()
  assert.equal(edits.length, 0)
})

test('app_03 a line added above while the diff is open: Accept replaces the same code, one line lower', async () => {
  const document = fakeDocument(['one', 'two', 'three', 'four'])
  const diff = new ChangeDiff()
  await diff.show(1, 2, 'X\nY', { uri: document.uri, original: 'two\nthree' })
  document.lines.unshift('zero')
  await diff.accept()
  assert.deepEqual(document.lines, ['zero', 'one', 'X', 'Y', 'four'])
  assert.equal(edits.length, 1)
})

test('app_03 lines removed above while the diff is open: Accept replaces the same code, one line higher', async () => {
  const document = fakeDocument(['zero', 'one', 'two', 'three', 'four'])
  const diff = new ChangeDiff()
  await diff.show(2, 3, 'X', { uri: document.uri, original: 'two\nthree' })
  document.lines.shift()
  await diff.accept()
  assert.deepEqual(document.lines, ['one', 'X', 'four'])
})

test('app_07 the same code twice and the lines moved: it is not clear which one, so nothing is changed', async () => {
  const document = fakeDocument(['a', 'dup', 'b', 'dup', 'c'])
  ui.warning = () => undefined
  const diff = new ChangeDiff()
  await diff.show(1, 1, 'NEW', { uri: document.uri, original: 'dup' })
  document.lines.unshift('top')
  await diff.accept()
  assert.equal(edits.length, 0)
  assert.deepEqual(document.lines, ['top', 'a', 'dup', 'b', 'dup', 'c'])
})

test('app_04 a second proposal in the same file closes the tab of the first, so it is never left against an empty text', async () => {
  const document = fakeDocument(['one', 'two', 'three'])
  const diff = new ChangeDiff()
  await diff.show(0, 0, 'FIRST', { uri: document.uri, original: 'one' })
  await diff.show(2, 2, 'SECOND', { uri: document.uri, original: 'three' })
  assert.deepEqual(closed, [rightOf(0).path])
  assert.equal(diff.provideTextDocumentContent(rightOf(1)), 'one\ntwo\nSECOND')
})

test('app_02 Accept and Reject close the diff of the proposal also when another editor is in front', async () => {
  const document = fakeDocument(['one', 'two'])
  const diff = new ChangeDiff()
  await diff.show(1, 1, 'TWO', { uri: document.uri, original: 'two' })
  await diff.accept()
  assert.deepEqual(closed, [rightOf(0).path])
  await diff.show(0, 0, 'ONE', { uri: document.uri, original: 'one' })
  await diff.reject()
  assert.deepEqual(closed, [rightOf(0).path, rightOf(1).path])
})

test('app_02 when the file cannot be written the proposal stays, so Accept can be tried again', async () => {
  const document = fakeDocument(['one', 'two'])
  const diff = new ChangeDiff()
  await diff.show(1, 1, 'TWO', { uri: document.uri, original: 'two' })
  const write = vscode.workspace.applyEdit
  vscode.workspace.applyEdit = async () => false
  await diff.accept()
  assert.deepEqual(closed, [], 'the diff was closed although nothing was written')
  assert.equal(reviewing(), true)
  vscode.workspace.applyEdit = write
  await diff.accept()
  assert.deepEqual(document.lines, ['one', 'TWO'])
  assert.deepEqual(closed, [rightOf(0).path])
})

// ---- FIX-12: another copy of the selected code --------------------------------------------------

/** A diff with a proposal for line `at` of a document with these lines. */
async function proposalFor(lines, at) {
  const document = fakeDocument(lines)
  const diff = new ChangeDiff()
  await diff.show(at, at, 'NEW', { uri: document.uri, original: lines[at] })
  return { document, diff }
}

test('fix_12 lines added above, with a copy where the selection was: nothing is written', async () => {
  const { document, diff } = await proposalFor(['a', 'dup', 'b', 'dup', 'c'], 3)
  document.lines.unshift('x', 'y') // the copy that was at line 1 is now at line 3
  await diff.accept()
  assert.equal(edits.length, 0, 'the change was written on another copy')
  assert.match(log.warning.at(-1).message, /changed since the proposal/)
})

test('fix_12 the selected copy deleted, the other one moved into its place: nothing is written', async () => {
  const { document, diff } = await proposalFor(['a', 'dup', 'b', 'dup'], 1)
  document.lines.splice(1, 2) // the selected line and the one after it
  await diff.accept()
  assert.equal(edits.length, 0, 'the change was written on another copy')
})

test('fix_12 two copies and a line above changed: nothing is written', async () => {
  const { document, diff } = await proposalFor(['a', 'dup', 'b', 'dup'], 3)
  document.lines[0] = 'a EDITED'
  await diff.accept()
  assert.equal(edits.length, 0)
})

test('fix_12 two copies and nothing above changed: the selected one is replaced', async () => {
  const { document, diff } = await proposalFor(['a', 'dup', 'b', 'dup', 'c'], 3)
  document.lines[4] = 'c EDITED'
  await diff.accept()
  assert.deepEqual(document.lines, ['a', 'dup', 'b', 'NEW', 'c EDITED'])
})

// ---- FIX-13: the proposal of the diff in front --------------------------------------------------

/** Proposals for two files; `front(n)` puts the diff of one of them in front, with the cursor on its left side. */
async function twoProposals() {
  const documents = ['a', 'b'].map(name => {
    const document = fakeDocument([`let ${name} = 1`])
    document.uri = { scheme: 'file', path: `/work/src/${name}.ts`, toString: () => `file:///work/src/${name}.ts` }
    return document
  })
  vscode.workspace.textDocuments = documents
  const written = []
  vscode.workspace.applyEdit = async edit => (written.push(edit.change.text), true)
  const diff = new ChangeDiff()
  await diff.show(0, 0, 'let a = 2', { uri: documents[0].uri, original: 'let a = 1' })
  await diff.show(0, 0, 'let b = 2', { uri: documents[1].uri, original: 'let b = 1' })
  const front = n => {
    vscode.window.activeTextEditor = { document: documents[n] }
    vscode.window.tabGroups.activeTabGroup = { activeTab: { input: { original: documents[n].uri, modified: rightOf(n) } } }
  }
  return { diff, written, front }
}

test('fix_13 Accept applies the proposal of the diff in front, with the cursor on its left side', async () => {
  const { diff, written, front } = await twoProposals()
  front(0)
  await diff.accept()
  assert.deepEqual(written, ['let a = 2'])
  assert.deepEqual(closed, [rightOf(0).path])
})

test('fix_13 Reject closes the proposal of the diff in front', async () => {
  const { diff, written, front } = await twoProposals()
  front(0)
  await diff.reject()
  assert.deepEqual(closed, [rightOf(0).path])
  assert.deepEqual(written, [])
})

test('fix_13 the button of a diff acts on that diff', async () => {
  const { diff, written } = await twoProposals()
  vscode.window.activeTextEditor = undefined
  await diff.accept(rightOf(0))
  assert.deepEqual(written, ['let a = 2'])
})

test('fix_13 a diff in front whose proposal is over applies no other one', async () => {
  const { diff, written } = await twoProposals()
  vscode.window.activeTextEditor = { document: { uri: rightOf(0) } }
  vscode.window.tabGroups.activeTabGroup = { activeTab: { input: { modified: rightOf(0) } } }
  await diff.reject()
  await diff.accept() // the tab of the rejected proposal is still the one in front
  assert.deepEqual(written, [])
  assert.match(log.info.at(-1), /no proposed change/i)
})

test('fix_13 with no proposal diff in front, Accept applies the latest one', async () => {
  const { diff, written } = await twoProposals()
  vscode.window.tabGroups.activeTabGroup = { activeTab: { input: {} } }
  vscode.window.activeTextEditor = undefined
  await diff.accept()
  assert.deepEqual(written, ['let b = 2'])
})

// ---- FIX-12: the selected lines changed after the proposal ----------------------------------------

/** Registers the diff as the extension does, and returns an edit of the document that VS Code would report. */
function watching(diff, document) {
  let changed = () => {}
  vscode.workspace.onDidCloseTextDocument = () => ({ dispose() {} })
  vscode.workspace.onDidChangeTextDocument = listener => ((changed = listener), { dispose() {} })
  diff.register()
  return (line, character, endLine, endCharacter, text, target) => {
    const contentChanges = [{ range: { start: { line, character }, end: { line: endLine, character: endCharacter } }, text }]
    if (target) return changed({ document: target, contentChanges }) // another document
    const head = document.lines[line].slice(0, character)
    const tail = document.lines[endLine].slice(endCharacter)
    document.lines.splice(line, endLine - line + 1, ...(head + text + tail).split('\n'))
    changed({ document, contentChanges })
  }
}
const twin = ['function f() {', '  return null', '}']

test('fix_12 the selected line edited, and the same code written later elsewhere: nothing is written', async () => {
  const { document, diff } = await proposalFor([...twin], 1)
  const change = watching(diff, document)
  change(1, 9, 1, 13, 'undefined')
  change(2, 1, 2, 1, '\nfunction g() {\n  return null\n}')
  await diff.accept()
  assert.equal(edits.length, 0, 'written on code that was not selected')
  assert.match(log.warning.at(-1).message, /changed since the proposal/)
})

test('fix_12 the selected line deleted, with the same code further down: nothing is written', async () => {
  const { document, diff } = await proposalFor(['a', 'dup', 'b', 'c'], 1)
  const change = watching(diff, document)
  change(3, 1, 3, 1, '\ndup')
  change(1, 0, 2, 0, '')
  await diff.accept()
  assert.equal(edits.length, 0)
})

test('fix_12 the selected line joined to the one above, then written again elsewhere: nothing is written', async () => {
  const { document, diff } = await proposalFor(['a', 'dup', 'b'], 1)
  const change = watching(diff, document)
  change(0, 1, 1, 0, '')
  change(1, 1, 1, 1, '\ndup')
  await diff.accept()
  assert.equal(edits.length, 0)
})

test('fix_12 the selected line edited and put back, after lines added above: that line is replaced', async () => {
  const { document, diff } = await proposalFor([...twin], 1)
  const change = watching(diff, document)
  change(0, 0, 0, 0, '// one\n// two\n')
  change(3, 9, 3, 13, 'zero')
  change(3, 9, 3, 13, 'null')
  change(4, 1, 4, 1, '\nfunction g() {\n  return null\n}')
  await diff.accept()
  assert.deepEqual(document.lines.slice(0, 5), ['// one', '// two', 'function f() {', 'NEW', '}'])
})

test('fix_12 changes around the selected line, in this document or another, do not stop Accept', async () => {
  const { document, diff } = await proposalFor(['a', 'dup', 'b'], 1)
  const change = watching(diff, document)
  change(0, 1, 0, 1, '\nabove')
  change(2, 3, 2, 3, '\nbelow')
  change(0, 0, 1, 1, '', { uri: { toString: () => 'file:///other.ts' } })
  await diff.accept()
  assert.deepEqual(document.lines, ['a', 'above', 'NEW', 'below', 'b'])
})

test('app_02 after the latest proposal is over, Accept reaches the one still waiting', async () => {
  const { diff, written } = await twoProposals()
  vscode.window.tabGroups.activeTabGroup = { activeTab: { input: {} } }
  vscode.window.activeTextEditor = undefined
  await diff.accept()
  await diff.accept()
  assert.deepEqual(written, ['let b = 2', 'let a = 2'])
})
