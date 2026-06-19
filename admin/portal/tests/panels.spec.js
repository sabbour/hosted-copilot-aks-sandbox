// @ts-check
const { test, expect } = require('@playwright/test');

test.describe('Side Panels', () => {

    test.beforeEach(async ({ page }) => {
        await page.goto('/?t=' + Date.now() + '#/clusters/my-standard-cluster');
        await page.waitForTimeout(500);
    });

    test('clicking "View details" on cluster finding opens panel', async ({ page }) => {
        // Scroll to cluster configuration findings section
        await page.evaluate(() => document.querySelector('.portal-content').scrollTo(0, 500));
        await page.waitForTimeout(300);
        const viewDetails = page.getByText('View details →');
        await expect(viewDetails.first()).toBeVisible({ timeout: 5000 });
        await viewDetails.first().click();
        await page.waitForTimeout(500);
        // Panel should open
        await expect(page.locator('.panel-overlay')).toBeVisible();
        await expect(page.getByText('Cluster configuration:')).toBeVisible();
    });

    test('panel shows finding description and remediation', async ({ page }) => {
        await page.evaluate(() => document.querySelector('.portal-content').scrollTo(0, 500));
        await page.waitForTimeout(300);
        const viewDetails = page.getByText('View details →');
        await expect(viewDetails.first()).toBeVisible({ timeout: 5000 });
        await viewDetails.first().click();
        await page.waitForTimeout(500);
        await expect(page.locator('.panel-overlay')).toBeVisible();
        // Check for remediation section
        await expect(page.getByText('Remediation')).toBeVisible();
        // Check for constraint ID
        await expect(page.getByText('Constraint ID')).toBeVisible();
    });

    test('panel close button works', async ({ page }) => {
        await page.evaluate(() => document.querySelector('.portal-content').scrollTo(0, 500));
        await page.waitForTimeout(300);
        const viewDetails = page.getByText('View details →');
        await expect(viewDetails.first()).toBeVisible({ timeout: 5000 });
        await viewDetails.first().click();
        await page.waitForTimeout(500);
        await expect(page.locator('.panel-overlay')).toBeVisible();
        // Click the "Close" button in the panel footer
        await page.locator('.panel-footer').getByText('Close').click();
        await page.waitForTimeout(400);
        await expect(page.locator('.panel-overlay')).not.toBeVisible();
    });

    test('clicking workload row opens workload detail panel', async ({ page }) => {
        // Scroll down to the workload findings table
        await page.evaluate(() => document.querySelector('.portal-content').scrollTo(0, 900));
        await page.waitForTimeout(300);
        // Click the first clickable row in the workload table (one with issues)
        const workloadTable = page.locator('#workloadFindingsTable');
        const firstRow = workloadTable.locator('tbody tr[onclick]').first();
        await expect(firstRow).toBeVisible({ timeout: 5000 });
        await firstRow.click();
        await page.waitForTimeout(500);
        await expect(page.locator('.panel-overlay')).toBeVisible();
    });

    test('panel shows documentation link', async ({ page }) => {
        await page.evaluate(() => document.querySelector('.portal-content').scrollTo(0, 500));
        await page.waitForTimeout(300);
        const viewDetails = page.getByText('View details →');
        await expect(viewDetails.first()).toBeVisible({ timeout: 5000 });
        await viewDetails.first().click();
        await page.waitForTimeout(500);
        await expect(page.locator('.panel-overlay')).toBeVisible();
        await expect(page.getByText('Documentation')).toBeVisible();
        await expect(page.getByText('View documentation →')).toBeVisible();
    });

    test('clicking panel overlay backdrop closes the panel', async ({ page }) => {
        await page.evaluate(() => document.querySelector('.portal-content').scrollTo(0, 500));
        await page.waitForTimeout(300);
        const viewDetails = page.getByText('View details →');
        await expect(viewDetails.first()).toBeVisible({ timeout: 5000 });
        await viewDetails.first().click();
        await page.waitForTimeout(500);
        await expect(page.locator('.panel-overlay')).toBeVisible();
        // Click on the overlay backdrop (not the panel container)
        await page.locator('#panelOverlay').click({ position: { x: 10, y: 300 } });
        await page.waitForTimeout(400);
        await expect(page.locator('.panel-overlay')).not.toBeVisible();
    });

});
