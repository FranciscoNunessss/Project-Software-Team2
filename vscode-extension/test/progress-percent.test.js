// A figure the server gives from 0 to 100 is written as it is: 1 is 1%, not 100%.
const test = require('node:test')
const assert = require('node:assert/strict')
const { installVscode } = require('./helpers')

installVscode({ backendUrl: 'http://127.0.0.1:1', webAppUrl: '' })
const { renderProgress } = require('../dist/progress.js')

test('an agreement of 1 is written as 1%', () => {
  const text = renderProgress({ progress: { sessions: 1, analyses: 50, choices: 50, matches: 0, agreement: 1, mean_gap: 1 } })
  assert.match(text, /agreement 1% ·/)
})
