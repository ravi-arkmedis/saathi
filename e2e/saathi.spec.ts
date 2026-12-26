import { expect, test } from '@playwright/test';
import { generateTotpCode } from '../packages/core/dist/index.js';

const SEED_TOTP_SECRET = 'JBSWY3DPEHPK3PXP';

async function signInViaUi(
  page: import('@playwright/test').Page,
  request: import('@playwright/test').APIRequestContext,
  mobile: string,
  needsTotp: boolean,
) {
  await page.goto('/login');
  await page.getByPlaceholder('+91 90000 00001').fill(mobile);
  await page.getByRole('button', { name: /send code/i }).click();

  await expect(page.getByPlaceholder('123456')).toBeVisible({ timeout: 10_000 });

  // Fetch OTP from dev mailbox
  const mbRes = await request.get('http://localhost:3000/api/v1/dev/mailbox');
  expect(mbRes.ok()).toBe(true);
  const mb = (await mbRes.json()) as { items: Array<{ kind: string; to: string[]; body: string }> };
  const normalized = mobile.replace(/\s+/g, '');
  const sms = mb.items.find((m) => m.kind === 'sms' && m.to.some((t) => t.includes(normalized)));
  const otp = sms?.body.match(/(\d{6})/)?.[1];
  expect(otp).toBeTruthy();

  await page.getByPlaceholder('123456').fill(otp!);
  await page.getByRole('button', { name: /sign in|verify/i }).click();

  if (needsTotp) {
    const totpInput = page.locator('input[inputmode="numeric"]');
    await expect(totpInput).toBeVisible({ timeout: 10_000 });
    await totpInput.fill(generateTotpCode(SEED_TOTP_SECRET));
    await page.getByRole('button', { name: /verify|sign in/i }).click();
  }
}

test.describe('Saathi Web E2E (Agency Web, Recruiter PWA, Client HR Portal & Isolation)', () => {
  test('Agency Admin signs in with OTP + TOTP (S01) and navigates Setup, Dashboard, Review, Approvals, Change Requests, Queries, Attendance & Grievances', async ({
    page,
    request,
  }) => {
    await signInViaUi(page, request, '+919000000001', true);

    // S02 Clients & Setup
    await expect(page).toHaveURL(/\/setup\/clients/);
    await expect(page.getByText('Apex Auto Parts')).toBeVisible();

    // S29 Onboarding Dashboard
    await page.getByRole('link', { name: 'Onboarding' }).click();
    await expect(page).toHaveURL(/\/dashboard/);
    await expect(page.getByRole('heading', { name: /Onboarding dashboard/i })).toBeVisible();

    // S16 Review Cases
    await page.getByRole('link', { name: 'Review' }).click();
    await expect(page.getByRole('heading', { name: /Review cases/i })).toBeVisible();

    // S20 Approvals
    await page.getByRole('link', { name: 'Approvals' }).click();
    await expect(page.getByRole('heading', { name: /Approvals/i })).toBeVisible();

    // S33 Change Requests
    await page.getByRole('link', { name: 'Change requests' }).click();
    await expect(page.getByRole('heading', { name: /Change requests/i })).toBeVisible();

    // Queries
    await page.getByRole('link', { name: 'Queries' }).click();
    await expect(page.getByRole('heading', { name: /Worker queries/i })).toBeVisible();

    // Phase 2 Attendance & Leave
    await page.getByRole('link', { name: /Attendance & Leave/i }).click();
    await expect(page.getByRole('heading', { name: /Attendance & Leave/i })).toBeVisible();

    // Phase 2 Grievances & POSH
    await page.getByRole('link', { name: /Grievances & POSH/i }).click();
    await expect(page.getByRole('heading', { name: /Grievances, POSH/i })).toBeVisible();
  });

  test('Recruiter signs in (S01) and uses Recruiter Mobile PWA (S06 & S25)', async ({ page, request }) => {
    await signInViaUi(page, request, '+919000000009', false);
    await expect(page).toHaveURL(/\/r\/recruits/);
    await expect(page.getByText('Saathi · Recruiter')).toBeVisible();

    await page.getByRole('link', { name: /Add worker/i }).click();
    await expect(page).toHaveURL(/\/r\/add/);
    await expect(page.getByRole('button', { name: /Send code to worker/i })).toBeVisible();
  });

  test('Client HR Portal (C01–C05) & Negative Multi-Client Isolation Proof (CLI01 cannot view CLI02)', async ({
    page,
    request,
  }) => {
    // Kavya Rao is Client HR scoped exclusively to Apex Auto Parts (CLI01)
    await signInViaUi(page, request, '+919000000006', false);
    await expect(page).toHaveURL(/\/client\/joiners/);
    await expect(page.getByText('Client HR Portal')).toBeVisible();

    // C02 Workers
    await page.getByRole('link', { name: 'Workers' }).click();
    await expect(page).toHaveURL(/\/client\/workers/);

    // Phase 2 Client HR Attendance & Leave
    await page.getByRole('link', { name: /Attendance & Leave/i }).click();
    await expect(page.getByRole('heading', { name: /Attendance & Leave/i })).toBeVisible();

    // C04 Exports & C05 Settings
    await page.getByRole('link', { name: 'Exports' }).click();
    await expect(page).toHaveURL(/\/client\/exports/);
    await page.getByRole('link', { name: 'Settings' }).click();
    await expect(page).toHaveURL(/\/client\/settings/);

    // Negative isolation proof: attempting to query CLI02 (Kaveri Precision) MUST return 403
    const crossClientStatus = await page.evaluate(async () => {
      const res = await fetch('/api/v1/phase2/attendance?clientId=01940000-0000-7000-8000-000000000022');
      return res.status;
    });
    expect(crossClientStatus).toBe(403);
  });
});
