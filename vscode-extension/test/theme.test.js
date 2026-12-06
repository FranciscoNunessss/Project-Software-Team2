// The page follows the VS Code theme. Requirements THM-01 and THM-02 of docs/vscode-extension.md.
const test = require('node:test')
const assert = require('node:assert/strict')
const { installVscode } = require('./helpers')

installVscode({})
const { Dashboard } = require('../dist/dashboard.js')

const dash = new Dashboard({ auth: 'none', onDidChangeSession: () => {} }, { onDidAnalyse: () => {}, results: new Map(), forgetRequest() {} }, {}, {})
const view = { webview: { cspSource: 'https://synthetic.invalid', onDidReceiveMessage: () => {} }, onDidChangeVisibility: () => {}, onDidDispose: () => {} }
dash.resolveWebviewView(view)
const html = view.webview.html
const css = html.match(/<style[^>]*>([\s\S]*?)<\/style>/)[1]
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => ({ selector: m[1].trim(), body: m[2] }))

test('thm_01 no fixed colour is left in the page style or in the inline styles', () => {
  const inline = [...html.matchAll(/style(?::\s*|=)['"]([^'"]*)['"]/g)].map(m => m[1])
  for (const text of [css, ...inline]) {
    assert.deepEqual(text.match(/#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\(/g) ?? [], [])
    assert.deepEqual(text.match(/(?<![\w-])(?:color|background|border[\w-]*|fill|stroke|outline[\w-]*|box-shadow)\s*:[^;]*(?<![\w-])(?:white|black|red|green|blue|gr[ae]y|orange|yellow)(?![\w-])/g) ?? [], [])
  }
})

test('thm_01 every colour variable of the page comes from a VS Code theme variable', () => {
  const declared = [...css.matchAll(/(--(?!vscode)[\w-]+)\s*:\s*([^;}]+)/g)]
  assert.ok(declared.length >= 10, 'the page declares its colour variables')
  for (const [, name, value] of declared) assert.match(value, /var\(--vscode-/, `${name} does not come from the theme`)
  // A variable used but never declared would leave the element without a colour.
  const names = new Set(declared.map(m => m[1]))
  for (const [, used] of html.matchAll(/var\((--(?!vscode)[\w-]+)/g)) assert.ok(names.has(used), `${used} is used and not declared`)
  assert.doesNotMatch(css, /body\.vscode-(?:dark|light)\b/, 'no colour set of our own for each theme')
})

test('thm_02 high contrast themes get a visible border on cards, buttons and fields', () => {
  // `class*=` covers both body classes: vscode-high-contrast and vscode-high-contrast-light.
  const rule = rules.find(r => r.selector.includes('body[class*=vscode-high-contrast]') && r.body.includes('--vscode-contrastBorder'))
  assert.ok(rule, 'a border rule for high contrast')
  assert.match(rule.body, /border:\s*1px solid/)
  for (const part of ['.card', 'button', 'input', 'select', 'textarea', '.opt']) assert.ok(rule.selector.includes(part), `${part} has a border`)
})

test('thm_02 the focused control has a visible outline in the theme focus colour', () => {
  const rule = rules.find(r => r.selector.includes('textarea:focus-visible') && r.body.includes('outline'))
  assert.ok(rule)
  assert.match(rule.body, /outline:\s*2px solid var\(--focus\)/)
  assert.match(css, /--focus\s*:\s*var\(--vscode-focusBorder/)
  for (const part of ['button:focus-visible', 'input:focus-visible', 'select:focus-visible', 'summary:focus-visible', '[tabindex]:focus-visible']) assert.ok(rule.selector.includes(part), part)
})
