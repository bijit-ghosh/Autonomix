import React, { useEffect, useState } from 'react';
import { BadgeCheck, CheckCircle2, Circle, CircleAlert, Copy, Download, ExternalLink, FileSearch, Inbox, Link2, Mail, Plus, Repeat, ShieldCheck, XCircle } from 'lucide-react';
import { api, can, usd, pct, time } from './api.js';
import { Panel, Stat, Badge, Empty, FormModal } from './ui.jsx';

const STATUS = {
  quoted: ['', 'Quoted'], funded: ['', 'Paid, waiting'], producing: ['warn', 'Producing'], needs_revision: ['warn', 'Needs revision'],
  in_review: ['warn', 'In review'], delivered: ['', 'Delivered'], completed: ['approved', 'Completed'], refunded: ['rejected', 'Refunded'],
  failed: ['rejected', 'Failed'], cancelled: ['rejected', 'Cancelled'],
};

function NextStep({ job, user, busy, act, setModal, unknownIntent }) {
  if (!can(user, 'operator')) return null;
  const b = (label, onClick, kind = 'small') => <button className={`btn ${kind}`} disabled={busy} onClick={e => { e.stopPropagation(); onClick(); }}>{label}</button>;
  switch (job.status) {
    case 'quoted': return <div className="button-row tight">{b('Record payment', () => setModal({ kind: 'job-fund', job }))}{b('Cancel', () => setModal({ kind: 'job-cancel', job }), 'small ghost')}</div>;
    case 'funded': case 'needs_revision': return <div className="button-row tight">{b(job.status === 'funded' ? 'Produce report' : 'Produce revision', () => act(`jobs/${job.id}/produce`, {}, 'Production attempt finished. Check the result.'), 'small primary')}{b('Cancel', () => setModal({ kind: 'job-cancel', job }), 'small ghost')}</div>;
    case 'in_review': return <div className="button-row tight">{b('Approve & deliver', () => act(`jobs/${job.id}/approve`, {}, 'Report approved and delivered.'), 'small primary')}{b('Return', () => setModal({ kind: 'job-revise', job }), 'small ghost')}</div>;
    case 'delivered': return <div className="button-row tight">{b('Customer accepted', () => act(`jobs/${job.id}/accept`, {}, 'Accepted. Revenue recognised.'), 'small primary')}{b('Dispute', () => setModal({ kind: 'job-dispute', job }), 'small ghost')}</div>;
    case 'producing': return unknownIntent && can(user, 'owner') ? b('Resolve by hand', () => setModal({ kind: 'job-resolve', job, intent: unknownIntent }), 'small ghost') : <small className="muted">{unknownIntent ? 'Outcome unknown' : 'Running…'}</small>;
    default: return null;
  }
}

function JobDetail({ jobId, state, version }) {
  const [job, setJob] = useState(null), [error, setError] = useState('');
  useEffect(() => { let live = true; api(`jobs/${jobId}`).then(j => live && setJob(j), e => live && setError(e.message)); return () => { live = false; }; }, [jobId, version]);
  if (error) return <div className="error" role="alert">{error}</div>;
  if (!job) return <Empty>Loading job…</Empty>;
  const v = job.report?.verification;
  return <div className="job-detail">
    <div className="job-meta">
      <div><small className="muted">Question</small><p>{job.brief.question}</p></div>
      <div className="job-facts">
        <span>{state.templates?.[job.brief.template || 'report']?.label} · {state.tiers[job.brief.tier].label} · {job.brief.minWords}–{job.brief.maxWords} words · ≥{job.brief.minSources} sources{job.retainer ? ` · retainer R${job.retainer.number}, issue ${job.retainer.issue} of ${job.retainer.of}` : ''}</span>
        {job.brief.factCheck && <span><BadgeCheck size={12} /> Verified: every cited claim is fact-checked against its quoted sources{job.inquiry ? ` · from order request Q${job.inquiry}` : ''}</span>}
        {!job.brief.factCheck && job.inquiry && <span>From order request Q{job.inquiry}</span>}
        <span>Price {usd(job.quote.price)} · worst case {usd(job.quote.maxCost)} · cost {usd(job.cost)}{job.reviewCost ? ` (incl. ${usd(job.reviewCost)} review)` : ''}</span>
        {job.customerEmail && <span>Customer email {job.customerEmail}</span>}
        <span>Payment: {job.payment?.status === 'held' ? `${job.payment.ref} — ${job.payment.source}` : job.paymentRef ? job.paymentRef : 'awaiting'}</span>
        {job.report && <span>{job.report.live ? `Live provider${job.report.model ? ` (${job.report.model})` : ''}` : 'Simulated writer'} · attempt {job.report.attempt} · fingerprint <code>{job.report.fingerprint}</code></span>}
      </div>
    </div>
    {job.portal?.link && <CustomerLink link={job.portal.link} status={job.status} />}
    {v && <div className="checks" aria-label="Automatic checks">
      {v.checks.map(c => <div key={c.id} className={`check ${c.passed ? 'ok' : 'bad'}`}>{c.passed ? <CheckCircle2 size={14} /> : <XCircle size={14} />}<span><strong>{c.label}</strong><small>{c.detail}</small></span></div>)}
      {v.factCheck && <FactCheck fc={v.factCheck} />}
      <p className="policy-copy">{v.factCheck ? 'The fact check shows each cited claim is backed by what its sources say, as quoted; it does not prove the sources are right. ' : ''}Checks prove structure and provenance: sections, length, citations, that every source was actually retrieved and backs a statement with a quoted passage, cited figures and no guarantees. They do not prove the findings are true; that is what human review is for.</p>
    </div>}
    {job.report?.markdown && <div className="report-preview"><div className="report-head"><strong>Report</strong><a className="btn small ghost" href={`/api/jobs/${job.id}/report.md`}><Download size={11} />Download .md</a></div><pre>{job.report.markdown}</pre></div>}
    {job.report?.archived && <Empty>Report text archived; fingerprint retained.</Empty>}
    <div className="job-history"><strong>History</strong>{job.history.slice().reverse().map((h, i) => <div key={i} className="history-row"><Badge kind={(STATUS[h.status] || [])[0]}>{(STATUS[h.status] || ['', h.status])[1]}</Badge><span>{h.note}</span><small className="muted">{h.by} · {time(h.at)}</small></div>)}</div>
  </div>;
}

function FactCheck({ fc }) {
  return <div className="fact-check" aria-label="Fact check">
    <strong>Fact check{fc.checker ? ` · ${fc.checker}` : ''}</strong>
    <span>{fc.claims} cited claims · {fc.supported} supported · {fc.unclear} unclear · {fc.unsupported.length} unsupported{fc.missing ? ` · ${fc.missing} not checked` : ''}</span>
    {fc.unsupported.map(c => <small key={c.id} className="negative-text block">{c.id}: “{c.text}”{c.note ? ` — ${c.note}` : ''}</small>)}
  </div>;
}

function CustomerLink({ link, status }) {
  const url = `${window.location.origin}/portal/${link}`;
  const [copied, setCopied] = useState(false);
  const what = status === 'quoted' ? 'The customer pays here' : ['delivered', 'completed', 'refunded'].includes(status) ? 'The customer reads, accepts or disputes the report here' : 'The customer follows progress here';
  return <div className="customer-link" aria-label="Customer link">
    <div><strong>Customer link</strong><small className="muted">{what}. Send it only to the customer: anyone with it can act on this job.</small></div>
    <div className="button-row tight"><button className="btn small" onClick={() => navigator.clipboard?.writeText(url).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }, () => {})}><Copy size={11} />{copied ? 'Copied' : 'Copy link'}</button><a className="btn small ghost" href={url} target="_blank" rel="noopener noreferrer"><ExternalLink size={11} />Open</a></div>
  </div>;
}

function Readiness({ readiness }) {
  if (!readiness) return null;
  return <Panel title="Go-live checklist" subtitle={`${readiness.done} of ${readiness.total} done · computed from this workspace, not self-reported`} className="full-section">
    <ul className="readiness" aria-label="Go-live checklist">{readiness.items.map(i => <li key={i.id} className={i.done ? 'ok' : ''}>{i.done ? <CheckCircle2 size={15} /> : <Circle size={15} />}<span><strong>{i.label}</strong>{!i.done && <small>{i.how}</small>}</span></li>)}</ul>
  </Panel>;
}

const RETAINER = { active: ['', 'Active'], paused: ['paused', 'Paused'], completed: ['approved', 'Completed'], cancelled: ['rejected', 'Cancelled'] };
const MESSAGE = { pending: ['warn', 'Queued'], sending: ['warn', 'Sending'], sent: ['approved', 'Sent'], unknown: ['paused', 'Unknown'], failed: ['rejected', 'Failed'], blocked: ['rejected', 'Blocked'], dropped: ['', 'Dropped'] };
const day = iso => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

function Retainers({ state, user, busy, act, setModal }) {
  const op = can(user, 'operator');
  const b = (label, onClick, kind = 'small ghost') => <button className={`btn ${kind}`} disabled={busy} onClick={onClick}>{label}</button>;
  return <Panel title="Retainers" subtitle={`Recurring jobs for one customer · ${usd(state.pilot.monthlyRecurring)} a month from ${state.pilot.activeRetainers} active · each issue is quoted and paid on its own`} className="full-section"
    action={op && <div className="button-row tight">{b('Issue due now', () => act('retainers/issue', {}, 'Due retainer jobs issued.'))}<button className="btn small primary" disabled={busy || !state.pilot.enabled} onClick={() => setModal({ kind: 'retainer-new' })}><Repeat size={12} />New retainer</button></div>}>
    <div className="table-scroll"><table aria-label="Retainers"><thead><tr><th>#</th><th>CUSTOMER</th><th>TEMPLATE</th><th>CADENCE</th><th>PER ISSUE</th><th>A MONTH</th><th>ISSUED</th><th>NEXT</th><th>STATUS</th><th></th></tr></thead><tbody>
      {state.retainers.map(r => { const [kind, label] = RETAINER[r.status] || ['', r.status]; return <tr key={r.id}>
        <td>R{r.number}</td><td>{r.customer}</td><td>{state.templates[r.brief.template]?.label}</td><td>{state.cadences[r.cadence].label}{r.discount ? ` · −${r.discount}%` : ''}</td>
        <td>{usd(r.pricePerIssue)}</td><td>{r.monthlyValue ? usd(r.monthlyValue) : '—'}</td><td>{r.issued} / {r.issues}</td>
        <td className="wrap">{['active', 'paused'].includes(r.status) ? day(r.nextAt) : '—'}{r.lastError && <small className="negative-text block">{r.lastError}</small>}</td>
        <td><Badge kind={kind}>{label}</Badge></td>
        <td>{op && <div className="button-row tight">{r.status === 'active' && b('Pause', () => act(`retainers/${r.id}/pause`, {}, 'Retainer paused.'))}{r.status === 'paused' && b('Resume', () => act(`retainers/${r.id}/resume`, {}, 'Retainer resumed.'))}{['active', 'paused'].includes(r.status) && b('Cancel', () => act(`retainers/${r.id}/cancel`, {}, 'Retainer cancelled. Open jobs continue.'))}</div>}</td>
      </tr>; })}
    </tbody></table>{!state.retainers.length && <Empty>No retainers yet. A retainer issues the same kind of report weekly or monthly, for example a competitor watch.</Empty>}</div>
  </Panel>;
}

const INQUIRY = { new: ['warn', 'New'], quoted: ['approved', 'Quoted'], declined: ['rejected', 'Declined'] };
function OrderRequests({ state, user, busy, act, setModal }) {
  const link = state.orderLink?.link, url = link ? `${window.location.origin}/order/${link}` : '';
  const [copied, setCopied] = useState(false);
  const open = state.pilot.publicOrders && state.pilot.enabled;
  const owner = can(user, 'owner'), op = can(user, 'operator');
  return <Panel title="Order requests" subtitle={!link ? 'No public order page yet. The owner can create one: prospects pick a template and tier and ask for a quote.' : open ? 'Your public order page is taking requests. Each request waits here until you quote or decline it; nothing is charged or emailed before you quote.' : 'Your order page exists but is not taking requests. Turn on "Public order page" in the pilot policy.'} className="full-section"
    action={op && <div className="button-row tight">
      {link && <><button className="btn small" onClick={() => navigator.clipboard?.writeText(url).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }, () => {})}><Copy size={11} />{copied ? 'Copied' : 'Copy order link'}</button><a className="btn small ghost" href={url} target="_blank" rel="noopener noreferrer"><ExternalLink size={11} />Open</a></>}
      {owner && <button className="btn small ghost" disabled={busy} onClick={() => act('pilot/order-link', {}, link ? 'New order link created; the old one no longer works.' : 'Order link created.')}><Link2 size={11} />{link ? 'New link' : 'Create order link'}</button>}
      {owner && link && <button className="btn small ghost" disabled={busy} onClick={() => act('pilot/order-link', { remove: true }, 'Order link removed.')}>Remove</button>}
    </div>}>
    <div className="table-scroll"><table aria-label="Order requests"><thead><tr><th>#</th><th>FROM</th><th>REQUEST</th><th>QUESTION</th><th>STATUS</th><th>RECEIVED</th><th></th></tr></thead><tbody>
      {state.inquiries.slice(0, 15).map(q => { const [kind, label] = INQUIRY[q.status] || ['', q.status]; const job = q.jobId && state.jobs.find(j => j.id === q.jobId); return <tr key={q.id}>
        <td>Q{q.number}</td><td>{q.customer}<small className="muted block">{q.email}</small></td>
        <td>{state.templates[q.brief.template]?.label} · {state.tiers[q.brief.tier].label}{q.brief.factCheck ? ' · Verified' : ''}</td>
        <td className="wrap clamp">{q.brief.question}</td>
        <td><Badge kind={kind}>{label}</Badge>{job ? <small className="muted block">job #{job.number}</small> : q.declineReason ? <small className="muted block">{q.declineReason}</small> : null}</td>
        <td>{time(q.createdAt)}</td>
        <td>{op && q.status === 'new' && <div className="button-row tight"><button className="btn small primary" disabled={busy || !state.pilot.enabled} onClick={() => act(`inquiries/${q.id}/quote`, {}, `Quoted Q${q.number}. ${state.pilot.notifyCustomers ? 'The quote and payment link are emailed to the customer.' : 'Copy the customer link from the job to send it.'}`)}>Quote</button><button className="btn small ghost" disabled={busy} onClick={() => setModal({ kind: 'inquiry-decline', inquiry: q })}>Decline</button></div>}</td>
      </tr>; })}
    </tbody></table>{!state.inquiries.length && <Empty>No order requests yet.</Empty>}</div>
  </Panel>;
}

function Messages({ state, user, busy, act, setModal, mail }) {
  const p = state.pilot;
  const live = mail?.live;
  return <Panel title="Customer emails" subtitle={p.notifyCustomers ? `${live ? `Sent through ${mail.host}` : 'Simulated: recorded here, not sent'} · built only from job facts and checked before sending` : 'Off. The owner can turn them on in the pilot policy.'} className="full-section"
    action={can(user, 'operator') && p.messages.pending > 0 && <button className="btn small" disabled={busy} onClick={() => act('messages/send', {}, 'Queued emails sent.')}><Mail size={12} />Send queued</button>}>
    <div className="table-scroll"><table aria-label="Customer emails"><thead><tr><th>JOB</th><th>TO</th><th>MESSAGE</th><th>STATUS</th><th>WHEN</th><th></th></tr></thead><tbody>
      {state.outbox.slice(0, 12).map(m => { const [kind, label] = MESSAGE[m.status] || ['', m.status]; return <tr key={m.id}>
        <td>#{m.jobNumber}</td><td>{m.to}</td><td className="wrap clamp">{m.subject}{m.lastError && m.status !== 'sent' && <small className="muted block">{m.lastError}</small>}</td>
        <td><Badge kind={kind}>{label}{m.status === 'sent' && m.simulated ? ' (simulated)' : ''}</Badge></td><td>{time(m.sentAt || m.updatedAt)}</td>
        <td>{can(user, 'operator') && ['unknown', 'failed', 'blocked'].includes(m.status) && <button className="btn small ghost" disabled={busy} onClick={() => setModal({ kind: 'message-resolve', message: m })}>Resolve</button>}</td>
      </tr>; })}
    </tbody></table>{!state.outbox.length && <Empty>{p.notifyCustomers ? 'No emails yet. Quotes, deliveries, receipts and refunds are emailed to customers who gave an address.' : 'Customer emails are off.'}</Empty>}</div>
  </Panel>;
}

function Economics({ state }) {
  const e = state.pilot.economics;
  const rows = [...e.byTemplate.map(r => ({ ...r, group: 'Template' })), ...e.byTier.map(r => ({ ...r, group: 'Tier' })), ...e.byChannel.map(r => ({ ...r, group: 'Channel' }))];
  return <Panel title="Unit economics" subtitle="Closed jobs only, from booked revenue, metered cost and review time. Use it to set prices and pick what to sell." className="full-section">
    <div className="table-scroll"><table aria-label="Unit economics"><thead><tr><th>BY</th><th>GROUP</th><th>CLOSED</th><th>ACCEPTED</th><th>REFUND RATE</th><th>REVENUE</th><th>COST</th><th>NET</th><th>MARGIN</th><th>TRIES / JOB</th><th>HOURS TO DELIVER</th></tr></thead><tbody>
      {rows.map(r => <tr key={`${r.group}-${r.key}`}><td className="muted">{r.group}</td><td>{r.label}</td><td>{r.closed}</td><td>{r.completed}</td><td>{pct(r.refundRate)}</td><td>{usd(r.revenue)}</td><td>{usd(r.cost)}</td>
        <td className={r.net < 0 ? 'negative-text' : 'positive-text'}>{usd(r.net)}</td><td>{pct(r.margin)}</td><td>{r.avgAttempts.toFixed(1)}</td><td>{r.avgHoursToDeliver === null ? '—' : r.avgHoursToDeliver.toFixed(1)}</td></tr>)}
    </tbody></table>{!rows.length && <Empty>No closed jobs yet. Figures appear when jobs are accepted, refunded, failed or cancelled.</Empty>}</div>
  </Panel>;
}

export function Pilot(ctx) {
  const { state, user, busy, act, setModal } = ctx;
  const p = state.pilot;
  const [picked, setSelected] = useState(null);
  const selected = picked && state.jobs.some(j => j.id === picked) ? picked : state.jobs[0]?.id || null;
  const selectedJob = state.jobs.find(j => j.id === selected);
  const [provider, setProvider] = useState(null), [readiness, setReadiness] = useState(null), [payments, setPayments] = useState('simulated'), [mail, setMail] = useState(null);
  useEffect(() => { api('pilot').then(r => { setProvider(r.provider); setReadiness(r.readiness); setPayments(r.payments); setMail(r.mail); }, () => {}); }, [p.liveProviderAllowed, p.ratesReviewedAt, p.completed, p.agentId, p.minTier, p.notifyCustomers, p.publicOrders]);
  const agent = state.agents.find(a => a.id === p.agentId);
  const unknownFor = job => state.intents.find(i => i.kind === 'research' && i.jobId === job.id && i.status === 'unknown');
  const usedPct = p.totalBudget ? Math.min(100, p.committed / p.totalBudget * 100) : 0;
  return <>
    <div className={`notice ${provider?.live ? 'danger' : ''}`}><FileSearch size={15} /><span>{provider?.live
      ? <><strong>Live provider active.</strong> New production attempts call {provider.model} and spend real money on the server's API account. {payments === 'provider' ? 'Customer payments arrive from the payment provider.' : 'Customer payments are simulated.'}</>
      : <><strong>Research pilot: one narrow paid workflow.</strong> Jobs run on the simulated writer{provider?.liveConfigured ? '; a live provider is configured on the server but the owner has not permitted it' : ''}. {payments === 'provider' ? 'Customer payments arrive from the payment provider.' : 'Customers pay through their link with simulated payments; no money moves.'}</>}</span></div>
    <section className="stats">
      <Stat label="Pilot budget used" value={usd(p.committed)} caption={`of ${usd(p.totalBudget)} · ${usd(p.remaining)} left`} icon={ShieldCheck} />
      <Stat label="Open jobs" value={`${p.openJobs} / ${p.maxOpenJobs}`} caption={`${p.completed} completed · ${p.refunded} refunded · ${p.failed} failed`} icon={FileSearch} />
      <Stat label="Pilot net" value={usd(p.net)} caption={`${usd(p.netRevenue)} accepted revenue − ${usd(p.cost)} cost (incl. ${usd(p.reviewCost)} review time)`} icon={CheckCircle2} tone={p.net < 0 ? "warn" : ""} />
      <Stat label="Monthly recurring" value={usd(p.monthlyRecurring)} caption={`${p.activeRetainers} active retainer${p.activeRetainers === 1 ? '' : 's'} · ${usd(p.customerFundsHeld)} customer funds held`} icon={Repeat} />
    </section>
    <div className="charts-row">
      <Panel title="Pilot policy" subtitle="Owner-set. Agents cannot change it." action={can(user, 'owner') && <button className="btn small" onClick={() => setModal({ kind: 'pilot-policy' })}>Edit policy</button>}>
        <div className="capital-body">
          <div className="capital-total">Status<strong>{p.enabled ? 'Accepting jobs' : 'Paused'}</strong></div>
          <div className="policy-track"><div style={{ width: `${usedPct}%` }} /></div>
          <p className="policy-copy">Assigned agent: <strong>{agent?.name || '—'}</strong> (T{agent?.tier ?? 0}; pilot requires T{p.minTier}+). Per-job worst-case cap {usd(p.maxJobCost)}. Up to {p.maxAttempts} production attempt{p.maxAttempts > 1 ? 's' : ''} per job. {p.requireReview ? `A person reviews every report before delivery; reviewer time is charged per decision: ${Object.entries(state.tiers).map(([k, t]) => `${t.label} ${usd(p.reviewCosts?.[k])}`).join(' · ')}.` : 'Reports that pass checks are delivered without review.'} Quotes are refused below a {p.minMargin}% worst-case margin.</p>
          <div className="reserve-note"><ShieldCheck size={13} />Writer: {provider ? (provider.live ? `live (${provider.model})` : 'simulated') : '…'} · Live provider {p.liveProviderAllowed ? 'permitted by owner' : 'not permitted'}</div>
        </div>
      </Panel>
      <Panel title="How a job moves" subtitle="Each step is a journal entry or an audit event">
        <ol className="flow-list">
          <li><strong>Quote</strong> — fixed price by tier; worst-case cost and review time must leave the minimum margin.</li>
          <li><strong>Payment</strong> — the customer pays through their link (or a provider confirms it); held as a liability, not revenue.</li>
          <li><strong>Produce</strong> — worst case reserved, then the writer runs; metered cost settles.</li>
          <li><strong>Check & review</strong> — automatic checks (and, for verified jobs, a claim-by-claim fact check), then a person approves.</li>
          <li><strong>Accept or dispute</strong> — the customer decides on their link: revenue recognised, or refunded in full.</li>
        </ol>
      </Panel>
    </div>
    <Panel title="Research jobs" subtitle="Select a job to see checks, history and the report" className="full-section" action={can(user, 'operator') && <button className="btn small primary" disabled={!p.enabled} onClick={() => setModal({ kind: 'job-new' })}><Plus size={12} />New job</button>}>
      <div className="table-scroll"><table><thead><tr><th>#</th><th>CUSTOMER</th><th>QUESTION</th><th>TIER</th><th>STATUS</th><th>PRICE</th><th>COST</th><th>MARGIN</th><th>TRIES</th><th></th></tr></thead><tbody>
        {state.jobs.map(j => { const [kind, label] = STATUS[j.status] || ['', j.status]; return <tr key={j.id} className={`clickable ${selected === j.id ? 'selected' : ''}`} onClick={() => setSelected(j.id)}>
          <td>{j.number}{j.retainer ? <small className="muted block">R{j.retainer.number}·{j.retainer.issue}</small> : null}</td><td>{j.customer}</td><td className="wrap clamp">{j.brief.question}</td><td>{state.tiers[j.brief.tier].label}{j.brief.factCheck ? <small className="muted block">Verified</small> : null}</td><td><Badge kind={kind}>{label}</Badge></td>
          <td>{usd(j.quote.price)}</td><td>{usd(j.cost)}</td><td>{j.revenue ? pct((j.revenue - j.refund - j.cost) / j.revenue) : '—'}</td><td>{j.attempts}</td>
          <td><NextStep job={j} user={user} busy={busy} act={act} setModal={setModal} unknownIntent={unknownFor(j)} /></td></tr>; })}
      </tbody></table>{!state.jobs.length && <Empty>No jobs yet. Create one to quote a research report.</Empty>}</div>
    </Panel>
    <OrderRequests {...ctx} />
    <Retainers {...ctx} />
    <Messages {...ctx} mail={mail} />
    <Economics state={state} />
    {can(user, 'operator') && <Readiness readiness={readiness} />}
    {selectedJob && <Panel title={`Job #${selectedJob.number}`} subtitle={selectedJob.customer} className="full-section"><JobDetail jobId={selectedJob.id} state={state} version={selectedJob.updatedAt} /></Panel>}
  </>;
}

export function renderPilotModal(modal, { state, modalProps, submitModal }) {
  const j = modal.job;
  switch (modal.kind) {
    case 'job-new': return <FormModal {...modalProps} title="New research job" description="Quotes a fixed price for the tier and checks the worst-case cost against the pilot cap. Nothing is charged until you record the customer's payment." submitLabel="Create quote" fields={[
      { name: 'customer', label: 'Customer', maxLength: 80, placeholder: 'e.g. Northwind Ltd' },
      { name: 'customerEmail', label: 'Customer email', type: 'email', required: false, maxLength: 190, placeholder: state.pilot.notifyCustomers ? 'The quote and link are emailed here' : 'Customer emails are off; kept for your records' },
      { name: 'template', label: 'Template', type: 'select', defaultValue: 'report', options: Object.entries(state.templates).map(([value, t]) => ({ value, label: `${t.label} — ${t.sections.filter(x => x !== 'Sources').join(', ')}` })) },
      { name: 'question', label: 'Research question', maxLength: 600, placeholder: 'e.g. How are mid-size firms budgeting for AI agent spend controls?' },
      { name: 'tier', label: 'Tier', type: 'select', defaultValue: 'standard', options: Object.entries(state.tiers).map(([value, t]) => ({ value, label: `${t.label} — ${usd(t.price)} · up to ${t.maxWords} words · ${t.minSources}+ sources · ${t.review.toLowerCase()}` })) },
      { name: 'factCheck', label: `Verified: fact-check every cited claim (+${Object.entries(state.tiers).map(([k, t]) => `${usd(state.factCheck.surcharge[k])} ${t.label}`).join(' / ')})`, type: 'checkbox', defaultValue: false },
      { name: 'audience', label: 'Audience', required: false, maxLength: 120, placeholder: 'Business decision makers' },
      { name: 'scope', label: 'Scope notes', required: false, maxLength: 600, placeholder: 'Regions, time frame, exclusions' },
    ]} onSubmit={({ customer, customerEmail, ...brief }) => submitModal('jobs', { customer, customerEmail, brief }, 'Job quoted. Copy the customer link to collect payment.')} />;
    case 'retainer-new': return <FormModal {...modalProps} title="New retainer" description="Issues the same kind of report on a schedule. Each issue is a separate quote with its own customer link, payment and acceptance, and must still clear the margin floor. Missed periods are never issued in bulk." submitLabel="Create retainer" fields={[
      { name: 'customer', label: 'Customer', maxLength: 80, placeholder: 'e.g. Northwind Ltd' },
      { name: 'customerEmail', label: 'Customer email', type: 'email', required: false, maxLength: 190 },
      { name: 'template', label: 'Template', type: 'select', defaultValue: 'competitor', options: Object.entries(state.templates).map(([value, t]) => ({ value, label: t.label })) },
      { name: 'question', label: 'Standing question', maxLength: 600, placeholder: 'e.g. What did our three main competitors change this period?' },
      { name: 'tier', label: 'Tier', type: 'select', defaultValue: 'brief', options: Object.entries(state.tiers).map(([value, t]) => ({ value, label: `${t.label} — ${usd(t.price)} list` })) },
      { name: 'factCheck', label: 'Verified: fact-check every cited claim (adds the verified surcharge to each issue)', type: 'checkbox', defaultValue: false },
      { name: 'cadence', label: 'Cadence', type: 'select', defaultValue: 'monthly', options: Object.entries(state.cadences).map(([value, c]) => ({ value, label: c.label })) },
      { name: 'issues', label: 'Number of issues', type: 'number', min: '1', max: '24', defaultValue: 6 },
      { name: 'discount', label: 'Retainer discount (%)', type: 'number', min: '0', max: '20', defaultValue: 10 },
    ]} onSubmit={({ customer, customerEmail, cadence, issues, discount, ...brief }) => submitModal('retainers', { customer, customerEmail, cadence, issues, discount, brief }, 'Retainer created; the first issue is quoted.')} />;
    case 'message-resolve': { const m = modal.message; return <FormModal {...modalProps} title={`Email for job #${m.jobNumber}`} description={m.status === 'unknown' ? 'The mail provider did not confirm whether this email went out. Check the provider\'s log before deciding, so the customer is not emailed twice.' : `This email was ${m.status}: ${m.lastError || ''}`} submitLabel="Save" fields={[
      { name: 'outcome', label: 'Decision', type: 'select', options: [...(m.status === 'unknown' ? [{ value: 'sent', label: 'The provider shows it was sent' }] : []), { value: 'resend', label: 'Send it again' }, { value: 'drop', label: 'Do not send' }] },
    ]} onSubmit={b => submitModal(`messages/${m.id}/resolve`, b, 'Email decision saved.')} />; }
    case 'inquiry-decline': { const q = modal.inquiry; return <FormModal {...modalProps} title={`Decline order request Q${q.number}`} description={`${q.customer} is not emailed: replies to unverified addresses could be used to send mail to someone who never asked. Contact them yourself if you want to.`} submitLabel="Decline request" fields={[{ name: 'reason', label: 'Reason (kept in the audit trail)', maxLength: 200, placeholder: 'e.g. Outside what we sell' }]} onSubmit={b => submitModal(`inquiries/${q.id}/decline`, b, 'Order request declined.')} />; }
    case 'job-fund': return <FormModal {...modalProps} title={`Record payment for job #${j.number}`} description={`Records the customer's prepayment of ${usd(j.quote.price)}. It is held as a liability and only becomes revenue when the customer accepts the report. In sandbox mode this is a simulated payment.`} submitLabel="Record payment" fields={[{ name: 'paymentRef', label: 'Payment reference', maxLength: 80, defaultValue: `SIM-${String(j.number).padStart(4, '0')}` }]} onSubmit={b => submitModal(`jobs/${j.id}/fund`, b, 'Payment recorded and held.')} />;
    case 'job-revise': return <FormModal {...modalProps} title={`Return job #${j.number} for revision`} description="Your note goes to the writer with the next attempt. If no attempts are left, the job fails and the customer is refunded." submitLabel="Return for revision" fields={[{ name: 'note', label: 'What needs to change', maxLength: 300 }]} onSubmit={b => submitModal(`jobs/${j.id}/revise`, b, 'Returned for revision.')} />;
    case 'job-dispute': return <FormModal {...modalProps} title={`Customer dispute on job #${j.number}`} description="Books the revenue and a full refund, so the agent's refund rate reflects it. The research cost stays with the agent." submitLabel="Refund customer" fields={[{ name: 'reason', label: 'Dispute reason', maxLength: 300 }]} onSubmit={b => submitModal(`jobs/${j.id}/dispute`, b, 'Customer refunded.')} />;
    case 'job-cancel': return <FormModal {...modalProps} title={`Cancel job #${j.number}`} description="Any held payment goes back to the customer. Research cost already spent stays with the agent." submitLabel="Cancel job" fields={[{ name: 'reason', label: 'Reason', maxLength: 200 }]} onSubmit={b => submitModal(`jobs/${j.id}/cancel`, b, 'Job cancelled.')} />;
    case 'job-resolve': return <FormModal {...modalProps} title={`Resolve unknown outcome for job #${j.number}`} description={`The provider could not confirm what happened. Enter the cost from the provider's console or invoice. ${usd(modal.intent.maxCost)} stays reserved until you do. No deliverable is recovered; the job returns for another attempt.`} submitLabel="Resolve" fields={[
      { name: 'outcome', label: 'Provider record shows', type: 'select', options: [{ value: 'succeeded', label: 'Ran and was billed' }, { value: 'rejected', label: 'Failed or was aborted' }] },
      { name: 'actualCost', label: 'Billed cost (USD)', type: 'number', money: true, min: '0', step: '0.01', defaultValue: '0' },
      { name: 'evidence', label: 'Evidence reference', maxLength: 200, placeholder: 'e.g. request id or invoice line' },
    ]} onSubmit={b => submitModal(`intents/${modal.intent.id}/resolve`, b, 'Outcome resolved from provider evidence.')} />;
    case 'pilot-policy': { const p = state.pilot; return <FormModal {...modalProps} title="Research pilot policy" description="Bounds the pilot's spend and who may run it. Permitting the live provider lets production call a real model API, but only if the server operator has also configured one." submitLabel="Save pilot policy" fields={[
      { name: 'enabled', label: 'Accept new jobs', type: 'checkbox', defaultValue: p.enabled },
      { name: 'agentId', label: 'Assigned agent', type: 'select', defaultValue: p.agentId, options: state.agents.map(a => ({ value: a.id, label: `${a.name} (T${a.tier})` })) },
      { name: 'minTier', label: 'Minimum agent tier', type: 'number', min: '0', max: '3', defaultValue: p.minTier },
      { name: 'totalBudget', label: 'Total pilot budget (USD)', type: 'number', money: true, min: '0.01', step: '0.01', defaultValue: p.totalBudget / 100 },
      { name: 'maxJobCost', label: 'Per-job worst-case cap (USD)', type: 'number', money: true, min: '0.01', step: '0.01', defaultValue: p.maxJobCost / 100 },
      { name: 'maxOpenJobs', label: 'Open job limit', type: 'number', min: '1', max: '50', defaultValue: p.maxOpenJobs },
      { name: 'maxAttempts', label: 'Production attempts per job', type: 'number', min: '1', max: '3', defaultValue: p.maxAttempts },
      { name: 'requireReview', label: 'Require human review before delivery', type: 'checkbox', defaultValue: p.requireReview },
      ...Object.entries(state.tiers).map(([k, t]) => ({ name: `review_${k}`, label: `${t.label}: reviewer time per decision (USD)`, type: 'number', money: true, min: '0', step: '0.01', defaultValue: (p.reviewCosts?.[k] ?? t.reviewCost) / 100 })),
      { name: 'minMargin', label: 'Minimum worst-case margin (%)', type: 'number', min: '0', max: '90', defaultValue: p.minMargin },
      { name: 'liveProviderAllowed', label: 'Permit the live provider (real API spend)', type: 'checkbox', defaultValue: p.liveProviderAllowed },
      { name: 'notifyCustomers', label: 'Email customers automatically (quote, delivery, receipt, refund)', type: 'checkbox', defaultValue: p.notifyCustomers },
      { name: 'publicOrders', label: 'Public order page takes requests (needs an order link)', type: 'checkbox', defaultValue: p.publicOrders },
    ]} onSubmit={b => { const reviewCosts = {}; for (const k of Object.keys(state.tiers)) { reviewCosts[k] = b[`review_${k}`]; delete b[`review_${k}`]; } submitModal('pilot/settings', { ...b, reviewCosts }, 'Pilot policy updated.'); }} />; }
    default: return null;
  }
}
