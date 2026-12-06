import { test, expect } from '@playwright/test';

async function state(request) {
  const response = await request.get('/api/state');
  expect(response.ok()).toBeTruthy();
  return response.json();
}

test('API rejects unaffordable allocations without changing treasury', async ({ request }) => {
  const before = await state(request);
  const response = await request.post('/api/agents', { data: { name: 'Unaffordable', strategy: 'Research', budget: before.treasury.balance, dailyLimit: 100 } });
  expect(response.status()).toBe(400);
  expect((await response.json()).error).toMatch(/reserve/i);
  const after = await state(request);
  expect(after.treasury.balance).toBe(before.treasury.balance);
  expect(after.agents.length).toBe(before.agents.length);
});

test('API caps aggregate spend and conserves capital through repeated cycles', async ({ request }) => {
  const original = await state(request);
  const spent = original.agents.reduce((sum, agent) => sum + agent.spentToday, 0);
  const cap = spent + 1800;
  expect((await request.post('/api/settings', { data: { ...original.settings, dailySpendLimit: cap } })).ok()).toBeTruthy();
  for (let index = 0; index < 3; index++) expect((await request.post('/api/simulate')).ok()).toBeTruthy();
  const after = await state(request);
  expect(after.agents.reduce((sum, agent) => sum + agent.spentToday, 0)).toBeLessThanOrEqual(cap);
  expect(after.summary.totalBalance).toBe(after.treasury.initialBalance + after.summary.netProfit);
  expect(after.agents.every(agent => agent.balance >= 0)).toBeTruthy();
  expect(after.events.some(event => event.type === 'policy')).toBeTruthy();
  expect((await request.post('/api/settings', { data: original.settings })).ok()).toBeTruthy();
});

test('operator creates an agent, pauses execution, resumes, and sees persisted results', async ({ page, request }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Your agents. Their economy.' })).toBeVisible();
  await expect(page.getByText('Funds, workloads, and performance are simulated.', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Create agent', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Create an agent' });
  await dialog.getByLabel('Agent name').fill('Orion browser test');
  await dialog.getByLabel('Strategy').selectOption('Data analysis');
  await dialog.getByLabel('Initial budget (USD)').fill('1000');
  await dialog.getByLabel('Daily limit (USD)').fill('100');
  await dialog.getByRole('button', { name: 'Create agent', exact: true }).click();
  await expect(dialog).toBeHidden();
  const row = page.getByRole('row').filter({ hasText: 'Orion browser test' });
  await expect(row).toContainText('$1,000.00');
  await page.getByRole('button', { name: 'Pause Orion browser test', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Resume Orion browser test', exact: true })).toBeVisible();
  const before = (await state(request)).agents.find(agent => agent.name === 'Orion browser test');
  await page.getByRole('button', { name: 'Run simulation', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Run simulation', exact: true })).toBeEnabled();
  const paused = (await state(request)).agents.find(agent => agent.id === before.id);
  expect(paused.balance).toBe(before.balance);
  expect(paused.tasksCompleted).toBe(before.tasksCompleted);
  await page.getByRole('button', { name: 'Resume Orion browser test', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Pause Orion browser test', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Run simulation', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Run simulation', exact: true })).toBeEnabled();
  const resumed = (await state(request)).agents.find(agent => agent.id === before.id);
  expect(resumed.tasksCompleted).toBe(before.tasksCompleted + 1);
  await page.reload();
  await expect(page.getByRole('row').filter({ hasText: 'Orion browser test' })).toContainText('active');
  expect(errors).toEqual([]);
});

test('operator reviews improvements once and edits enforced treasury policy', async ({ page, request }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Improvement lab', exact: true }).click();
  await page.getByRole('button', { name: 'Approve Batch research requests', exact: true }).click();
  await expect(page.locator('article').filter({ hasText: 'Batch research requests' })).toContainText('approved');
  await page.getByRole('button', { name: 'Reject Introduce an editorial review step', exact: true }).click();
  await expect(page.locator('article').filter({ hasText: 'Introduce an editorial review step' })).toContainText('rejected');
  const reviewed = await state(request);
  expect(reviewed.agents.find(agent => agent.name === 'Atlas').version).toBe(2);
  expect(reviewed.agents.find(agent => agent.name === 'Nova').version).toBe(1);
  await page.getByRole('button', { name: 'Treasury', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Treasury ledger' })).toBeVisible();
  await page.getByRole('button', { name: 'Edit policy', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Spending policy' });
  await dialog.getByLabel('Workspace daily limit (USD)').fill('0.01');
  await dialog.getByRole('button', { name: 'Save policy', exact: true }).click();
  await expect(dialog).toBeHidden();
  const before = await state(request);
  await page.getByRole('button', { name: 'Run simulation', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Run simulation', exact: true })).toBeEnabled();
  expect((await state(request)).summary.totalCosts).toBe(before.summary.totalCosts);
  await page.getByRole('button', { name: 'Activity', exact: true }).click();
  await expect(page.getByText(/cycle blocked by workspace daily spending limit/).first()).toBeVisible();
});

test('mobile navigation and create dialog remain usable without page overflow', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Your agents. Their economy.' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
  await page.screenshot({ path: '/tmp/autonomix-mobile.png', fullPage: true });
  await page.getByRole('button', { name: 'Agents', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'An independent workforce.' })).toBeVisible();
  await page.getByRole('button', { name: 'Create agent', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByRole('button', { name: 'Overview', exact: true }).click();
  await page.screenshot({ path: '/tmp/autonomix-desktop.png', fullPage: true });
});
