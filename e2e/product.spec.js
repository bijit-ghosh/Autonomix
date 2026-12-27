import { test, expect } from '@playwright/test';
import { hotp, counterAt } from '../adapters/identity/totp.js';

const OWNER = { email: 'owner@autonomix.test', password: 'e2e-owner-password' };
test.describe.configure({ mode: 'serial' });

async function signIn(page) {
  await page.goto('/');
  const setup = page.getByRole('heading', { name: 'Create the owner account' });
  const login = page.getByRole('heading', { name: 'Sign in' });
  await expect(setup.or(login)).toBeVisible();
  if (await setup.isVisible()) {
    await page.getByLabel('Organization name').fill('E2E Operations');
    await page.getByLabel('Your name').fill('Owner');
  }
  await page.getByLabel('Email').fill(OWNER.email);
  await page.getByLabel('Password').fill(OWNER.password);
  await page.getByRole('button', { name: /Create owner and workspace|Sign in/ }).click();
  await expect(page.getByRole('heading', { name: 'Your agents. Their economy.' })).toBeVisible();
}

async function api(page, path, method = 'GET', data) {
  const res = await page.request.fetch(`/api/${path}`, { method, data });
  return { status: res.status(), body: await res.json().catch(() => null) };
}

test('unauthenticated API access is refused', async ({ request }) => {
  expect((await request.get('/api/state')).status()).toBe(401);
  expect((await request.post('/api/simulate', { data: {} })).status()).toBe(401);
  expect((await request.get('/api/health')).ok()).toBeTruthy();
});

test('owner sets up the workspace, creates an agent, pauses and resumes it', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await signIn(page);
  await expect(page.getByText('Sandbox mode.')).toBeVisible();
  await page.getByRole('button', { name: 'Create agent', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Create an agent' });
  await dialog.getByLabel('Agent name').fill('Orion');
  await dialog.getByLabel('Strategy').selectOption('Data analysis');
  await dialog.getByLabel('Initial budget (USD)').fill('1000');
  await dialog.getByLabel('Daily limit (USD)').fill('300');
  await dialog.getByRole('button', { name: 'Create agent' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('status').filter({ hasText: 'Agent created' })).toBeVisible();
  await page.getByRole('button', { name: 'Pause Orion' }).click();
  await expect(page.getByRole('button', { name: 'Resume Orion' })).toBeVisible();
  await page.getByRole('button', { name: 'Resume Orion' }).click();
  await expect(page.getByRole('button', { name: 'Pause Orion' })).toBeVisible();
  await page.reload();
  await expect(page.getByText('Orion').first()).toBeVisible();
  expect(errors).toEqual([]);
});

test('cycles reserve, settle and reconcile; aggregate spend stays within the cap', async ({ page }) => {
  await signIn(page);
  const original = (await api(page, 'state')).body;
  const cap = original.summary.spentToday + 4000;
  expect((await api(page, 'settings', 'POST', { dailySpendLimit: cap })).status).toBe(200);
  for (let i = 0; i < 3; i++) expect((await api(page, 'simulate', 'POST', {})).status).toBe(200);
  const after = (await api(page, 'state')).body;
  expect(after.summary.spentToday).toBeLessThanOrEqual(cap);
  expect(after.summary.totalBalance).toBe(after.treasury.initialBalance + after.summary.netProfit);
  expect(after.summary.ledgerBalanced).toBe(true);
  expect(after.agents.every(a => a.balance >= 0)).toBeTruthy();
  expect(after.events.some(e => e.type === 'policy')).toBeTruthy();
  expect((await api(page, 'settings', 'POST', { dailySpendLimit: original.settings.dailySpendLimit })).status).toBe(200);
  await page.getByRole('button', { name: 'Operations' }).click();
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'cycle(s) completed' })).toBeVisible();
  await expect(page.getByRole('cell', { name: /agent-atlas:\d+/ }).first()).toBeVisible();
});

test('API rejects unaffordable allocations without changing treasury', async ({ page }) => {
  await signIn(page);
  const before = (await api(page, 'state')).body;
  const r = await api(page, 'agents', 'POST', { name: 'Unaffordable', strategy: 'Research', budget: before.treasury.balance, dailyLimit: 100 });
  expect(r.status).toBe(400);
  expect(r.body.error).toMatch(/reserve/i);
  const after = (await api(page, 'state')).body;
  expect(after.treasury.balance).toBe(before.treasury.balance);
  expect(after.agents.length).toBe(before.agents.length);
});

test('improvement lab evaluates, rejects failing candidates and deploys passing ones as canaries', async ({ page }) => {
  await signIn(page);
  await page.getByRole('button', { name: 'Improvement lab' }).click();
  await page.getByRole('button', { name: 'Evaluate Raise content pricing 25%' }).click();
  await expect(page.getByText('Failed held-out evaluation')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Approve Raise content pricing 25%' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Reject Raise content pricing 25%' }).click();
  await page.getByRole('button', { name: 'Evaluate Batch research requests' }).click();
  await expect(page.getByText('Passed held-out evaluation')).toBeVisible();
  await page.getByRole('button', { name: 'Approve Batch research requests' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'canary' })).toBeVisible();
  await expect(page.getByText('canary', { exact: true })).toBeVisible();
});

test('emergency stop blocks work until an owner releases it with a reason', async ({ page }) => {
  await signIn(page);
  await page.getByRole('button', { name: 'Emergency stop' }).click();
  const dialog = page.getByRole('dialog', { name: 'Emergency stop' });
  await dialog.getByLabel('Reason').fill('E2E incident drill');
  await dialog.getByRole('button', { name: 'Freeze workspace' }).click();
  await expect(page.getByText('Workspace frozen').first()).toBeVisible();
  expect((await api(page, 'simulate', 'POST', {})).status).toBe(423);
  await page.getByRole('button', { name: 'Release freeze' }).click();
  const release = page.getByRole('dialog', { name: 'Release freeze' });
  await release.getByLabel('Recovery reason').fill('Drill complete');
  await release.getByRole('button', { name: 'Release freeze' }).click();
  await expect(page.getByText('Sandbox mode.')).toBeVisible();
});

test('autonomy: agents earn eligibility and an owner signs a version-bound grant', async ({ page }) => {
  await signIn(page);
  expect((await api(page, 'simulate', 'POST', { cycles: 40 })).status).toBe(200);
  await page.reload();
  await page.getByRole('button', { name: 'Autonomy' }).click();
  const grant = page.getByRole('button', { name: /^Grant T1$/ }).first();
  await expect(grant).toBeVisible();
  await grant.click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Sign grant' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Grant issued' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'T0 → T1' })).toBeVisible();
});

test('treasury shows a balanced journal and the audit chain verifies', async ({ page }) => {
  await signIn(page);
  await page.getByRole('button', { name: 'Treasury' }).click();
  await expect(page.getByText('Balanced (0.00)')).toBeVisible();
  await page.getByRole('button', { name: 'Audit' }).click();
  await page.getByRole('button', { name: 'Verify audit chain' }).click();
  await expect(page.getByText('Verified: chains intact and balances match')).toBeVisible();
  const csv = await page.request.get('/api/journal/export.csv');
  expect(csv.ok()).toBeTruthy();
  expect((await csv.text()).startsWith('seq,entry_id')).toBeTruthy();
});

test('benchmark lab runs a shock across the fleet', async ({ page }) => {
  await signIn(page);
  await page.getByRole('button', { name: 'Benchmarks' }).click();
  await page.getByLabel('Shock').selectOption('outage');
  await page.getByLabel('Cycles').fill('60');
  await page.getByRole('button', { name: 'Run benchmark' }).click();
  await expect(page.getByText('Results · outage · 60 cycles')).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Cohort' })).toBeVisible();
});

test('research pilot: quote, record payment, produce, review and accept a report', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await signIn(page);
  const before = (await api(page, 'state')).body;
  const agent = before.agents.filter(a => a.status === 'active' && !['restricted', 'frozen'].includes(a.breaker)).sort((x, y) => y.balance - x.balance)[0];
  expect((await api(page, 'pilot/settings', 'POST', { minTier: 0, agentId: agent.id, maxAttempts: 3 })).status).toBe(200);
  await page.getByRole('button', { name: 'Research pilot' }).click();
  await expect(page.getByRole('heading', { name: 'One paid workflow, fully accounted for.' })).toBeVisible();
  await expect(page.getByText('Jobs run on the simulated writer')).toBeVisible();
  await page.getByRole('button', { name: 'New job' }).click();
  const dialog = page.getByRole('dialog', { name: 'New research job' });
  await dialog.getByLabel('Customer', { exact: true }).fill('Northwind Ltd');
  await dialog.getByLabel('Research question').fill('How are mid-size firms budgeting for AI agent spend controls?');
  await dialog.getByLabel('Tier').selectOption('brief');
  await dialog.getByRole('button', { name: 'Create quote' }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole('button', { name: 'Record payment' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Record payment' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Payment recorded and held' })).toBeVisible();
  const held = (await api(page, 'state')).body;
  expect(held.summary.customerFunds).toBe(4900);
  expect(held.summary.totalBalance).toBe(before.summary.totalBalance);
  // The simulated writer sometimes plants a defect or loses an outcome; retry the way an operator would.
  for (let attempt = 0; attempt < 3; attempt++) {
    const job = (await api(page, 'jobs')).body[0];
    if (job.status === 'in_review') break;
    if (job.status === 'producing') { await api(page, 'reconcile', 'POST', {}); await page.reload(); await page.getByRole('button', { name: 'Research pilot' }).click(); continue; }
    await page.getByRole('button', { name: /Produce (report|revision)/ }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Production attempt finished' })).toBeVisible();
  }
  await expect(page.getByRole('button', { name: 'Approve & deliver' })).toBeVisible();
  await expect(page.getByLabel('Automatic checks')).toContainText('Sources were actually retrieved during research');
  await expect(page.locator('.report-preview pre')).toContainText('Simulated report');
  await page.getByRole('button', { name: 'Approve & deliver' }).click();
  await page.getByRole('button', { name: 'Customer accepted' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Revenue recognised' })).toBeVisible();
  const after = (await api(page, 'state')).body;
  expect(after.jobs[0].status).toBe('completed');
  expect(after.summary.customerFunds).toBe(0);
  expect(after.summary.reconciled).toBe(true);
  expect(after.summary.ledgerBalanced).toBe(true);
  expect((await api(page, 'audit/verify')).body.ok).toBe(true);
  expect(errors).toEqual([]);
});

test('customer link: the customer pays, reads the reviewed report and accepts it', async ({ page, browser }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await signIn(page);
  const state = (await api(page, 'state')).body;
  const agent = state.agents.filter(a => a.status === 'active' && !['restricted', 'frozen'].includes(a.breaker)).sort((x, y) => y.balance - x.balance)[0];
  expect((await api(page, 'pilot/settings', 'POST', { minTier: 0, agentId: agent.id, maxAttempts: 3, enabled: true })).status).toBe(200);
  await page.getByRole('button', { name: 'Research pilot' }).click();
  await page.getByRole('button', { name: 'New job' }).click();
  const dialog = page.getByRole('dialog', { name: 'New research job' });
  await dialog.getByLabel('Customer', { exact: true }).fill('Contoso Analytics');
  await dialog.getByLabel('Customer email').fill('buyer@contoso.test');
  await dialog.getByLabel('Research question').fill('Which controls do finance teams require before letting AI agents spend?');
  await dialog.getByLabel('Tier').selectOption('brief');
  await dialog.getByRole('button', { name: 'Create quote' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByLabel('Customer link')).toBeVisible();
  await expect(page.getByLabel('Go-live checklist')).toBeVisible();
  const job = (await api(page, 'jobs')).body[0];
  const customer = await browser.newPage();
  customer.on('pageerror', error => errors.push(error.message));
  await customer.goto(`/portal/${job.portal.link}`);
  await expect(customer.getByRole('heading', { name: job.brief.question })).toBeVisible();
  await expect(customer.getByRole('status')).toHaveText('Waiting for payment.');
  await customer.getByRole('button', { name: /Pay \$49\.00 \(simulated\)/ }).click();
  await expect(customer.getByRole('status')).toHaveText('Payment received. Research starts shortly.');
  for (let attempt = 0; attempt < 4; attempt++) {
    const current = (await api(page, `jobs/${job.id}`)).body;
    if (current.status === 'in_review') break;
    if (current.status === 'producing') { await api(page, 'reconcile', 'POST', {}); continue; }
    await api(page, `jobs/${job.id}/produce`, 'POST', {});
  }
  expect((await api(page, `jobs/${job.id}/approve`, 'POST', {})).status).toBe(200);
  await customer.reload();
  await expect(customer.getByText(/Passed \d+ of \d+ automatic checks and a human review/)).toBeVisible();
  await expect(customer.getByText('This is a simulated report from a sandbox.')).toBeVisible();
  await customer.getByRole('button', { name: 'Accept report' }).click();
  await expect(customer.getByRole('status')).toHaveText('You accepted this report. Thank you.');
  const after = (await api(page, `jobs/${job.id}`)).body;
  expect(after.status).toBe('completed');
  expect(after.history.at(-1).by).toBe('Contoso Analytics (customer link)');
  expect((await page.request.get('/api/portal/not.a-valid-link-at-all-0000000000000000')).status()).toBe(404);
  expect(errors).toEqual([]);
  await customer.close();
});

test('retainer: a monthly competitor watch issues a quoted job and emails the customer (simulated)', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await signIn(page);
  expect((await api(page, 'pilot/settings', 'POST', { minTier: 0, maxOpenJobs: 20, enabled: true, notifyCustomers: true })).status).toBe(200);
  await page.getByRole('button', { name: 'Research pilot' }).click();
  await page.getByRole('button', { name: 'New retainer' }).click();
  const dialog = page.getByRole('dialog', { name: 'New retainer' });
  await dialog.getByLabel('Customer', { exact: true }).fill('Northwind Traders');
  await dialog.getByLabel('Customer email').fill('cmo@northwind.test');
  await dialog.getByLabel('Standing question').fill('What did our three main competitors change in pricing and packaging?');
  await dialog.getByLabel('Number of issues').fill('3');
  await dialog.getByRole('button', { name: 'Create retainer' }).click();
  await expect(dialog).toBeHidden();
  const retainers = page.getByRole('table', { name: 'Retainers' });
  await expect(retainers.getByRole('row', { name: /Northwind Traders.*Competitor watch.*Monthly · −10%.*\$44\.10.*1 \/ 3/ })).toBeVisible();
  const job = (await api(page, 'jobs')).body.find(j => j.customer === 'Northwind Traders');
  expect(job.retainer).toMatchObject({ number: expect.any(Number), issue: 1, of: 3 });
  expect(job.brief.template).toBe('competitor');
  await expect.poll(async () => (await api(page, 'state')).body.outbox.find(m => m.jobId === job.id)?.status).toBe('sent');
  await page.reload();
  await page.getByRole('button', { name: 'Research pilot' }).click();
  await expect(page.getByRole('table', { name: 'Customer emails' }).getByRole('row', { name: /cmo@northwind\.test.*Quote for your research: 44\.10 USD.*Sent \(simulated\)/ })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Unit economics' })).toBeVisible();
  await page.getByRole('table', { name: 'Retainers' }).getByRole('row', { name: /Northwind Traders/ }).getByRole('button', { name: 'Pause' }).click();
  await expect(retainers.getByRole('row', { name: /Northwind Traders.*Paused/ })).toBeVisible();
  expect(errors).toEqual([]);
});

test('order page: a visitor asks for a verified report, an operator quotes it and the customer sees the fact check', async ({ page, browser }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await signIn(page);
  const state = (await api(page, 'state')).body;
  const agent = state.agents.filter(a => a.status === 'active' && !['restricted', 'frozen'].includes(a.breaker)).sort((x, y) => y.balance - x.balance)[0];
  expect((await api(page, 'pilot/settings', 'POST', { minTier: 0, agentId: agent.id, maxAttempts: 3, maxOpenJobs: 20, enabled: true, publicOrders: true })).status).toBe(200);
  await page.getByRole('button', { name: 'Research pilot' }).click();
  await page.getByRole('button', { name: 'Create order link' }).click();
  await expect(page.getByRole('button', { name: 'Copy order link' })).toBeVisible();
  const link = (await api(page, 'state')).body.orderLink.link;
  const visitor = await browser.newPage();
  visitor.on('pageerror', error => errors.push(error.message));
  await visitor.goto(`/order/${link}`);
  await visitor.getByText('Market scan', { exact: true }).click();
  await visitor.getByText(/^Brief · from/).click();
  await visitor.getByRole('checkbox').check();
  await expect(visitor.getByText(/list price \$69\.00/)).toBeVisible();
  await visitor.getByLabel('Your question').fill('How large is the market for AI agent spend controls in mid-size firms?');
  await visitor.getByLabel('Name or company').fill('Wingtip Partners');
  await visitor.getByLabel('Email for your quote').fill('lead@wingtip.test');
  await visitor.getByRole('button', { name: 'Request a quote' }).click();
  await expect(visitor.getByRole('heading', { name: /Request Q\d+ received/ })).toBeVisible();
  expect((await visitor.request.get('/api/order/not.a-real-order-link-0000000000000000')).status()).toBe(404);
  await page.reload();
  await page.getByRole('button', { name: 'Research pilot' }).click();
  const row = page.getByRole('table', { name: 'Order requests' }).getByRole('row').filter({ hasText: 'Wingtip Partners' });
  await expect(row.getByText('Market scan · Brief · Verified')).toBeVisible();
  await row.getByRole('button', { name: 'Quote' }).click();
  await expect(row.getByText('Quoted')).toBeVisible();
  const job = (await api(page, 'jobs')).body.find(j => j.customer === 'Wingtip Partners');
  expect(job.brief.factCheck).toBe(true);
  expect(job.quote.price).toBe(6900);
  const customer = await browser.newPage();
  customer.on('pageerror', error => errors.push(error.message));
  await customer.goto(`/portal/${job.portal.link}`);
  await customer.getByRole('button', { name: /Pay \$69\.00 \(simulated\)/ }).click();
  await expect(customer.getByRole('status')).toHaveText('Payment received. Research starts shortly.');
  for (let attempt = 0; attempt < 4; attempt++) {
    const current = (await api(page, `jobs/${job.id}`)).body;
    if (current.status === 'in_review') break;
    if (current.status === 'producing') { await api(page, 'reconcile', 'POST', {}); continue; }
    await api(page, `jobs/${job.id}/produce`, 'POST', {});
  }
  const produced = (await api(page, `jobs/${job.id}`)).body;
  expect(produced.status).toBe('in_review');
  expect(produced.report.verification.checks.find(c => c.id === 'factcheck').passed).toBe(true);
  expect((await api(page, `jobs/${job.id}/approve`, 'POST', {})).status).toBe(200);
  await customer.reload();
  await expect(customer.getByText(/Verified: \d+ cited claims were each checked/)).toBeVisible();
  await page.getByRole('button', { name: 'Audit' }).click();
  await expect(page.getByRole('heading', { name: 'Signed checkpoints' })).toBeVisible();
  await page.getByRole('button', { name: 'Write checkpoint now' }).click();
  await expect(page.getByRole('table', { name: 'Signed checkpoints' }).getByText('unsigned').first()).toBeVisible();
  expect(errors).toEqual([]);
  await visitor.close(); await customer.close();
});

test('owner invites a viewer who can read but not operate', async ({ page, browser }) => {
  await signIn(page);
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Invite user' }).click();
  const dialog = page.getByRole('dialog', { name: 'Invite user' });
  await dialog.getByLabel('Email').fill('viewer@autonomix.test');
  await dialog.getByLabel('Role').selectOption('viewer');
  await dialog.getByRole('button', { name: 'Create user' }).click();
  const secret = await page.locator('code.secret').textContent();
  const password = secret.split('temporary password: ')[1];
  const context = await browser.newContext();
  const viewer = await context.newPage();
  await viewer.goto('/');
  await viewer.getByLabel('Email').fill('viewer@autonomix.test');
  await viewer.getByLabel('Password').fill(password);
  await viewer.getByRole('button', { name: 'Sign in' }).click();
  await expect(viewer.getByRole('heading', { name: 'Your agents. Their economy.' })).toBeVisible();
  await expect(viewer.getByRole('button', { name: 'Run cycle' })).toHaveCount(0);
  await expect(viewer.getByRole('button', { name: 'Create agent' })).toHaveCount(0);
  expect((await viewer.request.post('/api/simulate', { data: {} })).status()).toBe(403);
  await context.close();
});

test('account recovery: two-factor with recovery codes, session sign-out, and an owner reset', async ({ page, browser }) => {
  await signIn(page);
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Invite user' }).click();
  const invite = page.getByRole('dialog', { name: 'Invite user' });
  await invite.getByLabel('Email').fill('ops@autonomix.test');
  await invite.getByLabel('Role').selectOption('operator');
  await invite.getByRole('button', { name: 'Create user' }).click();
  const password = (await page.locator('code.secret').textContent()).split('temporary password: ')[1];

  const signInAs = async (target, code) => {
    await target.goto('/');
    await target.getByLabel('Email').fill('ops@autonomix.test');
    await target.getByLabel('Password').fill(password);
    await target.getByRole('button', { name: 'Sign in' }).click();
    if (code) {
      await target.getByLabel('Authentication code').fill(code);
      await target.getByRole('button', { name: 'Sign in' }).click();
    }
    await expect(target.getByRole('heading', { name: 'Your agents. Their economy.' })).toBeVisible();
  };

  // The operator turns on two-factor and is shown ten recovery codes once.
  const laptop = await (await browser.newContext()).newPage();
  await signInAs(laptop);
  await laptop.getByRole('button', { name: 'Settings' }).click();
  await laptop.getByRole('button', { name: 'Turn on two-factor sign-in' }).click();
  const key = (await laptop.getByLabel('Setup key').textContent()).replace(/\s/g, '');
  await laptop.getByLabel('Code from the app').fill(hotp(key, counterAt()));
  await laptop.getByRole('button', { name: 'Turn on', exact: true }).click();
  const codes = laptop.getByRole('region', { name: 'Recovery codes' });
  await expect(codes.getByText('They are shown once.')).toBeVisible();
  const list = await codes.locator('code').allTextContents();
  expect(list).toHaveLength(10);
  await codes.getByRole('button', { name: 'I saved them' }).click();
  await expect(laptop.getByText('10 recovery codes left.')).toBeVisible();
  await expect(laptop.getByRole('table', { name: 'Your sessions' }).getByText('this device')).toBeVisible();

  // Phone lost: a recovery code signs in on a new device, once.
  const otherContext = await browser.newContext();
  const borrowed = await otherContext.newPage();
  await signInAs(borrowed, list[0]);

  // Back on the laptop, the person sees two sign-ins and ends the other one.
  await laptop.reload();
  await laptop.getByRole('button', { name: 'Settings' }).click();
  await expect(laptop.getByText('9 recovery codes left.')).toBeVisible();
  await expect(laptop.getByRole('table', { name: 'Your sessions' }).locator('tbody tr')).toHaveCount(2);
  await laptop.getByRole('button', { name: 'Sign out other sessions' }).click();
  await expect(laptop.getByRole('table', { name: 'Your sessions' }).locator('tbody tr')).toHaveCount(1);
  expect((await borrowed.request.get('/api/state')).status()).toBe(401);
  await otherContext.close();

  // Lost authenticator and codes: an owner resets two-factor, which signs the person out everywhere.
  await page.reload();
  await page.getByRole('button', { name: 'Settings' }).click();
  const row = page.getByRole('row').filter({ hasText: 'ops@autonomix.test' });
  await row.getByRole('button', { name: 'Reset two-factor' }).click();
  await page.getByRole('dialog', { name: /Reset two-factor/ }).getByRole('button', { name: 'Reset two-factor' }).click();
  await expect(row.getByRole('button', { name: 'Reset two-factor' })).toHaveCount(0);
  expect((await laptop.request.get('/api/state')).status()).toBe(401);
  const audit = await api(page, 'audit?limit=50');
  const events = audit.body.filter(r => r.type === 'security').map(r => r.data.event);
  for (const e of ['member-added', 'two-factor-on', 'recovery-code-used', 'sessions-revoked', 'two-factor-reset']) expect(events).toContain(e);
  await laptop.context().close();
});

test('password reset page: clears the link from the address bar, checks the passwords, refuses a bad link', async ({ page }) => {
  await page.goto('/reset#not-a-real-token-0000000000000000000000');
  await expect(page.getByRole('heading', { name: 'Choose a new password' })).toBeVisible();
  await expect(page).toHaveURL(/\/reset$/);
  await page.getByLabel('New password', { exact: true }).fill('brand-new-password-2');
  await page.getByLabel('Repeat new password').fill('different-password-3');
  await page.getByRole('button', { name: 'Set new password' }).click();
  await expect(page.getByRole('alert')).toHaveText('The two passwords do not match.');
  await page.getByLabel('Repeat new password').fill('brand-new-password-2');
  await page.getByRole('button', { name: 'Set new password' }).click();
  await expect(page.getByRole('alert')).toContainText('not valid or has expired');
  await page.goto('/reset');
  await expect(page.getByRole('heading', { name: 'Reset link missing' })).toBeVisible();
  // Without an email service the sign-in page does not offer a reset it cannot deliver.
  await page.goto('/');
  await expect(page.locator('#auth-title')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Forgot your password?' })).toHaveCount(0);
});

test('mobile layout keeps navigation and dialogs usable without overflow', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  await signIn(page);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  await page.getByRole('button', { name: 'Treasury' }).click();
  await expect(page.getByRole('heading', { name: 'Capital with a purpose.' })).toBeVisible();
  await page.getByRole('button', { name: 'Edit policy' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Spending policy' });
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await context.close();
});
