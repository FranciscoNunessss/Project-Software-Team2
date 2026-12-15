import { execFileSync } from 'node:child_process'
import { expect, test } from '@playwright/test'
import { signUp } from './helpers'

// WS3 TL1 to TL5 on the demo seed (scripts/seed_demo.py): the group learning panels, the 5-member
// rule and the team goal. The seed writes into the e2e backend's schema (E2E_SCHEMA).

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

test('the demo groups show how they learn, and a manager sets the team goal', async ({ page }) => {
  await signUp(page)
  const email = (await (await page.request.get('/api/auth/me')).json()).email
  seedDemo('--reset') // a retry starts from an empty demo
  seedDemo('--admin-email', email)

  await page.reload()
  await page.locator('[data-sidebar-nav] .menu-item', { hasText: 'Team' }).click()
  const group = (name: string) => page.locator('.team-groups > li', { hasText: name })

  // Interns has 4 members: no learning number at all.
  await group('Interns').getByRole('button', { name: 'Dashboard' }).click()
  const empty = page.locator('[data-team-learning]')
  await expect(empty).toContainText('Not assessed yet')
  await expect(empty).toContainText('No shared pattern to show.')
  await page.getByRole('button', { name: '← Teams' }).click()

  // Engineering: radar with a text table, level distribution, patterns with advice, response rate.
  await group('Engineering').getByRole('button', { name: 'Dashboard' }).click()
  const panels = page.locator('[data-team-learning]')
  await expect(panels.locator('[data-learning-radar]')).toBeVisible()
  // C42: the closed weeks end on the Sunday before the open week, not on its Monday.
  const closed = (await page.getByText(/Closed weeks up to \d{4}-\d{2}-\d{2}/).first().innerText()).match(/\d{4}-\d{2}-\d{2}/)![0]
  expect(new Date(`${closed}T00:00:00Z`).getUTCDay()).toBe(0)
  const objective = panels.locator('tr', { hasText: 'Objective' })
  await expect(objective).not.toContainText('Not enough members')
  await expect(objective.locator('td')).toHaveCount(6) // level, trend and 4 level counts
  await expect(panels.locator('.team-patterns li').first()).toContainText('Advice for the team:')
  await expect(panels.locator('.team-tile', { hasText: 'Feedback response rate' })).toContainText('%')
  await expect(panels).not.toContainText('Demo tasks') // no task text anywhere

  // The manager picks a suggested goal; this week has no tasks, so no progress is shown.
  const goal = panels.locator('[data-team-goal]')
  await expect(goal).toContainText('No team goal yet.')
  const option = goal.locator('[data-team-goal-option]').first()
  const chosen = await option.textContent()
  await option.click()
  await expect(goal).toContainText(chosen!)
  await expect(goal).toContainText('Progress appears once at least 5 members have tasks this week.')

  seedDemo('--reset')
})
