const test = require('node:test')
const assert = require('node:assert/strict')
const core = require('../dist/core.js')

// C34 and C35 from the persona runs: say "waking up" for the cloud server, name the right sign-in.

test('C34: the cloud server is described as possibly waking, a local one as not started', () => {
  assert.match(core.offlineText(core.DEFAULT_BACKEND_URL), /to wake/)
  assert.doesNotMatch(core.offlineText(core.DEFAULT_BACKEND_URL), /Start it/)
  for (const local of ['http://127.0.0.1:8000', 'http://localhost:8000', 'http://[::1]:8000']) {
    assert.equal(core.isLocalBackend(local), true, local)
    assert.match(core.offlineText(local), /Start it/)
  }
  assert.equal(core.isLocalBackend('not a url'), false)
})

test('C34: the waking notice matches the two 40 s tries', () => {
  assert.match(core.WAKING_TEXT, /a minute and a half/)
})

test('C35: a rejected token names the token sign-in first', () => {
  assert.match(core.SIGN_IN_AGAIN, /^Run "AdaptAI: Sign in with a token" \(cloud server\)/)
})
