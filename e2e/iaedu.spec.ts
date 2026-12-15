import { expect, test, type Page } from '@playwright/test'
import { analyse, closePanel, signUp } from './helpers'

async function chooseIAedu(page: Page) {
  await page.getByRole('button', { name: /^Model / }).click()
  const option = page.locator('#assessment-model-picker').getByRole('button', { name: /gpt-5.5/ })
  // C09: one short line in the menu; the full notice appears once it is chosen.
  await expect(option).toContainText('Slower; limited project credits.')
  await option.click()
}

test('Groq is the default; IAedu is an explicit choice with a persistent quota warning', async ({ page }) => {
  await signUp(page)
  await expect(page.getByRole('button', { name: 'Model Auto, chat model' })).toBeVisible()
  await expect(page.locator('[data-iaedu-notice]')).toHaveCount(0)
  await chooseIAedu(page)
  await expect(page.locator('[data-iaedu-notice]')).toContainText('remaining number of messages is unknown')
  await expect(page.locator('[data-processing-notice]')).toContainText('Send sends it to iaedu')
  await page.locator('[data-chat-input]').fill('Hello IAedu')
  const sent = page.waitForRequest(request => /\/api\/chats\/[^/]+\/messages$/.test(request.url()))
  await page.locator('[data-chat-send]').click()
  expect((await sent).postDataJSON()).toMatchObject({ configuration_id: 'server:iaedu', allow_external: true })
  await expect(page.locator('[data-chat-message="assistant"]').last()).toContainText('Fake answer: Hello IAedu')
  await page.getByRole('button', { name: /^Model / }).click()
  await page.locator('#assessment-model-picker').getByRole('button', { name: /Auto.*Default/ }).click()
  await expect(page.locator('[data-iaedu-notice]')).toHaveCount(0)
  await expect(page.locator('[data-processing-notice]')).toContainText('Send sends it to groq')
})

test('choosing GPT-5.5 for chat leaves Analyse on the project Groq assessor', async ({ page }) => {
  await signUp(page)
  await chooseIAedu(page)
  const response = await analyse(page, 'Compare two API designs and explain the trade-offs.')
  expect(response.request().postDataJSON()).toMatchObject({ provider: 'auto', allow_external: true })
  expect(response.request().postDataJSON().configuration_id).toBeUndefined()
  expect((await response.json()).provider).toBe('groq')
  await closePanel(page)
  await expect(page.getByRole('button', { name: 'Model gpt-5.5, chat model' })).toBeVisible()
})

test('IAedu quota exhaustion is visible and offers a manual retry with Groq', async ({ page }) => {
  await signUp(page)
  await chooseIAedu(page)
  await page.locator('[data-chat-input]').fill('IAedu quota test')
  await page.locator('[data-chat-send]').click()
  const answer = page.locator('[data-chat-message="assistant"]').last()
  await expect(answer).toHaveAttribute('data-status', 'failed')
  // C48: IAedu's own words; the user cannot "check the provider account" of a project model.
  await expect(answer).toContainText('The IAedu project credits are used up for now')
  await expect(answer).not.toContainText('check the provider account')
  const retry = answer.getByRole('button', { name: /Send with openai\/gpt-oss-20b/ })
  await expect(retry).toBeVisible()
  await retry.click()
  await expect(answer).toHaveAttribute('data-status', 'complete')
})
