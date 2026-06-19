// @ts-check
const { test, expect } = require('@playwright/test');

test.describe('Generate Fix PRs Dialog', () => {

    test.beforeEach(async ({ page }) => {
        await page.goto('/?t=' + Date.now() + '#/clusters/my-standard-cluster/repo-assessment');
        await page.waitForTimeout(500);
    });

    test('Generate fix PRs button opens dialog on repo assessment tab', async ({ page }) => {
        const btn = page.locator('.command-bar').getByText('Generate fix PRs');
        await expect(btn).toBeVisible({ timeout: 5000 });
        await btn.click();
        await page.waitForTimeout(300);
        await expect(page.getByText('Generate pull requests with fixes')).toBeVisible();
    });

    test('dialog shows fix categories with checkboxes', async ({ page }) => {
        const btn = page.locator('.command-bar').getByText('Generate fix PRs');
        await expect(btn).toBeVisible({ timeout: 5000 });
        await btn.click();
        await page.waitForTimeout(300);
        await expect(page.getByText('Add resource requests')).toBeVisible();
        await expect(page.getByText('Pin image tags')).toBeVisible();
        await expect(page.getByText('Add readiness/liveness probes')).toBeVisible();
        await expect(page.getByText('Replace HostPath volumes')).toBeVisible();
    });

    test('dialog shows PR count estimate', async ({ page }) => {
        const btn = page.locator('.command-bar').getByText('Generate fix PRs');
        await expect(btn).toBeVisible({ timeout: 5000 });
        await btn.click();
        await page.waitForTimeout(300);
        await expect(page.getByText('Estimated PRs:')).toBeVisible();
    });

    test('dialog shows AI warning', async ({ page }) => {
        const btn = page.locator('.command-bar').getByText('Generate fix PRs');
        await expect(btn).toBeVisible({ timeout: 5000 });
        await btn.click();
        await page.waitForTimeout(300);
        await expect(page.getByText('AI-generated fixes are marked')).toBeVisible();
    });

    test('dialog Cancel closes dialog', async ({ page }) => {
        const btn = page.locator('.command-bar').getByText('Generate fix PRs');
        await expect(btn).toBeVisible({ timeout: 5000 });
        await btn.click();
        await page.waitForTimeout(300);
        await expect(page.getByText('Generate pull requests with fixes')).toBeVisible();
        await page.locator('.dialog-footer').getByText('Cancel').click();
        await page.waitForTimeout(300);
        await expect(page.locator('.dialog-overlay .dialog')).not.toBeVisible();
    });

});

test.describe('Disconnect Repository Dialog', () => {

    test.beforeEach(async ({ page }) => {
        await page.goto('/?t=' + Date.now() + '#/clusters/my-standard-cluster/repo-assessment');
        await page.waitForTimeout(500);
    });

    test('Disconnect repo button opens confirmation dialog', async ({ page }) => {
        const btn = page.locator('.command-bar').getByText('Disconnect repo');
        await expect(btn).toBeVisible({ timeout: 5000 });
        await btn.click();
        await page.waitForTimeout(300);
        await expect(page.getByText('Disconnect repository')).toBeVisible();
        await expect(page.getByText('removes the GitHub OAuth token')).toBeVisible();
    });

    test('disconnect dialog Cancel closes dialog', async ({ page }) => {
        const btn = page.locator('.command-bar').getByText('Disconnect repo');
        await expect(btn).toBeVisible({ timeout: 5000 });
        await btn.click();
        await page.waitForTimeout(300);
        await expect(page.getByText('Disconnect repository')).toBeVisible();
        await page.locator('.dialog-footer').getByText('Cancel').click();
        await page.waitForTimeout(300);
        await expect(page.locator('.dialog-overlay .dialog')).not.toBeVisible();
    });

    test('disconnect dialog shows Disconnect button with danger style', async ({ page }) => {
        const btn = page.locator('.command-bar').getByText('Disconnect repo');
        await expect(btn).toBeVisible({ timeout: 5000 });
        await btn.click();
        await page.waitForTimeout(300);
        await expect(page.locator('.dialog-footer .btn-danger')).toBeVisible();
    });

});
