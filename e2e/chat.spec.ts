import { expect, test, type Page } from '@playwright/test'
import { closePanel, goTo, signUp } from './helpers'

// The chat (ADR-011) is the Assistant tab when the module is installed. FakeChat in
// e2e/server.py answers "Fake answer: <question>"; FakeAssessor treats a task with "board"
// and "risk" as complete (100), anything else as vague (50).
const VAGUE = 'Write a summary of the report.'
const COMPLETE = 'Write a one-page summary of the report for the board. The risk: an error means rework before the meeting.'

async function openChat(page: Page) {
  await signUp(page)
  await expect(page.locator('[data-chat-screen]')).toBeVisible()
}

// The chat list is the sidebar.
const chatList = (page: Page) => page.locator('[data-chat-sidebar] .chat-open')

async function send(page: Page, text: string) {
  await page.locator('[data-chat-input]').fill(text)
  await page.locator('[data-chat-send]').click()
  await expect(page.locator('[data-chat-message="assistant"]').last()).toHaveText(new RegExp(`Fake answer: ${text}`))
}

test('a chat sends messages, shows the answers and keeps them after a reload', async ({ page }) => {
  await openChat(page)
  await expect(page.getByText('What do you need to do?')).toBeVisible()
  await send(page, 'Explain what an API is.')
  await expect(chatList(page)).toHaveText(['Explain what an API is.'])
  // Enter sends, Shift+Enter would add a line.
  await page.locator('[data-chat-input]').fill('Give one example.')
  await page.keyboard.press('Enter')
  await expect(page.locator('[data-chat-message="assistant"]')).toHaveCount(2)
  await expect(page.locator('[data-chat-message="assistant"]').last()).toContainText('Give one example.')

  await page.reload()
  await chatList(page).filter({ hasText: 'Explain what an API is.' }).click()
  await expect(page.locator('[data-chat-message]')).toHaveCount(4)
})

test('new chat starts empty and a chat can be deleted', async ({ page }) => {
  await openChat(page)
  await send(page, 'First chat')
  await page.getByRole('button', { name: 'New chat' }).click()
  await expect(page.locator('[data-chat-message]')).toHaveCount(0)
  await send(page, 'Second chat')
  await expect(chatList(page)).toHaveText(['Second chat', 'First chat'])
  await page.getByRole('button', { name: 'Delete First chat' }).click()
  await expect(chatList(page)).toHaveText(['Second chat'])
})

test('Analyse opens the analysis panel; Send carries the analysis with the message', async ({ page }) => {
  await openChat(page)
  const drawer = page.locator('[data-analysis-drawer]')
  await expect(drawer).toBeHidden()
  await page.locator('[data-chat-input]').fill(VAGUE)
  await page.locator('[data-analyse-button]').click()
  await expect(drawer.getByText('50/100')).toBeVisible()
  await expect(drawer.getByText('Clarification suggested')).toBeVisible()
  await expect(page.locator('[data-chat-message]')).toHaveCount(0) // Analyse never sends.

  await page.locator('[data-chat-input]').fill(COMPLETE)
  await expect(drawer.getByText('The message changed since this analysis')).toBeVisible()
  await closePanel(page)
  const reanalysis = page.waitForRequest(request => request.url().endsWith('/api/analyze'))
  await page.locator('[data-analyse-button]').click()
  expect((await reanalysis).postDataJSON().previous_analysis_id).toBeTruthy()
  await expect(drawer.getByText('What changed since the previous analysis')).toBeVisible()
  await expect(page.getByText('Recommended:')).toBeVisible()

  await closePanel(page)
  await expect(drawer).toBeHidden()
  const sent = page.waitForRequest(request => /\/api\/chats\/[^/]+\/messages$/.test(request.url()))
  await page.locator('[data-chat-send]').click()
  expect((await sent).postDataJSON().analysis_id).toBeTruthy()
  await expect(page.locator('[data-analysis-chip]')).toHaveText('Analysis 100/100')

  // The message's chip reopens the panel; its own button closes it.
  await page.locator('[data-analysis-chip]').click()
  await expect(drawer.getByText('100/100')).toBeVisible()
  await closePanel(page)
  await expect(drawer).toBeHidden()
})

test('the panel covers the message box on wide screens and sends with its own button', async ({ page }) => {
  await openChat(page)
  await page.locator('[data-chat-input]').fill(VAGUE)
  await page.locator('[data-analyse-button]').click()
  const drawer = page.locator('[data-analysis-drawer]')
  await expect(drawer.getByText('50/100')).toBeVisible()
  // Full height, over the chat and the right end of the message box.
  const covered = await page.evaluate(() => {
    const send = document.querySelector('[data-chat-send]')!.getBoundingClientRect()
    const hit = document.elementFromPoint(send.left + send.width / 2, send.top + send.height / 2)
    return !!hit?.closest('[data-analysis-drawer]')
  })
  expect(covered).toBe(true)
  await closePanel(page)
  await page.locator('[data-chat-input]').fill(COMPLETE)
  await page.locator('[data-analyse-button]').click()
  await expect(drawer.getByText('100/100')).toBeVisible()
  const sent = page.waitForRequest(request => /\/api\/chats\/[^/]+\/messages$/.test(request.url()))
  await drawer.locator('[data-drawer-send]').click()
  expect((await sent).postDataJSON().analysis_id).toBeTruthy()
  await expect(drawer).toBeHidden()
  await expect(page.locator('[data-analysis-chip]')).toHaveText('Analysis 100/100')
})

test('a message sent without analysing it has no analysis chip', async ({ page }) => {
  await openChat(page)
  await page.locator('[data-chat-input]').fill(VAGUE)
  await page.locator('[data-analyse-button]').click()
  await expect(page.locator('[data-analysis-drawer]').getByText('50/100')).toBeVisible()
  await closePanel(page)
  // Edited after the analysis: the analysis no longer describes this text.
  await send(page, 'Something else entirely.')
  await expect(page.locator('[data-analysis-chip]')).toHaveCount(0)
})

test('the analysis panel closes with its own button', async ({ page }) => {
  await openChat(page)
  await page.locator('[data-chat-input]').fill(VAGUE)
  await page.locator('[data-analyse-button]').click()
  const drawer = page.locator('[data-analysis-drawer]')
  await expect(drawer.getByText('50/100')).toBeVisible()
  await page.getByRole('button', { name: 'Close analysis' }).click()
  await expect(drawer).toBeHidden()
  // Before sending, "Recommended: …" next to Analyse reopens it.
  await page.locator('[data-analysis-open]').click()
  await expect(drawer.getByText('50/100')).toBeVisible()
})

test('answers are rendered as Markdown and raw HTML is not', async ({ page }) => {
  await openChat(page)
  await page.locator('[data-chat-input]').fill('Answer in markdown please')
  await page.locator('[data-chat-send]').click()
  const answer = page.locator('[data-chat-message="assistant"]').last()
  await expect(answer.getByRole('heading', { name: 'Steps' })).toBeVisible()
  await expect(answer.locator('strong', { hasText: 'Sort' })).toBeVisible()
  await expect(answer.locator('ol li')).toHaveCount(2)
  await expect(answer.locator('table td').first()).toHaveText('8')
  await expect(answer.locator('pre code')).toContainText("print('hi')")
  await expect(answer.locator('img')).toHaveCount(0)
  expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined()
})

test('images in an answer are never loaded, only offered as a link (C01)', async ({ page }) => {
  const fetched: string[] = []
  page.on('request', request => { if (request.url().includes('127.0.0.1:9')) fetched.push(request.url()) })
  await openChat(page)
  await page.locator('[data-chat-input]').fill('Answer in markdown please')
  await page.locator('[data-chat-send]').click()
  const answer = page.locator('[data-chat-message="assistant"]').last()
  await expect(answer.getByRole('link', { name: 'Image: pixel (not loaded)' })).toBeVisible()
  await expect(answer.locator('img')).toHaveCount(0)
  // A link whose unsafe scheme was removed is plain text, not a link.
  await expect(answer.getByText('bad', { exact: true })).toBeVisible()
  await expect(answer.getByRole('link', { name: 'bad' })).toHaveCount(0)
  expect(fetched).toEqual([])
})

test('a failed Send gives the message back instead of losing it (C49)', async ({ page }) => {
  await openChat(page)
  await page.route(/\/api\/chats\/[^/]+\/messages$/, route => route.fulfill({ status: 500, json: { detail: 'internal_error' } }), { times: 1 })
  await page.locator('[data-chat-input]').fill('Keep this text')
  await page.locator('[data-chat-send]').click()
  await expect(page.getByRole('alert')).toContainText('Your message was not sent')
  await expect(page.locator('[data-chat-input]')).toHaveValue('Keep this text')
  await expect(page.locator('[data-chat-message="user"]')).toHaveCount(0)
  await page.locator('[data-chat-send]').click()
  await expect(page.locator('[data-chat-message="assistant"]').last()).toHaveText(/Fake answer: Keep this text/)
})

test('an answer cut mid-stream shows what the server stored, not an endless "…" (C50)', async ({ page }) => {
  await openChat(page)
  await page.route(/\/api\/chats\/[^/]+\/messages$/, async route => {
    // The server answers in full; the connection is cut after the first event.
    const response = await route.fetch()
    const body = await response.text()
    await route.fulfill({ response, body: body.slice(0, body.indexOf('\n\n') + 2) })
  }, { times: 1 })
  await page.locator('[data-chat-input]').fill('Explain caching.')
  await page.locator('[data-chat-send]').click()
  await expect(page.getByRole('alert')).toContainText('The answer was interrupted')
  await expect(page.locator('[data-chat-message="assistant"]').last()).toHaveText(/Fake answer: Explain caching\./)
  await expect(page.locator('[data-chat-input]')).toHaveValue('')
})

test('without the chat module the Assistant page is shown', async ({ page }) => {
  await page.route('**/api/features', route => route.fulfill({ json: { prompt_coach: true, chat: false } }))
  await signUp(page)
  await expect(page.getByText('Choose capability with confidence.')).toBeVisible()
  await expect(page.locator('[data-chat-screen]')).toHaveCount(0)
})

test('"Always analyse before sending" is off by default; on, Send analyses first and carries the analysis', async ({ page }) => {
  await openChat(page)
  const drawer = page.locator('[data-analysis-drawer]')
  // Off by default: Send does not analyse.
  const plain = page.waitForRequest(request => /\/api\/chats\/[^/]+\/messages$/.test(request.url()))
  await send(page, 'Explain what an API is.')
  expect((await plain).postDataJSON().analysis_id).toBeFalsy()
  await expect(page.locator('[data-analysis-chip]')).toHaveCount(0)

  await goTo(page, 'Profile')
  const toggle = page.getByRole('switch', { name: 'Always analyse before sending' })
  await expect(toggle).not.toBeChecked()
  const saved = page.waitForResponse(response => response.url().endsWith('/api/chat/settings') && response.request().method() === 'PUT')
  await toggle.click()
  expect((await saved).status()).toBe(200)
  await expect(toggle).toBeChecked()

  // On: one click on Send analyses, then sends with that analysis; the panel stays closed.
  await goTo(page, 'Assistant')
  const analysed = page.waitForRequest(request => request.url().endsWith('/api/analyze'))
  const sent = page.waitForRequest(request => /\/api\/chats\/[^/]+\/messages$/.test(request.url()))
  await page.locator('[data-chat-input]').fill(COMPLETE)
  await page.locator('[data-chat-send]').click()
  expect((await analysed).postDataJSON().task).toBe(COMPLETE)
  expect((await sent).postDataJSON().analysis_id).toBeTruthy()
  await expect(page.locator('[data-chat-message="assistant"]').last()).toContainText('Fake answer:')
  await expect(page.locator('[data-analysis-chip]')).toHaveText('Analysis 100/100')
  await expect(drawer).toBeHidden()
  await expect(page.locator('[data-chat-message]')).toHaveCount(4) // Same chat, not a second one.

  // A message already analysed by hand is not analysed twice.
  await page.locator('[data-chat-input]').fill(VAGUE)
  await page.locator('[data-analyse-button]').click()
  await expect(drawer.getByText('50/100')).toBeVisible()
  await closePanel(page)
  let analyses = 0
  page.on('request', request => { if (request.url().endsWith('/api/analyze')) analyses += 1 })
  await page.locator('[data-chat-send]').click()
  await expect(page.locator('[data-chat-message]')).toHaveCount(6)
  expect(analyses).toBe(0)

  // The choice is kept for the account.
  await page.reload()
  await goTo(page, 'Profile')
  await expect(page.getByRole('switch', { name: 'Always analyse before sending' })).toBeChecked()
})

test('a chat deleted elsewhere while open does not receive the next message', async ({ page }) => {
  await openChat(page)
  await send(page, 'Explain what an API is.')
  const [first] = await (await page.request.get('/api/chats')).json()
  // Deleted from another page or tab; this page learns of it when it next refreshes.
  await goTo(page, 'My progress')
  expect((await page.request.delete(`/api/chats/${first.id}`)).ok()).toBe(true)
  await page.evaluate(() => window.dispatchEvent(new Event('adaptai-progress-updated')))
  await goTo(page, 'Assistant')
  await expect(page.locator('[data-chat-message]')).toHaveCount(0)
  await send(page, 'Give one example.')
  const chats = await (await page.request.get('/api/chats')).json()
  expect(chats.map((chat: { id: string }) => chat.id)).not.toContain(first.id)
  expect(chats).toHaveLength(1)
})
