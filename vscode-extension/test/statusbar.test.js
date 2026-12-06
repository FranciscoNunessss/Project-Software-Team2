// The status bar item. Requirements SBR-01 to SBR-03 of docs/vscode-extension.md.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { installVscode } = require('./helpers')

const { vscode } = installVscode({})
const items = []
vscode.StatusBarAlignment = { Left: 1, Right: 2 }
vscode.ThemeColor = class {
  constructor(id) {
    this.id = id
  }
}
vscode.MarkdownString = class {
  constructor(value) {
    this.value = value
  }
}
vscode.window.createStatusBarItem = () => {
  const item = { show() {}, dispose() {} }
  items.push(item)
  return item
}
const { StatusBar } = require('../dist/statusbar.js')
const { ApiError } = require('../dist/backend.js')

const SIGNED_IN = { url: 'http://127.0.0.1:8000', auth: 'token', online: true, email: 'a@b.c', rejected: false }

/** A backend that answers the two learning endpoints with `answers`; a missing one is a 404. */
function setup(status = SIGNED_IN, answers = {}) {
  const calls = []
  const state = { status, answers }
  const backend = {
    status: async () => state.status,
    api: async url => {
      calls.push(url)
      const answer = state.answers[url]
      if (answer === undefined) throw new ApiError(404, 'not found')
      if (answer instanceof Error) throw answer
      return answer
    },
  }
  const bar = new StatusBar(backend, () => {})
  const item = items.at(-1)
  const refresh = async () => {
    await bar.refresh()
    await bar.learned
  }
  return { bar, item, calls, state, refresh }
}
const learning = (level, pending, tasks = 8) => ({ '/api/progress/indicators': { overall_level: level, tasks }, '/api/progress/feedback': { pending_count: pending } })

test('sbr_01 signed in: the level and the number of tasks without feedback are shown', async t => {
  const f = setup(SIGNED_IN, learning(3, 2))
  t.after(() => f.bar.dispose())
  await f.refresh()
  assert.equal(f.item.text, '$(sparkle) AdaptAI · Proficient · $(checklist) 2')
  assert.match(f.item.tooltip.value, /Level: Proficient/)
  assert.match(f.item.tooltip.value, /2 tasks without feedback/)
})

test('sbr_01 no level yet and nothing to answer: only the name; one task is written in the singular', async t => {
  const f = setup(SIGNED_IN, learning(null, 0, 2))
  t.after(() => f.bar.dispose())
  await f.refresh()
  assert.equal(f.item.text, '$(sparkle) AdaptAI')
  f.state.answers = learning(null, 1, 2)
  await f.refresh()
  assert.equal(f.item.text, '$(sparkle) AdaptAI · $(checklist) 1')
  assert.match(f.item.tooltip.value, /1 task without feedback/)
})

test('sbr_02 a click opens the Progress tab', async t => {
  const f = setup()
  t.after(() => f.bar.dispose())
  assert.equal(f.item.command, 'adaptai.openProgress')
  const source = fs.readFileSync(path.join(__dirname, '../src/extension.ts'), 'utf8')
  assert.match(source, /registerCommand\('adaptai\.openProgress', \(\) => dashboard\.open\('progress'\)\)/)
})

test('sbr_03 signed out, rejected or offline: nothing is asked and only the connection state shows', async t => {
  const f = setup(SIGNED_IN, learning(4, 5))
  t.after(() => f.bar.dispose())
  await f.refresh()
  for (const [status, text] of [
    [{ ...SIGNED_IN, auth: 'none', email: null }, '$(sparkle) AdaptAI'],
    [{ ...SIGNED_IN, email: null, rejected: true }, '$(sparkle) AdaptAI'],
    [{ ...SIGNED_IN, online: false, email: null }, '$(warning) AdaptAI'],
  ]) {
    f.state.status = status
    f.calls.length = 0
    await f.refresh()
    assert.equal(f.item.text, text)
    assert.deepEqual(f.calls, [])
    assert.doesNotMatch(f.item.tooltip.value, /Level|without feedback/)
  }
})

test('sbr_03 an older backend or a failed request shows no error and no old number of another account', async t => {
  const f = setup(SIGNED_IN, learning(2, 3))
  t.after(() => f.bar.dispose())
  await f.refresh()
  f.state.status = { ...SIGNED_IN, email: 'other@b.c' }
  f.state.answers = {}
  await f.refresh()
  assert.equal(f.item.text, '$(sparkle) AdaptAI')
  assert.equal(f.item.backgroundColor, undefined)
  f.state.answers = { '/api/progress/indicators': new Error('boom'), '/api/progress/feedback': { pending_count: 4 } }
  await f.refresh()
  assert.equal(f.item.text, '$(sparkle) AdaptAI · $(checklist) 4')
})

test('sbr_03 an answer that arrives after the sign-out is not shown', async t => {
  let release
  const f = setup(SIGNED_IN, {})
  t.after(() => f.bar.dispose())
  f.state.answers = { '/api/progress/feedback': new Promise(resolve => (release = resolve)) }
  await f.bar.refresh()
  const slow = f.bar.learned
  f.state.status = { ...SIGNED_IN, auth: 'none', email: null }
  await f.refresh()
  release({ pending_count: 9 })
  await slow
  assert.equal(f.item.text, '$(sparkle) AdaptAI')
})
