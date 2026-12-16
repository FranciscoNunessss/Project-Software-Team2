// The extension says what the web app says (frontend/src), for the changes of 14 and 15 December 2026.
const test = require('node:test')
const assert = require('node:assert/strict')
const Module = require('node:module')
const load = Module._load
Module._load = function (request, ...rest) { return request === 'vscode' ? {} : load.call(this, request, ...rest) }
const { describeFailure, imageGuard, unfilledBlanks } = require('../dist/core.js')
const { learningView } = require('../dist/learning.js')

const through = (...pieces) => { const guard = imageGuard(); return pieces.map(guard).join('') }

test('par_01 an answer cannot load an image, also when it arrives in pieces; fenced code is left alone', () => {
  assert.equal(through('see ![x](https://example.test/p.png)'), 'see !\u200B[x](https://example.test/p.png)')
  assert.equal(through('see !', '[x](u)'), 'see !\u200B[x](u)')
  assert.equal(through('```rust\r\nlet v = vec![1];\r\n```\r\n![y](u)'), '```rust\r\nlet v = vec![1];\r\n```\r\n!\u200B[y](u)')
  assert.equal(through('`![x](u)'), '`!\u200B[x](u)')
  assert.equal(through('``` `not a fence`\n![x](u)'), '``` `not a fence`\n!\u200B[x](u)')
})

test('par_02 the blanks of the Coach are found', () => {
  assert.deepEqual(unfilledBlanks('Compare [Which sources must it use?] and [a] and [Which sources must it use?]'), ['[Which sources must it use?]'])
  assert.deepEqual(unfilledBlanks('list[0] is fine'), [])
})

test('par_03 errors are said as the web app says them', () => {
  assert.match(describeFailure(422, 'invalid_characters'), /NUL byte/)
  assert.equal(describeFailure(500, 'internal_error'), 'AdaptAI is not responding right now. Try again in a moment.')
  assert.equal(describeFailure(502, 'Bad Gateway'), 'AdaptAI is not responding right now. Try again in a moment.')
  assert.match(describeFailure(502, 'provider_rate_limit', 'iaedu'), /IAedu project credits are used up/)
  assert.match(describeFailure(502, 'provider_rate_limit', 'groq'), /rate limiting/)
})

test('par_04 the radar waits for five assessed tasks, not five analysed ones', () => {
  const view = learningView('all', { tasks: 8, assessed_tasks: 1, overall_level: null, dimensions: {}, patterns: [], range: {}, feedback: { answered: 0, solved: 0 }, previous: null })
  assert.equal(view.axes, null)
  assert.match(view.radarNote, /You have 1 of 5 assessed tasks so far\. 7 of your 8 tasks have no quality scores yet\./)
})

test('par_06 when the assessor is limited the user may pick one of their models; OpenRouter only with cheap ones', () => {
  const { otherAssessors, planWith } = require('../dist/core.js')
  const options = { options: [
    { id: 'server:groq', provider: 'groq', model: 'openai/gpt-oss-20b', source: 'server', label: 'Groq', external: true },
    { id: 'cfg-or', provider: 'openrouter', model: '', source: 'personal', label: 'My OpenRouter', external: true },
  ] }
  const choices = otherAssessors(options, 'provider_rate_limit')
  assert.deepEqual(choices.map(item => item.model), ['openai/gpt-oss-20b', 'mistralai/mistral-nemo', 'google/gemini-2.5-flash-lite'])
  assert.deepEqual(otherAssessors(options, 'provider_authentication'), [])
  const plan = planWith({ task: 't', provider: 'auto', expected_provider: 'groq' }, choices[1])
  assert.equal(plan.manual, true)
  assert.deepEqual([plan.body.configuration_id, plan.body.model, plan.body.expected_provider], ['cfg-or', 'mistralai/mistral-nemo', undefined])
})
