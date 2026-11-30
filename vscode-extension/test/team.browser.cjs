// The Team tab and the team goals in a real browser (TEAM-01 to TEAM-07 of docs/vscode-extension.md).
// Run with `pnpm run test:page`.
const assert = require('node:assert/strict')
const { chromium } = require('../../e2e/node_modules/@playwright/test')
const { installVscode } = require('./helpers')
const { vscode } = installVscode({})
vscode.extensions = { getExtension: () => ({ packageJSON: { contributes: { commands: [], keybindings: [] } } }) }
const { Dashboard } = require('../dist/dashboard')
const { loadTeam, teamGoals } = require('../dist/team')
const { learningView } = require('../dist/learning')
const team = require('./team-data')
const dash = new Dashboard({ auth: 'none', onDidChangeSession: () => {} }, { results: new Map(), onDidAnalyse: () => {} }, {}, {})
const view = { webview: { cspSource: 'https://synthetic.invalid', onDidReceiveMessage: () => {} }, onDidChangeVisibility: () => {}, onDidDispose: () => {} }
dash.resolveWebviewView(view)

const load = route => loadTeam({ weeks: 4, ...route }, async path => team.responses()[path.split('?')[0]])
const data = async route => ({ type: 'data', tab: 'team', team: await load(route) })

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
      await page.click('[data-tab="team"]')
      await run(page, post, () => page.evaluate(() => window.__sent.filter(m => !['tab', 'ready', 'selectionAsk'].includes(m.type))))
      assert.deepEqual(errors, [])
      assert.doesNotMatch(await page.locator('#main').innerText(), /Could not display/)
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false, 'no sideways scroll')
      console.log('ok   ' + name)
    } catch (error) {
      failures.push(name)
      console.error('FAIL ' + name + '\n' + error.stack)
    } finally { await page.close() }
  }
  const has = async (page, parts) => {
    const text = (await page.locator('#main').innerText()).toLowerCase()
    for (const part of parts) assert.ok(text.includes(part.toLowerCase()), part)
  }
  for (const width of [300, 900]) {
    await check(`team_01 at ${width}px the list opens dashboards, sharing, the comparison and the web app`, width, async (page, post, sent) => {
      await post(await data({ view: 'list' }))
      await has(page, ['Your teams.', 'Acme', 'Demo · Member', 'You run this organisation · 7 members', 'Manager · 6 members'])
      await page.getByRole('button', { name: 'Dashboard of Design' }).click()
      await page.getByRole('button', { name: 'Sharing in Field' }).click()
      await page.getByRole('button', { name: 'Compare groups' }).click()
      await page.getByRole('button', { name: 'Open the web app' }).click()
      assert.deepEqual(await sent(), [
        { type: 'teamOpen', view: 'dashboard', id: 'g1' },
        { type: 'teamOpen', view: 'sharing', id: 'g4' },
        { type: 'teamOpen', view: 'compare' },
        { type: 'openWeb' },
      ])
    })
    await check(`team_02 and team_03 at ${width}px the dashboard shows totals, weeks and learning`, width, async (page, post, sent) => {
      await post(await data({ view: 'dashboard', id: 'g1' }))
      await has(page, ['Design', '15.5k', 'Estimated cost', 'Not enough members this week', 'How the group learns', '60% leave out success criteria.', 'Advice for the team', 'Team goal this week', '4 of 9 tasks this week met it.'])
      assert.equal(await page.locator('svg.radar text').count(), 7)
      const clipped = await page.locator('svg.radar').evaluate(svg => {
        const { x, width } = svg.viewBox.baseVal
        return [...svg.querySelectorAll('text')].filter(t => { const b = t.getBBox(); return b.x < x || b.x + b.width > x + width }).map(t => t.textContent)
      })
      assert.deepEqual(clipped, [])
      await page.getByLabel('Period').selectOption('12')
      await page.getByRole('button', { name: '← Teams' }).click()
      assert.deepEqual(await sent(), [{ type: 'teamWeeks', weeks: 12 }, { type: 'teamOpen', view: 'list' }])
    })
    await check(`team_04 at ${width}px the groups are compared`, width, async (page, post) => {
      await post(await data({ view: 'compare' }))
      await has(page, ['Your groups side by side.', 'Support', 'Northwind', 'Not enough members', 'Took the recommendation'])
      assert.equal(await page.locator('table.levels tbody tr').count(), 7)
    })
    await check(`team_05 at ${width}px sharing shows the state and the mirror, and changes nothing`, width, async (page, post, sent) => {
      await post(await data({ view: 'sharing', id: 'g4' }))
      await has(page, ['Not shared.', 'What your managers would see', '6 counted tasks', 'To work on: Left out success criteria'])
      assert.equal(await page.locator('#main input[type=checkbox]').count(), 0)
      await page.getByRole('button', { name: 'Open the web app' }).click()
      assert.deepEqual(await sent(), [{ type: 'openWeb' }])
    })
  }
  await check('team_08 a refused dashboard keeps the way back', 300, async (page, post) => {
    await post({ type: 'data', tab: 'team', team: await loadTeam({ view: 'dashboard', id: 'g1', weeks: 4 }, async path => { if (path === '/api/organisations') return team.ORGANISATIONS; const { ApiError } = require('../dist/backend'); throw new ApiError(403, 'team_role_required') }) })
    await has(page, ['Your role in this group does not allow this view.'])
    assert.equal(await page.getByRole('button', { name: '← Teams' }).count(), 1)
  })
  await check('team_01 the loading page is named Team', 300, async (page, post) => {
    await post({ type: 'data', tab: 'team', loading: true })
    await has(page, ['Team', 'Loading'])
  })
  await check('team_06 the team goal is on the Progress tab', 300, async (page, post) => {
    await page.click('[data-tab="progress"]')
    const mine = { ...learningView('all', undefined, undefined, undefined), teamGoals: teamGoals(team.MY_GOALS) }
    await post({ type: 'data', tab: 'progress', mine, activity: [], pending: [], sessions: [] })
    await has(page, ['Design: team goal', 'Use the recommended model in 3 tasks', '2 of 8 tasks this week met it.'])
  })
  await browser.close()
  if (failures.length) process.exit(1)
})()
