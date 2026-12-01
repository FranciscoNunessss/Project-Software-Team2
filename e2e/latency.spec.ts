import { performance } from 'node:perf_hooks'
import { writeFile } from 'node:fs/promises'
import { expect, test, type Page } from '@playwright/test'
import { closePanel, goTo, signUp } from './helpers'

// Load diagnostics are opt-in: ordinary PR/push checks never create 5/20 users.
test.skip(process.env.ADAPTAI_RUN_LATENCY !== '1', 'Run manually with ADAPTAI_RUN_LATENCY=1')

// A loaded CI browser can take longer than Playwright's default five-second
// assertion budget. This is a capture deadline, not a product latency target.
const captureExpect = expect.configure({ timeout: 30_000 })

async function warmProfile(page: Page) {
  await goTo(page, 'Profile')
  await captureExpect(page.getByLabel('Your preferences', { exact: true })).toBeVisible()
  await goTo(page, 'Assistant')
}

test('I1 warm-up waits for a slow Profile response before starting the capture', { tag: '@latency' }, async ({ page }) => {
  await signUp(page)
  await page.route('**/api/context', async route => {
    const response = await route.fetch()
    // Reproduce a setup response that exceeds the default assertion budget.
    await new Promise(resolve => setTimeout(resolve, 6_000))
    await route.fulfill({ response })
  })
  await warmProfile(page)
  await expect(page.locator('[data-task-input]')).toBeVisible()
})

// Timing metadata only; the existing isolated server uses fake providers.
// Playwright orchestration/observation overhead is included, never presented as GPU paint time.
for (const concurrency of [1, 5, 20]) {
  test(`I1 captures visible journeys with ${concurrency} isolated users`, { tag: '@latency' }, async ({ browser }, testInfo) => {
    // Includes account/view setup and five rounds of three concurrent batches.
    test.setTimeout(600_000)
    const contexts = await Promise.all(Array.from({ length: concurrency }, () =>
      browser.newContext({ baseURL: String(testInfo.project.use.baseURL) })))
    const pages = await Promise.all(contexts.map(context => context.newPage()))
    pages.forEach(page => page.setDefaultTimeout(30_000))
    const samples: Array<Record<string, string | number>> = []
    // Each phase is released as a batch after all users finished the previous phase.
    // This is requested browser concurrency, not a claim of simultaneous provider calls.
    const measure = async (journey: string, action: (page: Page) => Promise<void>) => {
      const batch = await Promise.all(pages.map(async page => {
        const started = performance.now()
        let outcome = 'ok'
        try { await action(page) } catch { outcome = 'error' }
        return { journey, concurrency, source: 'browser_fake', phase: 'warm', outcome,
          ms: performance.now() - started }
      }))
      samples.push(...batch)
      // Finish recording the whole batch, then stop on failure rather than
      // entering the next journey with an incomplete analysis or chat.
      expect(batch.filter(sample => sample.outcome !== 'ok'), `${journey} failures`).toEqual([])
    }
    try {
      // Registration and initial Vite/Profile loads are setup, not measured
      // journeys. Warm each isolated account before releasing all users together.
      for (const page of pages) {
        await signUp(page)
        await warmProfile(page)
      }
      for (let round = 0; round < 5; round++) {
        await Promise.all(pages.map(async page => {
          await goTo(page, 'Assistant')
          await page.getByRole('button', { name: 'New chat', exact: true }).click()
        }))
        await measure('page_change', async page => {
          await goTo(page, 'Profile')
          await captureExpect(page.getByLabel('Your preferences', { exact: true })).toBeVisible()
        })
        await Promise.all(pages.map(async page => {
          await goTo(page, 'Assistant')
          await page.locator('[data-task-input]').fill('Explain an API to the board and state the risk.')
        }))
        await measure('analysis', async page => {
          await page.locator('[data-analyse-button]').click()
          await captureExpect(page.getByRole('heading', { name: /^(Provisional recommendation|Recommendation)$/ })).toBeVisible()
          await captureExpect(page.getByRole('table', { name: 'How the recommended model covers each need of the task' })).toBeVisible()
        })
        await Promise.all(pages.map(page => closePanel(page)))
        await measure('chat_first_text', async page => {
          await page.locator('[data-chat-send]').click()
          await captureExpect(page.locator('[data-chat-message="assistant"]').last()).toContainText('Fake answer:')
        })
        await Promise.all(pages.map(page => captureExpect(page.locator('[data-chat-send]')).toBeVisible()))
      }
      expect(samples).toHaveLength(concurrency * 5 * 3)
      expect(samples.filter(sample => sample.outcome !== 'ok')).toEqual([])
      expect(samples.every(sample => Number.isFinite(sample.ms) && Number(sample.ms) >= 0)).toBe(true)
    } finally {
      const capture = testInfo.outputPath('I1-timings.jsonl')
      await writeFile(capture, samples.map(sample => JSON.stringify(sample)).join('\n') + '\n')
      await testInfo.attach('I1-timings.jsonl', { path: capture, contentType: 'application/x-ndjson' })
      await Promise.all(contexts.map(context => context.close()))
    }
  })
}
