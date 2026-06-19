// @ts-check
const { test, expect } = require('@playwright/test');

test.describe('Cluster Readiness Blade — Assessed Cluster', () => {

    test.beforeEach(async ({ page }) => {
        await page.goto('/?t=' + Date.now() + '#/clusters/my-standard-cluster');
        await page.waitForTimeout(500);
    });

    test('shows blade title with cluster name', async ({ page }) => {
        await expect(page.getByText('my-standard-cluster | Automatic readiness')).toBeVisible();
    });

    test('shows readiness score percentage', async ({ page }) => {
        await expect(page.getByText('% ready')).toBeVisible();
    });

    test('shows workload category counts', async ({ page }) => {
        await expect(page.getByText('Compatible')).toBeVisible();
        await expect(page.getByText('Require changes')).toBeVisible();
        await expect(page.getByText('Incompatible')).toBeVisible();
    });

    test('shows Auto-fixed category', async ({ page }) => {
        await expect(page.getByText('Auto-fixed')).toBeVisible();
    });

    test('shows cluster configuration findings section', async ({ page }) => {
        await expect(page.getByText('Cluster configuration findings')).toBeVisible();
    });

    test('shows specific cluster config finding about networking', async ({ page }) => {
        await expect(page.getByText('Azure CNI Overlay with Cilium must be enabled')).toBeVisible();
    });

    test('shows workload findings section', async ({ page }) => {
        await expect(page.getByText('Workload findings')).toBeVisible();
    });

    test('workload findings table shows severity and namespace columns', async ({ page }) => {
        const tableArea = page.locator('#workloadTableContainer');
        await expect(tableArea.getByText('Severity').first()).toBeVisible();
        await expect(tableArea.getByText('Namespace').first()).toBeVisible();
    });

    test('shows tab bar with Cluster readiness and Repository assessment', async ({ page }) => {
        await expect(page.getByText('Cluster readiness')).toBeVisible();
        await expect(page.getByText('Repository assessment')).toBeVisible();
    });

    test('tab switching to Repository assessment works', async ({ page }) => {
        await page.locator('.tab-bar').getByText('Repository assessment').click();
        await expect(page).toHaveURL(/#.*repo-assessment/);
    });

    test('command bar has Refresh, Export JSON, Connect repository', async ({ page }) => {
        await expect(page.getByText('Refresh')).toBeVisible();
        await expect(page.getByText('Export JSON')).toBeVisible();
        await expect(page.getByText('Connect repository').first()).toBeVisible();
    });

    test('command bar has Learn about AKS Automatic link', async ({ page }) => {
        await expect(page.getByText('Learn about AKS Automatic →')).toBeVisible();
    });

    test('shows assessment info banner with constraint spec version', async ({ page }) => {
        await expect(page.getByText('Constraint spec version')).toBeVisible();
    });

    test('next steps section shows CLI command', async ({ page }) => {
        await page.evaluate(() => document.querySelector('.portal-content').scrollTo(0, 9999));
        await page.waitForTimeout(300);
        await expect(page.getByText('az aks automatic assess')).toBeVisible();
    });

    test('severity filter dropdown is present in workload table', async ({ page }) => {
        const severityFilter = page.locator('#wfSeverityFilter');
        await expect(severityFilter).toBeVisible();
        // Filter to incompatible only
        await severityFilter.selectOption('incompatible');
        await page.waitForTimeout(300);
        // Should show fewer rows — all incompatible workloads
        await expect(page.getByText('Incompatible').first()).toBeVisible();
    });

    test('namespace filter dropdown is present', async ({ page }) => {
        const nsFilter = page.locator('#wfNsFilter');
        await expect(nsFilter).toBeVisible();
    });

    test('kind filter dropdown is present', async ({ page }) => {
        const kindFilter = page.locator('#wfKindFilter');
        await expect(kindFilter).toBeVisible();
    });

});

test.describe('Cluster Readiness Blade — Unassessed Cluster', () => {

    test('shows empty state for unassessed cluster', async ({ page }) => {
        await page.goto('/?t=' + Date.now() + '#/clusters/aks-dev-westus3');
        await page.waitForTimeout(500);
        await expect(page.getByText('Check if your workloads are ready')).toBeVisible();
        await expect(page.getByText('Run assessment')).toBeVisible();
    });

    test('simulate assessment on unassessed cluster', async ({ page }) => {
        await page.goto('/?t=' + Date.now() + '#/clusters/aks-dev-westus3');
        await page.waitForTimeout(500);
        await page.getByText('Run assessment').click();
        // Wait for simulation (3 seconds + buffer)
        await page.waitForTimeout(4500);
        // Should now show the dashboard
        await expect(page.getByText('% ready')).toBeVisible({ timeout: 5000 });
    });

});

test.describe('Cluster Readiness Blade — Second Assessed Cluster', () => {

    test('shows readiness blade for aks-prod-eastus2', async ({ page }) => {
        await page.goto('/?t=' + Date.now() + '#/clusters/aks-prod-eastus2');
        await page.waitForTimeout(500);
        await expect(page.getByText('aks-prod-eastus2 | Automatic readiness')).toBeVisible();
        await expect(page.getByText('% ready')).toBeVisible();
    });

});
