// @ts-check
const { test, expect } = require('@playwright/test');

test.describe('Cluster List Blade', () => {

    test.beforeEach(async ({ page }) => {
        await page.goto('/?t=' + Date.now() + '#/clusters');
        await page.waitForTimeout(500);
    });

    test('shows blade title', async ({ page }) => {
        await expect(page.getByText('Kubernetes center | Clusters')).toBeVisible();
    });

    test('shows all 5 clusters', async ({ page }) => {
        await expect(page.getByText('my-standard-cluster')).toBeVisible();
        await expect(page.getByText('aks-prod-eastus2')).toBeVisible();
        await expect(page.getByText('aks-dev-westus3')).toBeVisible();
        await expect(page.getByText('aks-auto-prod')).toBeVisible();
        await expect(page.getByText('aks-auto-staging')).toBeVisible();
    });

    test('shows description text', async ({ page }) => {
        await expect(page.getByText('Effortlessly manage, scale, and perform operations')).toBeVisible();
    });

    test('shows total cluster count', async ({ page }) => {
        await expect(page.getByText('Total clusters:')).toBeVisible();
    });

    test('shows readiness scores for assessed clusters', async ({ page }) => {
        await expect(page.getByText('74%')).toBeVisible();
        await expect(page.getByText('92%')).toBeVisible();
    });

    test('shows "Assess" action for unassessed cluster', async ({ page }) => {
        await expect(page.getByText('⊕ Assess')).toBeVisible();
    });

    test('shows "View results" for assessed clusters', async ({ page }) => {
        const viewResults = page.getByText('View results');
        await expect(viewResults.first()).toBeVisible();
    });

    test('shows Kubernetes version column values', async ({ page }) => {
        await expect(page.getByText('1.29.4')).toBeVisible();
        await expect(page.getByText('1.30.2')).toBeVisible();
    });

    test('shows Power state column with Running badges', async ({ page }) => {
        const runningBadges = page.getByText('Running');
        expect(await runningBadges.count()).toBeGreaterThanOrEqual(5);
    });

    test('shows resource group column', async ({ page }) => {
        await expect(page.getByText('rg-platform')).toBeVisible();
        await expect(page.getByText('rg-production')).toBeVisible();
        await expect(page.getByText('rg-dev')).toBeVisible();
    });

    test('shows location column', async ({ page }) => {
        await expect(page.getByText('East US 2').first()).toBeVisible();
        await expect(page.getByText('West US 3')).toBeVisible();
    });

    test('filter by name works', async ({ page }) => {
        await page.getByPlaceholder('Filter for any field').fill('prod');
        await page.waitForTimeout(500);
        await expect(page.getByText('aks-prod-eastus2')).toBeVisible();
        await expect(page.locator('#clusterListTableContainer').getByText('my-standard-cluster')).not.toBeVisible();
    });

    test('filter by name with no match shows empty table', async ({ page }) => {
        await page.getByPlaceholder('Filter for any field').fill('nonexistent-cluster');
        await page.waitForTimeout(500);
        await expect(page.getByText('No clusters found.')).toBeVisible();
    });

    test('clicking cluster name navigates to readiness blade', async ({ page }) => {
        await page.getByText('my-standard-cluster').first().click();
        await expect(page.getByText('my-standard-cluster | Automatic readiness')).toBeVisible({ timeout: 5000 });
    });

    test('shows SKU column with Automatic and Standard badges', async ({ page }) => {
        const automaticBadges = page.locator('.sku-automatic');
        expect(await automaticBadges.count()).toBeGreaterThanOrEqual(2);
        await expect(page.getByText('Standard').first()).toBeVisible();
    });

    test('shows "Already Automatic" for Automatic clusters in readiness column', async ({ page }) => {
        await expect(page.getByText('Already Automatic').first()).toBeVisible();
    });

    test('command bar has Create and Refresh buttons', async ({ page }) => {
        await expect(page.getByText('Create')).toBeVisible();
        await expect(page.getByText('Refresh')).toBeVisible();
    });

});
