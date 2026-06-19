// @ts-check
const { test, expect } = require('@playwright/test');

test.describe('Connect Repository Wizard', () => {

    test.beforeEach(async ({ page }) => {
        await page.goto('/?t=' + Date.now() + '#/clusters/my-standard-cluster');
        await page.waitForTimeout(500);
    });

    test('Connect repository button opens wizard', async ({ page }) => {
        await page.locator('.command-bar').getByText('Connect repository').click();
        await page.waitForTimeout(600);
        // Wizard overlay should be visible
        await expect(page.locator('.wizard-overlay')).toBeVisible();
    });

    test('wizard shows step indicators (Connect, Configure, Review)', async ({ page }) => {
        await page.locator('.command-bar').getByText('Connect repository').click();
        await page.waitForTimeout(600);
        await expect(page.getByText('Connect')).toBeVisible();
        await expect(page.getByText('Configure')).toBeVisible();
        await expect(page.getByText('Review')).toBeVisible();
    });

    test('wizard step 1 shows GitHub sign in button', async ({ page }) => {
        await page.locator('.command-bar').getByText('Connect repository').click();
        await page.waitForTimeout(600);
        await expect(page.getByText('Sign in with GitHub')).toBeVisible();
    });

    test('wizard step 1 shows info about permissions', async ({ page }) => {
        await page.locator('.command-bar').getByText('Connect repository').click();
        await page.waitForTimeout(600);
        await expect(page.getByText('read access to your repo')).toBeVisible();
    });

    test('wizard Cancel button closes wizard', async ({ page }) => {
        await page.locator('.command-bar').getByText('Connect repository').click();
        await page.waitForTimeout(600);
        await page.getByText('Cancel').click();
        await page.waitForTimeout(500);
        await expect(page.locator('.wizard-overlay')).not.toBeVisible();
    });

    test('wizard Next button is disabled without GitHub auth', async ({ page }) => {
        await page.locator('.command-bar').getByText('Connect repository').click();
        await page.waitForTimeout(600);
        const nextBtn = page.getByText('Next: Configure');
        await expect(nextBtn).toBeVisible();
        await expect(nextBtn).toBeDisabled();
    });

    test('wizard shows description text about connecting repo', async ({ page }) => {
        await page.locator('.command-bar').getByText('Connect repository').click();
        await page.waitForTimeout(600);
        await expect(page.getByText('Connect your GitHub repository to validate')).toBeVisible();
    });

});
