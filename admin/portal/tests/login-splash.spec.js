// @ts-check
const { test, expect } = require('@playwright/test');

test.describe('Login Splash Screen', () => {

    test('shows login splash on initial load', async ({ page }) => {
        await page.goto('/?t=' + Date.now());
        await expect(page.getByText('Sign in with Azure')).toBeVisible();
        await expect(page.getByText('Continue with demo data')).toBeVisible();
    });

    test('splash shows product title and description', async ({ page }) => {
        await page.goto('/?t=' + Date.now());
        await expect(page.getByText('Microsoft Azure')).toBeVisible();
        await expect(page.getByText('Sign in to assess your real clusters')).toBeVisible();
    });

    test('clicking "Continue with demo data" navigates to Kubernetes Center', async ({ page }) => {
        await page.goto('/?t=' + Date.now());
        await page.getByText('Continue with demo data').click();
        await expect(page.getByText('Kubernetes center')).toBeVisible({ timeout: 5000 });
        await expect(page.getByText('Cluster power + operation status')).toBeVisible();
    });

    test('splash does not show on deep link to clusters', async ({ page }) => {
        await page.goto('/?t=' + Date.now() + '#/clusters');
        await expect(page.getByText('Kubernetes center | Clusters')).toBeVisible({ timeout: 5000 });
        await expect(page.getByText('Sign in with Azure')).not.toBeVisible();
    });

    test('splash does not show on deep link to cluster readiness', async ({ page }) => {
        await page.goto('/?t=' + Date.now() + '#/clusters/my-standard-cluster');
        await expect(page.getByText('my-standard-cluster | Automatic readiness')).toBeVisible({ timeout: 5000 });
        await expect(page.getByText('Sign in with Azure')).not.toBeVisible();
    });

    test('after skipping splash, refresh does not show splash again', async ({ page }) => {
        await page.goto('/?t=' + Date.now());
        await page.getByText('Continue with demo data').click();
        await expect(page.getByText('Kubernetes center')).toBeVisible({ timeout: 5000 });
        // Reload the page — sessionStorage should prevent splash from reappearing
        await page.reload();
        await page.waitForTimeout(1000);
        await expect(page.getByText('Kubernetes center')).toBeVisible();
    });

});
