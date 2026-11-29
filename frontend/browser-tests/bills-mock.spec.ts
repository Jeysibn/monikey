import { expect, test } from '@playwright/test'

import { hasRealApi } from './fixtures'

/*
 * Upcoming Bills smoke on the built-in mock data (today is 2026-10-25): the card lists the overdue bill first,
 * paying one opens Quick Add prefilled and removes that occurrence. Skipped on the real API, whose dates differ.
 */
test.beforeEach(async ({ page, request }) => {
  test.skip(await hasRealApi(request), 'mock data only')
  await page.emulateMedia({ reducedMotion: 'reduce' })
})

for (const [label, width, height] of [['mobile', 390, 844], ['desktop', 1440, 900]] as const) {
  test(`upcoming bills: overdue first, pay removes the occurrence (${label})`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await page.goto('/')
    const region = page.getByRole('region', { name: 'Upcoming bills' })
    await expect(region).toBeVisible()
    const rows = region.locator('[data-bill-row]')
    await expect(rows.first()).toContainText('Internet')
    await expect(rows.first()).toContainText('Overdue by 5 days')
    await expect(region.getByText('Streaming')).toHaveCount(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)

    await region.getByRole('button', { name: /^Pay Electricity/ }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    await dialog.getByRole('button', { name: 'Save expense' }).click()
    await expect(dialog).toBeHidden()
    await expect(region.locator('[data-bill-row="2:2026-10"]')).toHaveCount(0)
    await expect(region.locator('[data-bill-row="1:2026-10"]')).toHaveCount(1)
  })
}
