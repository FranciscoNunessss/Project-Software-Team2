import { expect, test, type Page } from '@playwright/test'
import { closePanel, signUp } from './helpers'

// Feedback per task and the model recommendation (ADR-014). FakeAssessor in e2e/server.py
// treats a task with "board" and "risk" as complete. The Groq server model gpt-oss-20b has
// levels from the LMArena snapshot (A10), so the recommendation names that real model.
const COMPLETE = 'Write a one-page summary of the report for the board. The risk: an error means rework before the meeting.'

async function analyseAndSend(page: Page, text: string) {
  await page.locator('[data-chat-input]').fill(text)
  await page.locator('[data-analyse-button]').click()
  await expect(page.locator('[data-recommended-model]')).toBeVisible()
  await closePanel(page)
  await page.locator('[data-chat-send]').click()
  await expect(page.locator('[data-chat-message="assistant"]').last()).toContainText(`Fake answer: ${text}`)
}

test('the analysis names a model and shows how it covers each need', async ({ page }) => {
  await signUp(page)
  await page.locator('[data-chat-input]').fill(COMPLETE)
  await page.locator('[data-analyse-button]').click()
  const drawer = page.locator('[data-analysis-drawer]')
  await expect(drawer.getByText('Recommended model', { exact: true })).toBeVisible()
  await expect(drawer.getByRole('row', { name: /Reasoning/ })).toBeVisible()
  await expect(drawer.getByText('Why this model')).toBeVisible()
  await expect(drawer.getByRole('heading', { name: 'GPT-OSS 20B' })).toBeVisible()
  // The source of the levels is shown, with the licence the data requires.
  await expect(drawer.locator('[data-levels-from]')).toContainText('LMArena public ranking')
  await expect(drawer.locator('[data-levels-from]')).toContainText('CC BY 4.0')
  // A real model of the user: Use this model selects it, or it is already selected.
  await expect(drawer.locator('[data-use-recommended], [data-use-recommended-state="selected"]')).toBeVisible()
  // C03: one plain sentence first; the notes about levels and the technical line are folded away.
  await expect(drawer.locator('[data-recommendation-summary]')).toContainText('GPT-OSS 20B')
  await expect(drawer.locator('[data-about-levels]')).not.toHaveAttribute('open')
  await expect(drawer.locator('[data-technical-details]')).not.toHaveAttribute('open')
})

test('a vague task never shows a red "Falls short" for the only model the user has (C02)', async ({ page }) => {
  await signUp(page)
  await page.locator('[data-chat-input]').fill('Make a quiz about the Portuguese Discoveries for my 9th grade class')
  await page.locator('[data-analyse-button]').click()
  const drawer = page.locator('[data-analysis-drawer]')
  await expect(drawer.getByRole('heading', { name: 'GPT-OSS 20B' })).toBeVisible()
  await expect(drawer.locator('[data-status-pill]')).not.toHaveText('Falls short')
  await expect(drawer.getByText('add a more capable model')).toHaveCount(0)
  await expect(drawer.locator('[data-recommendation-summary]')).toBeVisible()
})

test('"No" under the answers is saved at once and confirmed (C04, C37)', async ({ page }) => {
  await signUp(page)
  await analyseAndSend(page, COMPLETE)
  const saved = page.waitForRequest(request => request.method() === 'PUT' && request.url().endsWith('/outcome'))
  await page.locator('[data-task-solved]').getByRole('button', { name: 'No', exact: true }).click()
  expect((await saved).postDataJSON()).toMatchObject({ outcome: 'not_resolved', reason: null })
  await expect(page.locator('[data-outcome-saved]')).toContainText('Saved: not solved')
})

test('task solved is asked once, under the answers, never per answer', async ({ page }) => {
  await signUp(page)
  await analyseAndSend(page, COMPLETE)
  // A follow-up in the same task: still one question for the task.
  await page.locator('[data-chat-input]').fill('Shorter, please.')
  await page.locator('[data-chat-send]').click()
  await expect(page.locator('[data-chat-message="assistant"]')).toHaveCount(2)
  await expect(page.locator('[data-task-solved]')).toHaveCount(1)
  // C04: a plain question with three answers, not a "✓ Task solved" link.
  const question = page.locator('[data-task-solved]')
  await expect(question).toContainText('Did this solve your task?')
  // C15: the answer came from the recommended model, so it is named once, by its display name.
  await expect(question.locator('[data-task-models]')).toHaveText('You used the recommended model, GPT-OSS 20B.')
  const saved = page.waitForRequest(request => request.method() === 'PUT' && request.url().endsWith('/outcome'))
  await question.getByRole('button', { name: 'Yes, after refining' }).click()
  const body = (await saved).postDataJSON()
  expect(body.outcome).toBe('resolved_with_refinement')
  expect(body.turns).toBe(2)
  expect(body).not.toHaveProperty('content')
  await expect(page.locator('[data-task-solved]')).toHaveCount(0)
  await expect(page.locator('[data-outcome-saved]')).toContainText('Saved: solved after refining. You can change it in My progress.')
  await page.reload()
  await page.locator('.chat-open').first().click()
  await expect(page.locator('[data-chat-message="assistant"]')).toHaveCount(2)
  await expect(page.locator('[data-task-solved]')).toHaveCount(0)
})

test('starting the next task asks about the previous one, and Skip ends the question in the chat', async ({ page }) => {
  await signUp(page)
  await analyseAndSend(page, COMPLETE)
  await page.locator('[data-chat-input]').fill('Now draft the email to the board about the risk.')
  await page.locator('[data-analyse-button]').click()
  const card = page.locator('[data-outcome-card]')
  await expect(card).toBeVisible()
  // On wide screens the analysis panel covers the chat, this card included: close it first.
  await closePanel(page)
  await expect(card.locator('[data-task-models]')).toContainText('You used')
  await card.getByRole('button', { name: 'Not solved' }).click()
  await card.getByRole('radio', { name: 'I described it poorly' }).click()
  const saved = page.waitForRequest(request => request.method() === 'PUT' && request.url().endsWith('/outcome'))
  await card.getByRole('button', { name: 'Save' }).click()
  const body = (await saved).postDataJSON()
  expect(body).toMatchObject({ outcome: 'not_resolved', reason: 'description' })
  await expect(card).toHaveCount(0)

  await page.locator('[data-chat-send]').click()
  await expect(page.locator('[data-chat-message="assistant"]')).toHaveCount(2)
  await page.getByRole('button', { name: 'New chat' }).click()
  await expect(card).toBeVisible()
  await card.getByRole('button', { name: 'Skip' }).click()
  await expect(card).toHaveCount(0)
  await page.locator('.chat-open').first().click()
  await expect(page.locator('[data-task-solved]')).toHaveCount(0)
})

test('a task without feedback is marked in the chat list and answered or changed from My progress', async ({ page }) => {
  await signUp(page)
  await analyseAndSend(page, COMPLETE)
  // WS4 L16: the chat with a task run and no answer gets a dot in the list.
  await expect(page.locator('[data-feedback-dot]')).toHaveCount(1)
  await page.getByRole('button', { name: 'My progress' }).click()
  const inbox = page.locator('[data-feedback-inbox]')
  await expect(inbox.getByRole('heading', { name: 'Tasks without feedback (1)' })).toBeVisible()
  await expect(inbox.locator('[data-response-rate]')).toContainText('You answered 0 of 1 tasks')
  const saved = page.waitForRequest(request => request.method() === 'PUT' && request.url().endsWith('/outcome'))
  await inbox.locator('[data-feedback-pending]').getByRole('button', { name: 'Solved', exact: true }).click()
  expect((await saved).postDataJSON().outcome).toBe('resolved')
  await expect(inbox.getByRole('heading', { name: 'Tasks without feedback (0)' })).toBeVisible()
  await expect(inbox.locator('[data-response-rate]')).toContainText('You answered 1 of 1 tasks (100%)')
  await expect(page.locator('[data-feedback-dot]')).toHaveCount(0)
  // ADR-014 revision: the answer can be changed later, with a reason.
  await inbox.getByText('Change a recent answer').click()
  // C37: "Not solved" is saved on the first click; the reason is optional.
  const changed = page.waitForRequest(request => request.method() === 'PUT' && request.url().endsWith('/outcome'))
  await inbox.locator('[data-feedback-recent]').getByRole('button', { name: 'Not solved' }).click()
  expect((await changed).postDataJSON()).toMatchObject({ outcome: 'not_resolved', reason: null })
  await expect(inbox.locator('[data-reason-picker]')).toContainText('Saved as not solved')
  const reasoned = page.waitForRequest(request => request.method() === 'PUT' && request.url().endsWith('/outcome'))
  await inbox.locator('[data-reason-picker]').getByRole('button', { name: 'I described it poorly' }).click()
  expect((await reasoned).postDataJSON()).toMatchObject({ outcome: 'not_resolved', reason: 'description' })
  await expect(inbox.locator('[data-feedback-recent]')).toContainText('Not solved')
})

test('"Not solved" without a reason survives a reload (C37)', async ({ page }) => {
  await signUp(page)
  await analyseAndSend(page, COMPLETE)
  await page.getByRole('button', { name: 'My progress' }).click()
  const inbox = page.locator('[data-feedback-inbox]')
  const saved = page.waitForRequest(request => request.method() === 'PUT' && request.url().endsWith('/outcome'))
  await inbox.locator('[data-feedback-pending]').getByRole('button', { name: 'Not solved' }).click()
  expect((await saved).postDataJSON().outcome).toBe('not_resolved')
  await page.reload()
  await page.getByRole('button', { name: 'My progress' }).click()
  await expect(inbox.getByRole('heading', { name: 'Tasks without feedback (0)' })).toBeVisible()
  await expect(inbox.locator('[data-response-rate]')).toContainText('You answered 1 of 1 tasks')
})
