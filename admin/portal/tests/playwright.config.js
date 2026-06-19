const { defineConfig } = require('@playwright/test');

module.exports = defineConfig({
    testDir: '.',
    timeout: 30000,
    retries: 0,
    use: {
        baseURL: 'http://localhost:8080',
        headless: true,
        screenshot: 'only-on-failure',
    },
    webServer: {
        command: 'npx serve -s .. -l 8080',
        port: 8080,
        reuseExistingServer: true,
    },
});
