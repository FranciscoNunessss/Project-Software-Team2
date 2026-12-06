// The welcome walkthrough (release plan UX3). Requirement WLK-01 of docs/vscode-extension.md.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const manifest = require('../package.json')

const root = path.join(__dirname, '..')
const walkthrough = (manifest.contributes.walkthroughs ?? []).find(item => item.id === 'adaptai.welcome')

test('wlk_01 four steps, in order: sign in, first analysis, Prompt Coach, My progress', () => {
  assert.ok(walkthrough, 'the walkthrough is contributed')
  assert.deepEqual(walkthrough.steps.map(step => step.id), ['signIn', 'firstAnalysis', 'coach', 'progress'])
  for (const step of walkthrough.steps) assert.ok(step.title && step.description, step.id)
})

test('wlk_01 each button runs a command of the extension, and that command completes the step', () => {
  const commands = new Set(manifest.contributes.commands.map(item => item.command))
  for (const step of walkthrough.steps) {
    const buttons = [...step.description.matchAll(/\[[^\]]+\]\(command:([\w.]+)\)/g)].map(match => match[1])
    assert.ok(buttons.length >= 1, `${step.id} has a button`)
    for (const command of buttons) {
      assert.ok(commands.has(command), `${command} is a command`)
      assert.ok(step.completionEvents.includes(`onCommand:${command}`), `${command} completes ${step.id}`)
    }
  }
})

test('wlk_01 each step has its text, and the text is packaged', () => {
  const ignored = fs.readFileSync(path.join(root, '.vscodeignore'), 'utf8')
  assert.doesNotMatch(ignored, /^media/m)
  for (const step of walkthrough.steps) {
    const text = fs.readFileSync(path.join(root, step.media.markdown), 'utf8')
    assert.ok(text.trim().startsWith('## '), step.id)
  }
})
