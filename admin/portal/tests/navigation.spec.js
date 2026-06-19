// @ts-check
const { test, expect } = require('@playwright/test');

test.describe('Navigation and Routing', () => {

    test.beforeEach(async ({ page }) => {
        // Skip login splash by clicking "Continue with demo data"
        await page.goto('/?t=' + Date.now());
        const skipBtn = page.getByText('Continue with demo data');
        if (await skipBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
            await skipBtn.click();
        }
        await page.waitForTimeout(500);
    });

    test('landing shows Kubernetes center sidebar items', async ({ page }) => {
        await expect(page.getByText('Overview')).toBeVisible();
        await expect(page.getByText('Clusters')).toBeVisible();
        await expect(page.getByText('Fleets')).toBeVisible();
        await expect(page.getByText('Managed namespaces')).toBeVisible();
    });

    test('landing shows dashboard cards', async ({ page }) => {
        await expect(page.getByText('Cluster power + operation status')).toBeVisible();
        await expect(page.getByText('Automatic readiness')).toBeVisible();
        await expect(page.getByText('Recently assessed clusters')).toBeVisible();
    });

    test('clicking Clusters navigates to cluster list', async ({ page }) => {
        await page.getByText('Clusters').click();
        await expect(page.getByText('Kubernetes center | Clusters')).toBeVisible({ timeout: 5000 });
    });

    test('clicking a cluster navigates to readiness blade', async ({ page }) => {
        await page.goto('/?t=' + Date.now() + '#/clusters');
        await page.waitForTimeout(500);
        await page.getByText('my-standard-cluster').first().click();
        await expect(page.getByText('Automatic readiness')).toBeVisible({ timeout: 5000 });
    });

    test('breadcrumbs navigate back to cluster list', async ({ page }) => {
        await page.goto('/?t=' + Date.now() + '#/clusters/my-standard-cluster');
        await page.waitForTimeout(500);
        // Click the "Clusters" breadcrumb link
        const breadcrumbs = page.locator('.blade-breadcrumbs');
        await breadcrumbs.getByText('Clusters').click();
        await expect(page).toHaveURL(/#\/clusters$/);
    });

    test('URL hash routing works for landing', async ({ page }) => {
        await page.goto('/?t=' + Date.now() + '#/');
        await expect(page.getByText('Kubernetes center')).toBeVisible({ timeout: 5000 });
    });

    test('URL hash routing works for cluster list', async ({ page }) => {
        await page.goto('/?t=' + Date.now() + '#/clusters');
        await expect(page.getByText('Kubernetes center | Clusters')).toBeVisible({ timeout: 5000 });
    });

    test('URL hash routing works for cluster readiness', async ({ page }) => {
        await page.goto('/?t=' + Date.now() + '#/clusters/my-standard-cluster');
        await expect(page.getByText('my-standard-cluster | Automatic readiness')).toBeVisible({ timeout: 5000 });
    });

    test('URL hash routing works for repo assessment', async ({ page }) => {
        await page.goto('/?t=' + Date.now() + '#/clusters/my-standard-cluster/repo-assessment');
        await expect(page.getByText('Repository assessment')).toBeVisible({ timeout: 5000 });
    });

    test('landing shows recently assessed clusters with links', async ({ page }) => {
        await expect(page.getByText('my-standard-cluster')).toBeVisible();
        await expect(page.getByText('aks-prod-eastus2')).toBeVisible();
    });

});
