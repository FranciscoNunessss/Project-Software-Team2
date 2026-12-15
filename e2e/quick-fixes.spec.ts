import { expect, test } from '@playwright/test'
import { closePanel, goTo, signUp, TEST_PASSWORD } from './helpers'

// PR D of the final-delivery plan: small fixes found by the persona runs (C14, C22, C28, C38, C52).

test('empty drafts are not listed, but a chat that was only analysed is (C14, round 3 P3)', async ({ page }) => {
  await signUp(page)
  const chats = page.locator('[data-chat-sidebar] .chat-open')
  const newChat = page.getByRole('button', { name: 'New chat', exact: true }).first()
  // Two empty drafts: nothing piles up in the sidebar.
  await newChat.click()
  await newChat.click()
  await expect(chats).toHaveCount(0)
  await expect(page.locator('[data-chat-sidebar]')).toContainText('No chats yet.')
  // An analysed chat can be reopened after leaving it, even if nothing was sent.
  await page.locator('[data-chat-input]').fill('Plan a team lunch for 12 people.')
  await page.locator('[data-analyse-button]').click()
  await expect(page.locator('[data-analysis-drawer]').getByText('Recommended model', { exact: true })).toBeVisible()
  await closePanel(page)
  await newChat.click()
  await expect(chats).toHaveCount(1)
})

test('double-clicking Send creates one chat and one message (C52)', async ({ page }) => {
  await signUp(page)
  let created = 0
  page.on('request', request => { if (request.method() === 'POST' && request.url().endsWith('/api/chats')) created++ })
  await page.locator('[data-chat-input]').fill('Hello there')
  await page.locator('[data-chat-send]').dblclick()
  await expect(page.locator('[data-chat-message="assistant"]').last()).toHaveText(/Fake answer: Hello there/)
  await expect(page.locator('[data-chat-message="user"]')).toHaveCount(1)
  expect(created).toBe(1)
})

test('an answer that is not JSON reads as "not responding", not as a parser error (C52)', async ({ page }) => {
  await signUp(page)
  await page.route('**/api/analyze', route => route.fulfill({ status: 502, contentType: 'text/html', body: '<html><body><h1>502 Bad Gateway</h1></body></html>' }))
  await page.locator('[data-chat-input]').fill('Plan a team lunch for 12 people.')
  await page.locator('[data-analyse-button]').click()
  const drawer = page.locator('[data-analysis-drawer]')
  await expect(drawer).toContainText('AdaptAI is not responding right now. Try again in a moment.')
  await expect(drawer).not.toContainText('Unexpected token')
  await expect(drawer).not.toContainText('Request failed')
})

test('an expired session goes back to sign-in and keeps the unsent message (C52)', async ({ page }) => {
  const email = await signUp(page)
  await page.locator('[data-chat-input]').fill('Draft I do not want to lose')
  await page.route('**/api/analyze', route => route.fulfill({ status: 401, json: { detail: 'authentication_required' } }), { times: 1 })
  await page.locator('[data-analyse-button]').click()
  await expect(page.getByText('Your session expired. Sign in again; your unsent message is kept.')).toBeVisible()
  await page.getByLabel('Email address').fill(email)
  await page.getByLabel('Password', { exact: true }).fill(TEST_PASSWORD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.locator('[data-chat-input]')).toHaveValue('Draft I do not want to lose')
})

test('the Profile counter and the footer have no broken text (C28)', async ({ page }) => {
  await signUp(page)
  await goTo(page, 'Profile')
  await expect(page.getByText('0 of 4000 characters')).toBeVisible()
  await expect(page.getByRole('button', { name: 'How it works' })).toHaveCount(0)
})

test('"Delete all usage history" says it removes the chats, and the sidebar follows (C38)', async ({ page }) => {
  await signUp(page)
  await page.locator('[data-chat-input]').fill('Hello there')
  await page.locator('[data-chat-send]').click()
  await expect(page.locator('[data-chat-message="assistant"]').last()).toHaveText(/Fake answer/)
  await expect(page.locator('[data-chat-sidebar] .chat-open')).toHaveCount(1)
  await goTo(page, 'My progress')
  await page.locator('.data-card').getByRole('button', { name: 'Delete…' }).click()
  const confirmation = page.locator('.delete-history-confirmation')
  await expect(confirmation).toContainText('your chats (messages and answers)')
  await confirmation.getByRole('button', { name: 'Delete all usage history permanently' }).click()
  await expect(page.locator('[data-chat-sidebar] .chat-open')).toHaveCount(0)
})
