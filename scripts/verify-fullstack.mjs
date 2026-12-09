/**
 * @file verify-fullstack.mjs
 * @description Reproducible Playwright Chromium end-to-end verification script
 * for DispatchIQ (full UI + live worker + API integration).
 *
 * Requires `playwright-core` (can be installed ephemerally outside package.json
 * with `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm install --no-save playwright-core`)
 * and Chromium/Chrome executable via `PLAYWRIGHT_EXECUTABLE_PATH`.
 */
/* global document, window */

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const BASE_WEB = (process.env.E2E_WEB_URL || 'http://localhost:5173').replace(/\/+$/, '');
const BASE_API = (process.env.E2E_API_URL || 'http://localhost:3000').replace(/\/+$/, '');
const SCREENSHOT_DIR =
  process.env.E2E_SCREENSHOT_DIR || path.join(os.tmpdir(), 'dispatchiq-e2e-screenshots');
const CHROME_PATH = process.env.PLAYWRIGHT_EXECUTABLE_PATH || undefined;
const TEST_PASSWORD = process.env.E2E_TEST_PASSWORD || `DiqE2e!${Date.now()}`;
const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL || '';
const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD || '';

async function loadChromium() {
  const pwModule = process.env.PLAYWRIGHT_CORE_PATH || 'playwright-core';
  try {
    const pw = await import(pwModule);
    return pw.chromium;
  } catch {
    throw new Error(
      'playwright-core is not installed. Run in a temporary directory: PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm install --no-save playwright-core',
    );
  }
}

async function apiJson(pathname, { method = 'GET', token, apiKey, body } = {}) {
  const headers = {};
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (apiKey) {
    headers['X-API-Key'] = apiKey;
  }
  const res = await fetch(`${BASE_API}${pathname}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  return { status: res.status, data };
}

async function run() {
  await fs.mkdir(SCREENSHOT_DIR, { recursive: true });
  const chromium = await loadChromium();

  const uniqueSuffix = Date.now();
  const userAEmail = `e2e-user-a-${uniqueSuffix}@dispatchiq.dev`;
  const userBEmail = `e2e-user-b-${uniqueSuffix}@dispatchiq.dev`;

  const browser = await chromium.launch({
    ...(CHROME_PATH ? { executablePath: CHROME_PATH } : {}),
    headless: true,
    args: ['--no-first-run', '--no-default-browser-check'],
  });

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();

  const consoleErrors = [];
  const pageErrors = [];
  const serverErrors = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });
  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });
  page.on('response', (res) => {
    if (res.status() >= 500) {
      serverErrors.push(`${res.status()} ${res.url()}`);
    }
  });

  try {
    // 1. Unauthenticated redirect -> /login
    await page.goto(`${BASE_WEB}/jobs`, { waitUntil: 'networkidle' });
    await page.waitForURL('**/login');
    await page.getByRole('heading', { name: /sign in to dispatchiq/i }).waitFor();
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '01-login.png') });

    // 2. Register isolated USER account
    await page.getByRole('link', { name: /create one/i }).click();
    await page.waitForURL('**/register');
    await page.locator('#register-email').waitFor();
    await page.locator('#register-email').fill(userAEmail);
    await page.locator('#register-password').fill(TEST_PASSWORD);
    await page.locator('#register-confirm-password').fill(TEST_PASSWORD);
    await page.getByRole('button', { name: /create account/i }).click();

    await page.waitForURL(`${BASE_WEB}/`);
    await page.getByRole('heading', { name: /workspace overview/i }).waitFor();
    const metricsLinks = await page.getByRole('link', { name: /metrics & analytics/i }).count();
    assert.equal(metricsLinks, 0, 'Regular USER must not see admin metrics link');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '02-user-overview.png') });

    // 3. Direct ADMIN route guard -> /unauthorized
    await page.goto(`${BASE_WEB}/admin/metrics`, { waitUntil: 'networkidle' });
    await page.waitForURL('**/unauthorized');
    await page.getByRole('heading', { name: /administrator access required/i }).waitFor();

    // 4. Jobs page: submit EMAIL, WEBHOOK, REPORT_GENERATION
    await page.getByRole('link', { name: /return to overview/i }).click();
    await page.waitForURL(`${BASE_WEB}/`);
    await page.getByRole('link', { name: /^jobs$/i }).click();
    await page.waitForURL('**/jobs');

    await page
      .getByRole('button', { name: /create job/i })
      .first()
      .click();
    let dialog = page.getByRole('dialog');
    await dialog.getByText(/simulated mvp execution/i).waitFor();
    await dialog.getByLabel(/recipient \(to\)/i).fill('recipient@example.com');
    await dialog.getByLabel(/^subject$/i).fill('E2E Verification Email');
    await dialog.getByLabel(/^priority$/i).selectOption('HIGH');
    await dialog.getByRole('button', { name: /submit job/i }).click();
    await dialog.waitFor({ state: 'detached' });

    await page
      .getByRole('button', { name: /create job/i })
      .first()
      .click();
    dialog = page.getByRole('dialog');
    await dialog.getByLabel(/^job type$/i).selectOption('WEBHOOK');
    await dialog.getByLabel(/target url/i).fill('https://example.com/webhooks/e2e');
    await dialog.getByLabel(/http method/i).selectOption('POST');
    await dialog.getByRole('button', { name: /submit job/i }).click();
    await dialog.waitFor({ state: 'detached' });

    await page
      .getByRole('button', { name: /create job/i })
      .first()
      .click();
    dialog = page.getByRole('dialog');
    await dialog.getByLabel(/^job type$/i).selectOption('REPORT_GENERATION');
    await dialog.getByLabel(/report identifier/i).fill('e2e-verification-report');
    await dialog.getByLabel(/^format$/i).selectOption('PDF');
    await dialog.getByRole('button', { name: /submit job/i }).click();
    await dialog.waitFor({ state: 'detached' });

    await page.waitForTimeout(2500);
    let completedCount = 0;
    for (let attempt = 0; attempt < 15; attempt += 1) {
      await page.getByRole('button', { name: /refresh/i }).click();
      await page.waitForTimeout(900);
      completedCount = await page.locator('tbody tr:has-text("COMPLETED")').count();
      if (completedCount >= 3) {
        break;
      }
      await page.waitForTimeout(1000);
    }
    assert.ok(
      completedCount >= 3,
      `Expected >= 3 COMPLETED jobs via live worker, saw ${completedCount}`,
    );

    // Scheduled job creation + cancellation
    await page
      .getByRole('button', { name: /create job/i })
      .first()
      .click();
    dialog = page.getByRole('dialog');
    await dialog.getByLabel(/recipient \(to\)/i).fill('scheduled@example.com');
    await dialog.getByLabel(/^subject$/i).fill('Scheduled Cancel Verification');
    await dialog.locator('#job-schedule-toggle').check();
    await dialog.getByRole('button', { name: /schedule job/i }).click();
    await dialog.waitFor({ state: 'detached' });

    await page.locator('tbody tr:has-text("SCHEDULED")').first().waitFor();
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '03-jobs-list.png') });

    const scheduledRow = page.locator('tbody tr:has-text("SCHEDULED")').first();
    await scheduledRow.getByRole('button', { name: /^cancel$/i }).click();
    const cancelDialog = page.getByRole('dialog');
    await cancelDialog.getByRole('button', { name: /cancel job/i }).click();
    await cancelDialog.waitFor({ state: 'detached' });
    await page.locator('tbody tr:has-text("CANCELLED")').first().waitFor();

    const completedRow = page.locator('tbody tr:has-text("COMPLETED")').first();
    await completedRow.locator('a').first().click();
    await page.waitForURL('**/jobs/**');
    await page.getByText('JOB_COMPLETED').waitFor();
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '04-job-detail.png') });

    // 5. API Keys lifecycle + reload session restore
    await page.getByRole('link', { name: /^api keys$/i }).click();
    await page.waitForURL('**/api-keys');
    await page
      .getByRole('button', { name: /create api key/i })
      .first()
      .click();
    await page.getByLabel(/key name/i).fill('E2E Verification Key');
    await page.getByRole('button', { name: /generate key/i }).click();
    await page.getByText(/one-time reveal/i).waitFor();
    await page.getByRole('button', { name: /^done$/i }).click();
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    await page.getByText('E2E Verification Key').waitFor();

    await page.reload({ waitUntil: 'networkidle' });
    await page.getByText('E2E Verification Key').waitFor();
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '05-api-keys.png') });

    await page
      .getByRole('button', { name: /^revoke$/i })
      .first()
      .click();
    const revokeDialog = page.getByRole('dialog');
    await revokeDialog.getByRole('button', { name: /revoke key/i }).click();
    await revokeDialog.waitFor({ state: 'detached' });
    await page.getByText('REVOKED', { exact: true }).waitFor();

    await page.getByRole('button', { name: /sign out/i }).click();
    await page.waitForURL('**/login');

    // 6. Optional ADMIN walkthrough when E2E_ADMIN_EMAIL / E2E_ADMIN_PASSWORD are supplied
    if (ADMIN_EMAIL && ADMIN_PASSWORD) {
      await page.locator('#login-email').waitFor();
      await page.locator('#login-email').fill(ADMIN_EMAIL);
      await page.locator('#login-password').fill(ADMIN_PASSWORD);
      await page.getByRole('button', { name: /sign in/i }).click();
      await page.waitForURL(`${BASE_WEB}/`);

      await page.getByRole('link', { name: /metrics & analytics/i }).waitFor();
      await page.getByRole('link', { name: /dead letter queue/i }).click();
      await page.waitForURL('**/dead-letter');
      await page.screenshot({ path: path.join(SCREENSHOT_DIR, '06-dead-letter.png') });

      await page.getByRole('link', { name: /metrics & analytics/i }).click();
      await page.waitForURL('**/admin/metrics');
      await page.getByText('Job Status Distribution').waitFor();
      await page.screenshot({ path: path.join(SCREENSHOT_DIR, '07-admin-metrics.png') });

      await page.getByRole('link', { name: /^workers$/i }).click();
      await page.waitForURL('**/admin/workers');
      await page.getByText(/Stale threshold:/i).waitFor();
      await page.screenshot({ path: path.join(SCREENSHOT_DIR, '08-admin-workers.png') });
    }

    // 7. Mobile viewport layout check
    await page.setViewportSize({ width: 390, height: 844 });
    const hasOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1,
    );
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '10-mobile-viewport.png') });
    assert.equal(hasOverflow, false, 'Mobile viewport should not have horizontal overflow');

    // 8. API concurrency, isolation & key revocation assertions
    const loginA = await apiJson('/api/v1/auth/login', {
      method: 'POST',
      body: { email: userAEmail, password: TEST_PASSWORD },
    });
    assert.equal(loginA.status, 200);
    const tokenA = loginA.data.data.accessToken;

    const regB = await apiJson('/api/v1/auth/register', {
      method: 'POST',
      body: { email: userBEmail, password: TEST_PASSWORD },
    });
    assert.equal(regB.status, 201);
    const tokenB = regB.data.data.accessToken;

    const idempKey = `e2e-idemp-${uniqueSuffix}`;
    const idempResponses = await Promise.all(
      Array.from({ length: 5 }, () =>
        apiJson('/api/v1/jobs', {
          method: 'POST',
          token: tokenA,
          body: {
            type: 'EMAIL',
            payload: { to: 'idem@example.com', subject: 'Concurrent Idempotency' },
            idempotencyKey: idempKey,
          },
        }),
      ),
    );
    const createdIds = new Set(idempResponses.map((r) => r.data?.data?.id));
    assert.equal(createdIds.size, 1);
    const sharedJobId = [...createdIds][0];

    const crossRead = await apiJson(`/api/v1/jobs/${sharedJobId}`, { token: tokenB });
    assert.ok(crossRead.status === 403 || crossRead.status === 404);

    assert.equal(consoleErrors.length, 0, `Console errors: ${consoleErrors.join('; ')}`);
    assert.equal(pageErrors.length, 0, `Page errors: ${pageErrors.join('; ')}`);
    assert.equal(serverErrors.length, 0, `5xx responses: ${serverErrors.join('; ')}`);

    process.stdout.write(
      `${JSON.stringify({ ok: true, completedCount, hasMobileOverflow: hasOverflow })}\n`,
    );
  } finally {
    await browser.close();
  }
}

run().catch((err) => {
  process.stderr.write(`E2E verification failed: ${err?.stack || err}\n`);
  process.exit(1);
});
