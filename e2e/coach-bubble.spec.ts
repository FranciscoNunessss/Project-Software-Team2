import { expect, test, type Page } from '@playwright/test'
import { analyse, closePanel, signUp, goTo } from './helpers'

// The Prompt Coach bubble on the task field (AA-030), driven on the real app with the fake
// models of e2e/server.py. FakeAssessor: a task with "board" and "risk" is complete.
const VAGUE = 'Write a summary of the report.'

function bubble(page: Page) {
  return page.locator('.coach-bubble')
}
function panel(page: Page) {
  return page.getByRole('dialog', { name: 'Prompt Coach' })
}
function watchCoach(page: Page) {
  const bodies: Record<string, unknown>[] = []
  page.on('request', request => {
    if (request.url().endsWith('/api/prompt-coach')) bodies.push(request.postDataJSON())
  })
  return bodies
}

test('after an analysis the bubble counts what it left uncertain without calling the Coach', async ({ page }) => {
  const coachBodies = watchCoach(page)
  await signUp(page)
  await expect(bubble(page)).toHaveText('✦') // Nothing counted before the user writes.
  await analyse(page, VAGUE)
  // Ambiguity 3, context and risk unknown, reasoning low confidence.
  await expect(bubble(page)).toHaveText('4')
  await expect(bubble(page)).toHaveAccessibleName('Prompt Coach: 4 suggestions')
  await closePanel(page)
  await bubble(page).click()
  await expect(panel(page)).toContainText('4 dimensions left uncertain')
  await expect(panel(page)).toContainText('Ambiguity, Context, Risk, Reasoning')
  await expect(panel(page)).toContainText('Asking sends this task to')
  expect(coachBodies).toHaveLength(0)

  // Editing the task makes the analysis stale: the count goes away until the next analysis.
  await page.keyboard.press('Escape')
  await expect(panel(page)).toBeHidden()
  await page.locator('[data-task-input]').fill(`${VAGUE} For the board.`)
  await expect(bubble(page)).toHaveText('✦')
  await analyse(page, 'Write a one-page summary of the report for the board. The risk: rework before the meeting.')
  await expect(bubble(page)).toHaveText('✦')
  expect(coachBodies).toHaveLength(0)
})

test('suggestions → apply and answer → analyse again shows what changed', async ({ page }) => {
  const coachBodies = watchCoach(page)
  await signUp(page)
  await analyse(page, VAGUE)
  await expect(page.locator('section.composer')).not.toHaveAttribute('data-analysis-id', '')
  const first = await page.locator('section.composer').getAttribute('data-analysis-id')
  await closePanel(page)
  await bubble(page).click()
  await panel(page).getByRole('button', { name: 'Get suggestions' }).click()
  await expect(panel(page)).toContainText('Name the audience')
  expect(coachBodies[0]).toMatchObject({ analysis_id: first, mode: 'edits', allow_external: true })

  await panel(page).getByRole('button', { name: 'Apply' }).click()
  await expect(page.locator('[data-task-input]')).toHaveValue('Write a one-page summary of the report for the board.')
  await panel(page).getByLabel('Answer: Say what happens if it is wrong').fill('The risk: an error means rework before the meeting.')
  await panel(page).getByRole('button', { name: 'Add to task' }).first().click()
  await expect(page.locator('[data-task-input]')).toHaveValue(/rework before the meeting\.$/)
  await expect(panel(page)).toContainText('Task updated.')
  // C31: the rewrite button is gone because the task changed; the panel says how to get it back.
  await expect(panel(page).locator('[data-coach-reanalyse]')).toContainText('Analyse again to get a rewrite')

  const reanalysis = page.waitForRequest(request => request.url().endsWith('/api/analyze'))
  await panel(page).getByRole('button', { name: 'Analyse again' }).click()
  expect((await reanalysis).postDataJSON().previous_analysis_id).toBe(first)
  await expect(panel(page)).toBeHidden()
  await expect(page.getByText('What changed since the previous analysis')).toBeVisible()
  await expect(page.getByText('100/100')).toBeVisible()

  await closePanel(page)
  await bubble(page).click()
  await panel(page).getByRole('button', { name: 'Get suggestions' }).click()
  await expect(panel(page)).toContainText('Nothing to improve')
})

test('a suggested rewrite is shown as a diff and applied only on click', async ({ page }) => {
  await signUp(page)
  await analyse(page, VAGUE)
  await closePanel(page)
  await bubble(page).click()
  await panel(page).getByRole('button', { name: 'Suggest a rewrite' }).click()
  await expect(panel(page)).toContainText('Suggested rewrite')
  await expect(panel(page).locator('mark').first()).toContainText('[')
  // Round 3 (P2): a removed word and the added word next to it stay apart ("report.report" read as one).
  await expect(panel(page).locator('.coach-diff')).not.toContainText('report.report')
  await expect(page.locator('[data-task-input]')).toHaveValue(VAGUE)
  await panel(page).getByRole('button', { name: 'Apply rewrite' }).click()
  await expect(page.locator('[data-task-input]')).toHaveValue(/for the board\. \[Which sources/)
})

test('without the Prompt Coach module only quick checks run', async ({ page }) => {
  await page.route('**/api/features', route => route.fulfill({ json: { prompt_coach: false } }))
  const coachBodies = watchCoach(page)
  await signUp(page)
  await page.locator('[data-task-input]').fill('Email me at someone@example.com')
  await expect(bubble(page)).toHaveText('✦') // No count when the Coach is off.
  await closePanel(page)
  await bubble(page).click()
  await expect(panel(page)).toContainText('Email address in the task')
  await expect(panel(page)).toContainText('The Prompt Coach is switched off')
  await expect(panel(page).getByRole('button', { name: 'Get suggestions' })).toHaveCount(0)
  await page.locator('.composer-meta').click() // A click outside closes the floating panel.
  await expect(panel(page)).toBeHidden()
  await analyse(page, VAGUE)
  // C16: off, and with no quick check to show, the bubble is not shown at all.
  await expect(bubble(page)).toHaveCount(0)
  expect(coachBodies).toHaveLength(0)
})

test('each user switches the Prompt Coach on or off in Profile', async ({ page }) => {
  const coachBodies = watchCoach(page)
  await signUp(page)
  await goTo(page, 'Profile')
  const toggle = page.getByRole('switch', { name: 'Use the Prompt Coach' })
  await expect(toggle).toBeChecked() // On by default.
  const saved = page.waitForResponse(response => response.url().endsWith('/api/prompt-coach/settings') && response.request().method() === 'PUT')
  await toggle.click()
  expect((await saved).status()).toBe(200)
  await expect(toggle).not.toBeChecked()

  await goTo(page, 'Assistant')
  await page.locator('[data-task-input]').fill('aegwe')
  await expect(bubble(page)).toHaveText('✦') // A quick check (very short text) shows the bubble, with no count.
  await bubble(page).click()
  await expect(panel(page)).toContainText('You can switch it on in Profile')
  await page.keyboard.press('Escape')
  await analyse(page, VAGUE)
  await expect(bubble(page)).toHaveCount(0) // C16: nothing to show, so no bubble.
  await expect(page.getByRole('button', { name: 'Improve with Prompt Coach' })).toHaveCount(0)
  await closePanel(page)
  await expect(panel(page).getByRole('button', { name: 'Get suggestions' })).toHaveCount(0)
  expect(coachBodies).toHaveLength(0)

  await page.keyboard.press('Escape')
  await goTo(page, 'Profile')
  await page.getByRole('switch', { name: 'Use the Prompt Coach' }).click()
  await expect(page.getByRole('switch', { name: 'Use the Prompt Coach' })).toBeChecked()
  await goTo(page, 'Assistant')
  await analyse(page, VAGUE)
  await expect(bubble(page)).toHaveText('4')
})

test('an answer stays with its question when another suggestion is ignored', async ({ page }) => {
  await signUp(page)
  await analyse(page, VAGUE)
  await closePanel(page)
  await bubble(page).click()
  await panel(page).getByRole('button', { name: 'Get suggestions' }).click()
  const answer = panel(page).getByLabel('Answer: Say what happens if it is wrong')
  await answer.fill('Rework before the meeting.')
  await panel(page).getByRole('button', { name: 'Ignore' }).first().click() // The edit card above it.
  await expect(answer).toHaveValue('Rework before the meeting.')
  await expect(panel(page).getByLabel('Answer: Name the source material')).toHaveValue('')
})

test('suggestions stop counting and applying once the user edits the text by hand', async ({ page }) => {
  await signUp(page)
  await analyse(page, VAGUE)
  await expect(page.locator('section.composer')).not.toHaveAttribute('data-analysis-id', '')
  await closePanel(page)
  await bubble(page).click()
  await panel(page).getByRole('button', { name: 'Get suggestions' }).click()
  await expect(panel(page)).toContainText('Name the audience')
  const withSuggestions = Number(await bubble(page).innerText())
  expect(withSuggestions).toBeGreaterThan(0)

  // An edit elsewhere in the task: the quoted passage is still there and still unique.
  await page.locator('[data-task-input]').fill('Please write a summary of the report.')
  await expect(bubble(page)).not.toHaveText(String(withSuggestions))
  await expect(panel(page)).toBeVisible()
  await panel(page).getByRole('button', { name: 'Apply' }).click()
  await expect(panel(page)).toContainText('The text changed since these suggestions. Ask again.')
  await expect(page.locator('[data-task-input]')).toHaveValue('Please write a summary of the report.')
})

test('the Coach panel can be used with the keyboard alone and announces its results (C07)', async ({ page }) => {
  await signUp(page)
  await analyse(page, VAGUE)
  await closePanel(page)
  await bubble(page).focus()
  await page.keyboard.press('Enter')
  await expect(panel(page)).toBeVisible()
  // Opening moves focus into the panel.
  await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'))).toBe(true)
  await panel(page).getByRole('button', { name: 'Get suggestions' }).focus()
  await page.keyboard.press('Enter')
  // The suggestions take focus (the button that asked is disabled while asking) and are announced.
  await expect(panel(page).locator('[data-coach-status]')).toHaveText(/suggestions? ready/)
  await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('.coach-card'))).toBe(true)
  await page.keyboard.press('Tab')
  await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'))).toBe(true)
  // Escape closes the panel and gives focus back to the bubble.
  await page.keyboard.press('Escape')
  await expect(panel(page)).toBeHidden()
  await expect(bubble(page)).toBeFocused()
})

test('the message box shows keyboard focus (C08)', async ({ page }) => {
  await signUp(page)
  await page.locator('[data-chat-input]').focus()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Tab')
  const outline = await page.locator('.composer').first().evaluate(element => getComputedStyle(element).outlineStyle)
  expect(outline).toBe('solid')
})

test('the model menu has a matching name and moves with the arrow keys (C46)', async ({ page }) => {
  await signUp(page)
  const trigger = page.getByRole('button', { name: /^Model / })
  await expect(trigger).toHaveAccessibleName(/^Model Auto/)
  await trigger.click()
  const menu = page.getByRole('dialog', { name: 'Choose chat model' })
  await expect(menu).toBeVisible()
  const options = menu.locator('.model-picker-option:not(:disabled)')
  await expect(options.first()).toBeFocused() // Opening focuses the chosen model (Auto).
  await page.keyboard.press('ArrowDown')
  await expect(options.nth(1)).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await expect(options.first()).toBeFocused()
})
