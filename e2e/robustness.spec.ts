import { expect, test } from '@playwright/test'
import { signUp } from './helpers'

// PR E: robustness fixes from the persona runs (C17, C25, C51).

test('an unfilled Coach blank is flagged once, then "send anyway" sends it (C17)', async ({ page }) => {
  await signUp(page)
  const input = page.locator('[data-chat-input]')
  await input.fill('Summarise the report. [Which sources must it use?]')
  await page.locator('[data-chat-send]').click()
  const warning = page.locator('[data-unfilled-blanks]')
  await expect(warning).toContainText('[Which sources must it use?]')
  await expect(page.locator('[data-chat-message="user"]')).toHaveCount(0)
  await expect(input).toHaveValue('Summarise the report. [Which sources must it use?]')
  await warning.getByRole('button', { name: 'send anyway' }).click()
  await expect(page.locator('[data-chat-message="assistant"]').last()).toHaveText(/Fake answer/)
  await expect(warning).toHaveCount(0)
})

test('ordinary square brackets are not treated as blanks (C17)', async ({ page }) => {
  await signUp(page)
  await page.locator('[data-chat-input]').fill('What does [1, 2, 3].map(x => x * 2) return?')
  await page.locator('[data-chat-send]').click()
  await expect(page.locator('[data-chat-message="assistant"]').last()).toHaveText(/Fake answer/)
})

test('a server failure while loading the account is not shown as a sign-out (C51)', async ({ page }) => {
  await signUp(page)
  await page.route('**/api/auth/me', route => route.fulfill({ status: 500, contentType: 'text/plain', body: 'Internal Server Error' }))
  await page.reload()
  const card = page.locator('[data-account-unreachable]')
  await expect(card).toContainText('AdaptAI is not responding right now.')
  await expect(card).toContainText('You have not been signed out.')
  await expect(page.getByLabel('Email address')).toHaveCount(0)
  await page.unroute('**/api/auth/me')
  await card.getByRole('button', { name: 'Try again' }).click()
  await expect(page.locator('[data-chat-input]')).toBeVisible()
})


test('a refused origin reads as a sentence, not as a code (round 3, P1)', async ({ page }) => {
  await page.goto('/')
  await page.route('**/api/auth/login', route => route.fulfill({ status: 403, json: { detail: 'invalid_origin' } }))
  await page.getByLabel('Email address').fill('someone@example.com')
  await page.getByLabel('Password', { exact: true }).fill('correct horse battery')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByText('This page is not allowed to talk to the AdaptAI server.')).toBeVisible()
  await expect(page.getByText('invalid origin')).toHaveCount(0)
})

test('an expired session with nothing typed does not promise a kept message (round 3, P11)', async ({ page }) => {
  await signUp(page)
  await page.route('**/api/progress**', route => route.fulfill({ status: 401, json: { detail: 'authentication_required' } }))
  await page.locator('[data-sidebar-nav] .menu-item', { hasText: 'My progress' }).click()
  await expect(page.getByText('Your session expired. Sign in again.', { exact: true })).toBeVisible()
  await expect(page.getByText('your unsent message is kept')).toHaveCount(0)
})
