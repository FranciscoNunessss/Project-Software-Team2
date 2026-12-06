import { execFileSync } from 'node:child_process'
import { expect, test } from '@playwright/test'
import { signUp } from './helpers'

// WS3 T6 on the demo seed (scripts/seed_demo.py): a manager sets a monthly budget, sees the spend
// against it, and the Team page warns about it. Interns (4 members) shows no spend (5-member rule).

function seedDemo(...args: string[]) {
  execFileSync('uv', ['run', 'python', 'scripts/seed_demo.py', ...args, '--yes'], {
    cwd: '..',
    env: {
      ...process.env,
      ADAPTAI_ENVIRONMENT: 'local',
      ADAPTAI_DATABASE_URL: process.env.ADAPTAI_TEST_DATABASE_URL ?? 'postgresql://adaptai:adaptai@127.0.0.1:55432/adaptai',
      ADAPTAI_DATABASE_SCHEMA: process.env.E2E_SCHEMA!,
    },
    stdio: 'pipe',
  })
}

test('a manager sets a monthly budget, sees the spend and gets a notice on the Team page', async ({ page }) => {
  await signUp(page)
  const email = (await (await page.request.get('/api/auth/me')).json()).email
  seedDemo('--reset')
  seedDemo('--admin-email', email)

  await page.reload()
  await page.locator('[data-sidebar-nav] .menu-item', { hasText: 'Team' }).click()
  const group = (name: string) => page.locator('.team-groups > li', { hasText: name })
  await expect(page.locator('[data-budget-alert]')).toHaveCount(0)

  // Interns has 4 members: a budget can be set, but no spend and no state is shown.
  await group('Interns').getByRole('button', { name: 'Dashboard' }).click()
  const interns = page.locator('[data-team-budget]')
  await expect(interns).toContainText('No budget set')
  await interns.getByRole('button', { name: 'Set a budget' }).click()
  await interns.locator('[data-budget-cost]').fill('0.01')
  await interns.getByRole('button', { name: 'Save' }).click()
  await expect(page.locator('[data-team-budget="unknown"]')).toContainText('Not enough members')
  await page.getByRole('button', { name: '← Teams' }).click()
  await expect(page.locator('[data-budget-alert]')).toHaveCount(0)

  // Engineering: a tiny budget is crossed by this month's (demo) spend.
  await group('Engineering').getByRole('button', { name: 'Dashboard' }).click()
  const budget = page.locator('[data-team-budget]')
  await budget.getByRole('button', { name: 'Set a budget' }).click()
  await budget.locator('[data-budget-cost]').fill('0.01')
  await budget.locator('[data-budget-tokens]').fill('100000000')
  await budget.getByRole('button', { name: 'Save' }).click()
  await expect(budget.getByRole('button', { name: 'Change budget' })).toBeVisible()
  const state = await page.locator('[data-team-budget]').getAttribute('data-team-budget')
  // On the first hours of a month fewer than 5 people may have used AdaptAI yet.
  test.skip(state === 'unknown', 'Not enough demo members active yet this month')
  await expect(page.locator('[data-team-budget="over"]')).toContainText('Over budget')
  await expect(budget.getByRole('meter', { name: 'Estimated cost' })).toBeVisible()
  await expect(budget.getByRole('meter', { name: 'Tokens' })).toBeVisible()

  await page.getByRole('button', { name: '← Teams' }).click()
  const alert = page.locator('[data-budget-alert="over"]')
  await expect(alert).toHaveCount(1)
  await expect(alert).toContainText('Engineering is over its budget')

  // Removing the budget removes the notice.
  await group('Engineering').getByRole('button', { name: 'Dashboard' }).click()
  page.once('dialog', dialog => void dialog.accept())
  await page.locator('[data-team-budget]').getByRole('button', { name: 'Remove' }).click()
  await expect(page.locator('[data-team-budget="none"]')).toBeVisible()
  await page.getByRole('button', { name: '← Teams' }).click()
  await expect(page.locator('[data-budget-alert]')).toHaveCount(0)

  seedDemo('--reset')
})
