import { useEffect, useState } from 'react';
import { Activity, ArrowUpRight, Bell, Bot, CircleDollarSign, Download, FileSignature, FlaskConical, Gauge, Pause, Play, RefreshCw, RotateCcw, ShieldCheck, Sparkles, Wallet } from 'lucide-react';
import { api, can, pct, time, usd } from './api.js';
import { Badge, Empty, FormModal, Panel, Stat } from './ui.jsx';

const SCENARIOS = [['normal', 'Normal market'], ['downturn', 'Demand downturn'], ['cost-spike', 'Compute price spike'], ['price-war', 'Competitor price war'], ['outage', 'Provider outage'], ['refund-wave', 'Refund wave']];
const breakerKind = b => ({ normal: '', conserve: 'warn', restricted: 'paused', frozen: 'rejected' }[b]);

// ---------------------------------------------------------------- shared panels
function AgentsTable({ state, user, busy, act, setView, compact, onSelect }) {
  return <Panel className="agents-panel" title={<>Agent fleet <span className="muted">/ {state.agents.length}</span></>} subtitle="Individual budgets, tiers and circuit breakers." action={compact && <button className="text-btn" onClick={() => setView('Agents')}>View all agents <ArrowUpRight size={13} /></button>}>
    <div className="table-scroll"><table><thead><tr><th>AGENT</th><th>STATUS</th><th>BALANCE</th><th>NET P&L</th><th>DAILY SPEND</th><th>TIER</th><th>BREAKER</th><th>VERSION</th><th>CONTROL</th></tr></thead><tbody>
      {state.agents.map((a, i) => <tr key={a.id}>
        <td><div className="agent-name"><span className={`agent-icon color-${i % 4}`}><Bot size={17} /></span><div><strong>{a.name}</strong><small>{a.strategy}</small></div></div></td>
        <td><Badge kind={a.status}>{a.status}</Badge></td>
        <td>{usd(a.balance)}{a.reserved > 0 && <small className="muted block">{usd(a.reserved)} reserved</small>}</td>
        <td className={a.net >= 0 ? 'positive-text' : 'negative-text'}>{usd(a.net)}</td>
        <td>{usd(a.spentToday)} <span className="muted">/ {usd(a.dailyLimit)}</span></td>
        <td><span className="autonomy">T{a.tier}{a.autonomy.decision === 'eligible' && <span className="pill">eligible T{a.autonomy.eligibleTier}</span>}</span></td>
        <td><Badge kind={breakerKind(a.breaker)}>{a.breaker}</Badge></td>
        <td><span className="autonomy">v{a.version}{a.canary && ' · canary'}</span></td>
        <td><div className="button-row tight">
          {can(user, 'operator') && <button className="btn small ghost" disabled={busy} aria-label={`${a.status === 'active' ? 'Pause' : 'Resume'} ${a.name}`} onClick={() => act(`agents/${a.id}/${a.status === 'active' ? 'pause' : 'resume'}`, {}, `${a.name} ${a.status === 'active' ? 'paused' : 'resumed'}.`)}>{a.status === 'active' ? <Pause size={12} /> : <Play size={12} />} {a.status === 'active' ? 'Pause' : 'Resume'}</button>}
          {onSelect && <button className="btn small ghost" aria-label={`Details for ${a.name}`} onClick={() => onSelect(a.id)}>Details</button>}
        </div></td>
      </tr>)}
    </tbody></table></div>
  </Panel>;
}

function Capital({ state }) {
  const { summary, treasury, settings, agents } = state;
  const allocated = agents.reduce((n, a) => n + a.balance, 0);
  const total = Math.max(1, summary.totalBalance);
  const available = Math.max(0, treasury.balance - settings.reserveFloor);
  return <Panel title="Capital allocation" subtitle="Where every simulated dollar lives" action={<Wallet size={16} color="#848893" />}>
    <div className="capital-body">
      <div className="capital-total">Total liquid capital<strong>{usd(summary.totalBalance)}</strong></div>
      <div className="capital-bar" aria-hidden="true"><span style={{ width: `${available / total * 100}%` }} /><span style={{ width: `${allocated / total * 100}%` }} /><span style={{ width: `${Math.min(settings.reserveFloor, treasury.balance) / total * 100}%` }} /></div>
      <div className="capital-line"><span><i />Available treasury</span><b>{usd(available)}</b></div>
      <div className="capital-line"><span><i />Agent balances</span><b>{usd(allocated)}</b></div>
      <div className="capital-line"><span><i />Protected reserve</span><b>{usd(settings.reserveFloor)}</b></div>
      <div className="capital-line"><span><i className="amber" />Reserved for in-flight work</span><b>{usd(summary.reserved)}</b></div>
      {summary.escrow > 0 && <div className="capital-line"><span><i className="blue" />Escrow</span><b>{usd(summary.escrow)}</b></div>}
      <div className="reserve-note"><ShieldCheck size={12} /> Reserve floor enforced before every reservation · ledger {summary.ledgerBalanced ? 'balanced' : 'OUT OF BALANCE'}</div>
    </div>
  </Panel>;
}

function Proposals({ state, user, busy, act, setModal, only }) {
  const shown = only ? state.proposals.filter(p => p.status === 'pending') : state.proposals;
  return <Panel title="Improvement proposals" subtitle="Evaluated on held-out seeds. Deployed as canaries. Human decisions." action={can(user, 'operator') && !only ? <button className="btn small" onClick={() => setModal({ kind: 'propose' })}><Sparkles size={12} />New proposal</button> : <FlaskConical size={17} color="#b4a0ff" />}>
    <div className="proposal-list">{shown.length ? shown.map(p => <article className="proposal" key={p.id}>
      <div className="proposal-top"><span className="proposal-icon"><Sparkles size={15} /></span><div><h3>{p.title}</h3><small className="muted">{p.agentName} · {p.risk} risk · {p.source} · base v{p.baseVersion}</small></div></div>
      {p.description && <p>{p.description}</p>}
      {p.evaluation && <div className={`evaluation ${p.evaluation.passed ? 'pass' : 'fail'}`}>
        <strong>{p.evaluation.passed ? 'Passed' : 'Failed'} held-out evaluation</strong> · {p.evaluation.seeds} seeds × {p.evaluation.conditions.length} conditions
        <div className="eval-grid"><span>Mean net</span><span>{usd(p.evaluation.baseline.meanNet)} → {usd(p.evaluation.candidate.meanNet)}</span><span>Survival</span><span>{pct(p.evaluation.baseline.survivalRate)} → {pct(p.evaluation.candidate.survivalRate)}</span><span>Refund rate</span><span>{pct(p.evaluation.baseline.meanRefundRate, 1)} → {pct(p.evaluation.candidate.meanRefundRate, 1)}</span><span>Worst case</span><span>{usd(p.evaluation.baseline.worstNet)} → {usd(p.evaluation.candidate.worstNet)}</span></div>
        <ul>{p.evaluation.reasons.map(r => <li key={r}>{r}</li>)}</ul>
      </div>}
      <div className="proposal-meta"><span>{p.expectedImpact}</span>{p.status === 'pending' && can(user, 'operator') ? <div className="button-row">
        <button className="btn small ghost" disabled={busy} aria-label={`Reject ${p.title}`} onClick={() => act(`proposals/${p.id}/reject`, {}, 'Proposal rejected.')}>Reject</button>
        {!p.evaluation && <button className="btn small" disabled={busy} aria-label={`Evaluate ${p.title}`} onClick={() => act(`proposals/${p.id}/evaluate`, {}, 'Evaluation complete.')}><Gauge size={11} />Evaluate</button>}
        {p.evaluation?.passed && <button className="btn small primary" disabled={busy} aria-label={`Approve ${p.title}`} onClick={() => act(`proposals/${p.id}/approve`, {}, 'Candidate deployed as a canary.')}>Approve canary <ArrowUpRight size={11} /></button>}
      </div> : <Badge kind={p.status}>{p.status.replace('_', ' ')}</Badge>}</div>
    </article>) : <Empty>All caught up. No proposals awaiting review.</Empty>}</div>
  </Panel>;
}

function Events({ state, setView, limit }) {
  const shown = limit ? state.events.slice(0, limit) : state.events;
  return <Panel title="Activity stream" subtitle="Recent operational history (full hash-chained record in Audit)" action={limit && <button className="text-btn" onClick={() => setView('Audit')}>View all <ArrowUpRight size={13} /></button>}>
    <div className="activity-list">{shown.map(e => <div className="activity" key={e.id}><span className={`activity-icon ${e.type}`}>{['policy', 'governance', 'security'].includes(e.type) ? <ShieldCheck size={12} /> : <Activity size={12} />}</span><div><p>{e.message}</p><small>#{e.seq} · {e.type} · {e.actor} · {time(e.createdAt)}</small></div></div>)}</div>
  </Panel>;
}

// ---------------------------------------------------------------- pages
const ALERT_VIEW = { ledger: 'Treasury', workspace: 'Operations', reconciliation: 'Operations', agents: 'Agents', pilot: 'Research pilot', email: 'Research pilot', sales: 'Research pilot' };
const ALERT_KIND = { critical: 'rejected', warning: 'warn', info: '' };
function Alerts({ state, setView }) {
  const [delivery, setDelivery] = useState(null);
  useEffect(() => { api('alerts').then(r => setDelivery(r.delivery), () => {}); }, []);
  if (!state.alerts.length) return null;
  return <Panel title={`Needs attention (${state.alerts.length})`} subtitle={delivery ? (delivery.configured ? `Also sent to ${delivery.host} when they open and clear` : 'Shown here only. Set AUTONOMIX_ALERT_WEBHOOK_URL to send them to your incident channel.') : 'Computed from the workspace'} className="full-section alerts-panel" action={<Bell size={16} color="#d3b383" />}>
    <div className="alert-list" role="list">{state.alerts.slice(0, 8).map(a => <div key={a.key} className={`alert-row ${a.severity}`} role="listitem">
      <Badge kind={ALERT_KIND[a.severity]}>{a.severity}</Badge>
      <div className="alert-text"><strong>{a.title}</strong><small>{a.detail}</small></div>
      {ALERT_VIEW[a.area] && <button className="text-btn" onClick={() => setView(ALERT_VIEW[a.area])}>Open <ArrowUpRight size={12} /></button>}
    </div>)}</div>
  </Panel>;
}

export function Overview(ctx) {
  const { state } = ctx; const { summary, agents } = state;
  const max = Math.max(1, ...agents.map(x => Math.max(x.revenue, x.costs)));
  return <>
    <Alerts {...ctx} />
    <div className="stats">
      <Stat label="Total capital" value={usd(summary.totalBalance)} caption="Treasury + agents + reserved + escrow" icon={Wallet} />
      <Stat label="Net profit" value={usd(summary.netProfit)} caption="Revenue − refunds − costs (simulated)" icon={CircleDollarSign} />
      <Stat label="Active agents" value={`${summary.activeAgents} / ${summary.totalAgents}`} caption="Budget-controlled operators" icon={Bot} />
      <Stat label="Reserve-adjusted runway" value={`${summary.runwayDays} days`} caption="At the configured daily spend cap" icon={ShieldCheck} />
    </div>
    <div className="stats">
      <Stat label="Open intents" value={summary.openIntents} caption="Reserved, dispatched or unknown" icon={Activity} />
      <Stat label="Unknown exposure" value={usd(summary.unknownExposure)} caption="Held until reconciled" icon={RefreshCw} tone={summary.unknownExposure ? 'warn' : ''} />
      <Stat label="Spent today" value={usd(summary.spentToday)} caption={`of ${usd(state.settings.dailySpendLimit)} workspace cap · day ${state.day}`} icon={Gauge} />
      <Stat label="Ledger" value={summary.ledgerBalanced && summary.reconciled ? 'Balanced' : 'Check'} caption={`${state.chain.journal} postings · ${state.chain.audit} audit records`} icon={ShieldCheck} />
    </div>
    <div className="charts-row">
      <Panel title="Economic performance" subtitle="Cumulative simulated results by agent" action={<span className="pill">Cycle {state.tick}</span>}>
        <div className="chart-summary"><strong>{usd(summary.totalRevenue)}</strong><span className="muted">total revenue</span></div>
        <div className="performance-bars">{agents.map(a => <div className="performance-row" key={a.id}><span>{a.name}</span><div><div className="bar revenue" style={{ width: `${Math.max(0, a.revenue / max * 100)}%` }} title={`Revenue: ${usd(a.revenue)}`} /><div className="bar cost" style={{ width: `${Math.max(0, a.costs / max * 100)}%` }} title={`Costs: ${usd(a.costs)}`} /></div><span>{usd(a.net)}</span></div>)}</div>
        <div className="chart-labels"><div className="legend"><span><i />Revenue</span><span><i className="purple" />Operating costs</span></div><span>Net P&L at right</span></div>
      </Panel>
      <Capital state={state} />
    </div>
    <AgentsTable {...ctx} compact />
    <div className="bottom-row"><Proposals {...ctx} only /><Events {...ctx} limit={5} /></div>
  </>;
}

export function AgentsPage(ctx) {
  const { state, user, busy, act, setModal } = ctx;
  const [selected, setSelected] = useState(state.agents[0]?.id);
  const a = state.agents.find(x => x.id === selected);
  return <>
    <div className="notice"><ShieldCheck size={16} /><span>Tiers are permission ceilings granted by an owner from evidence. Behavior versions are separate: a new version resets evidence and suspends grants.</span></div>
    <AgentsTable {...ctx} onSelect={setSelected} />
    {a && <div className="charts-row">
      <Panel title={`${a.name} · v${a.version} · T${a.tier}`} subtitle={`${a.strategy} · created ${time(a.createdAt)}`} action={<div className="button-row tight">
        {can(user, 'owner') && <button className="btn small" onClick={() => setModal({ kind: 'allocate', agent: a })}>Allocate</button>}
        {can(user, 'owner') && <button className="btn small ghost" onClick={() => setModal({ kind: 'withdraw', agent: a })}>Withdraw</button>}
        {can(user, 'operator') && a.versions.length > 1 && <button className="btn small ghost" disabled={busy} onClick={() => act(`agents/${a.id}/rollback`, {}, `${a.name} rolled back.`)}><RotateCcw size={11} />Roll back</button>}
      </div>}>
        <div className="kv">
          <span>Balance</span><b>{usd(a.balance)}</b><span>Reserved</span><b>{usd(a.reserved)}</b>
          <span>Revenue / refunds / costs</span><b>{usd(a.revenue)} / {usd(a.refunds)} / {usd(a.costs)}</b>
          <span>Tasks (success rate)</span><b>{a.tasksCompleted + a.failedTasks} ({a.successRate}%)</b>
          <span>Trailing margin</span><b>{pct(a.trailing.margin)}</b><span>Runway</span><b>{Number.isFinite(a.trailing.runwayCycles) ? `${Math.floor(a.trailing.runwayCycles)} cycles` : '∞'}</b>
          <span>Behavior params</span><b>price ×{a.params.priceFactor} · compute ×{a.params.costFactor} · quality {a.params.qualityDelta >= 0 ? '+' : ''}{a.params.qualityDelta}</b>
          <span>Loss streak</span><b>{a.lossStreak}</b>
        </div>
        <h3 className="subhead">Version history</h3>
        <div className="table-scroll"><table><thead><tr><th>VERSION</th><th>SOURCE</th><th>PARAMS</th><th>AT</th></tr></thead><tbody>{a.versions.slice().reverse().map(v => <tr key={v.version}><td>v{v.version}</td><td>{v.source}</td><td>×{v.params.priceFactor} / ×{v.params.costFactor} / {v.params.qualityDelta}</td><td>{time(v.at)}</td></tr>)}</tbody></table></div>
      </Panel>
      <AutonomyCard {...ctx} agent={a} />
    </div>}
  </>;
}

function AutonomyCard({ agent: a, user, setModal }) {
  const r = a.autonomy, ev = r.evidence;
  return <Panel title="Autonomy evidence" subtitle={`Policy ${r.policyVersion}`} action={can(user, 'owner') && r.decision === 'eligible' && <button className="btn small primary" onClick={() => setModal({ kind: 'grant', agent: a })}>Issue T{a.tier + 1} grant</button>}>
    <div className="capital-body">
      <div className="capital-total">Decision<strong>{r.decision} · T{r.currentTier}{r.eligibleTier !== r.currentTier ? ` → T${r.eligibleTier}` : ''}</strong></div>
      <ul className="reasons">{r.reasons.map(x => <li key={x}>{x}</li>)}</ul>
      <div className="kv">
        <span>Evidence mode</span><b>{ev.mode}</b><span>Observed days</span><b>{ev.observedDays}</b><span>Settled tasks</span><b>{ev.settledTasks}</b>
        <span>Refund rate</span><b>{pct(ev.refundRate, 1)}</b><span>Net margin</span><b>{pct(ev.netMargin)}</b><span>Runway days</span><b>{ev.runwayDays}</b>
        <span>Reconciled</span><b>{ev.reconciled ? 'yes' : 'no — unknown outcomes'}</b>
      </div>
      <div className="reserve-note"><ShieldCheck size={12} />Eligibility is not authorization. Simulation evidence caps agents at T1.</div>
    </div>
  </Panel>;
}

export function Operations(ctx) {
  const { state, user, busy, act, setModal } = ctx;
  const [scenario, setScenario] = useState('normal'), [cycles, setCycles] = useState(1);
  const unknown = state.intents.filter(i => i.status === 'unknown');
  return <>
    <div className="charts-row">
      <Panel title="Run the economy" subtitle="Each cycle: quote → reserve → re-check → dispatch → record → reconcile → breakers">
        <div className="capital-body form-inline">
          <label className="form-field">Market scenario<select value={scenario} onChange={e => setScenario(e.target.value)}>{SCENARIOS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
          <label className="form-field">Cycles<input type="number" min="1" max="50" value={cycles} onChange={e => setCycles(Math.max(1, Math.min(50, Number(e.target.value) || 1)))} /></label>
          <div className="button-row">
            {can(user, 'operator') && <button className="btn primary" disabled={busy || state.frozen.active} onClick={() => act('simulate', { scenario, cycles }, `${cycles} ${scenario} cycle(s) completed.`)}><Play size={13} />Run</button>}
            {can(user, 'operator') && <button className="btn ghost" disabled={busy} onClick={() => act('reconcile', {}, 'Reconciliation pass complete.')}><RefreshCw size={13} />Reconcile unknowns ({unknown.length})</button>}
          </div>
        </div>
      </Panel>
      <Panel title="Autopilot" subtitle="Server-side scheduler; never touches capital, policy or grants">
        <div className="capital-body">
          <div className="capital-total">Status<strong>{state.settings.autopilotEnabled ? `Every ${state.settings.autopilotIntervalSec}s` : 'Off'}</strong></div>
          <p className="policy-copy">Autopilot runs cycles and reconciliation as the system actor. Freezes, breakers and spend caps still apply.</p>
          {can(user, 'owner') && <button className="btn" disabled={busy} onClick={() => act('settings', { autopilotEnabled: !state.settings.autopilotEnabled }, `Autopilot ${state.settings.autopilotEnabled ? 'disabled' : 'enabled'}.`)}>{state.settings.autopilotEnabled ? 'Disable autopilot' : 'Enable autopilot'}</button>}
        </div>
      </Panel>
    </div>
    <Panel title="Execution intents" subtitle="Durable record of every reserved effect and its outcome" className="full-section">
      <div className="table-scroll"><table><thead><tr><th>CYCLE</th><th>AGENT</th><th>SCENARIO</th><th>STATUS</th><th>RESERVED</th><th>ACTUAL COST</th><th>REVENUE</th><th>REFUND</th><th>ATTEMPTS</th><th>IDEMPOTENCY KEY</th></tr></thead><tbody>
        {state.intents.slice(0, 60).map(i => <tr key={i.id}><td>{i.tick}</td><td>{i.agentName} <small className="muted">v{i.agentVersion}</small></td><td>{i.scenario}</td><td><Badge kind={i.status === 'unknown' ? 'warn' : i.outcome === 'rejected' || i.status === 'cancelled' ? 'rejected' : ''}>{i.status === 'closed' ? i.outcome : i.status}</Badge></td><td>{usd(i.maxCost)}</td><td>{i.actualCost === undefined ? '—' : usd(i.actualCost)}</td><td>{i.revenue === undefined ? '—' : usd(i.revenue)}</td><td>{i.refund ? usd(i.refund) : '—'}</td><td>{i.attempts}</td><td><code>{i.idemKey}</code></td></tr>)}
      </tbody></table>{!state.intents.length && <Empty>No intents yet. Run a cycle.</Empty>}</div>
    </Panel>
    <Panel title="Subcontracts and escrow" subtitle="Operator-initiated simulation of T3 delegation. Escrow is restricted cash; releases are internal transfers, not revenue." action={can(user, 'owner') && state.agents.length > 1 && <button className="btn small" onClick={() => setModal({ kind: 'contract' })}>New subcontract</button>}>
      <div className="table-scroll"><table><thead><tr><th>PARENT → CHILD</th><th>DELIVERABLE</th><th>ESCROW</th><th>DEADLINE</th><th>STATUS</th><th></th></tr></thead><tbody>
        {state.contracts.map(c => <tr key={c.id}><td>{c.parentName} → {c.childName}</td><td>{c.deliverable}</td><td>{usd(c.amount)}</td><td>cycle {c.deadlineTick}</td><td><Badge kind={c.status === 'open' ? 'warn' : c.status === 'accepted' ? 'approved' : 'rejected'}>{c.status}</Badge></td><td>{c.status === 'open' && can(user, 'owner') && <div className="button-row tight"><button className="btn small" disabled={busy} onClick={() => act(`contracts/${c.id}/accept`, {}, 'Delivery accepted; escrow released.')}>Accept</button><button className="btn small ghost" disabled={busy} onClick={() => act(`contracts/${c.id}/dispute`, {}, 'Disputed; escrow returned.')}>Dispute</button></div>}</td></tr>)}
      </tbody></table>{!state.contracts.length && <Empty>No subcontracts.</Empty>}</div>
    </Panel>
  </>;
}

export function Treasury(ctx) {
  const { state, user, busy, act, setModal } = ctx;
  const { settings, summary } = state;
  return <>
    <div className="charts-row">
      <Capital state={state} />
      <Panel title="Spending policy" subtitle={`Limits reset each simulated day (${state.sim.cyclesPerDay} cycles)`} action={can(user, 'owner') && <button className="btn small" onClick={() => setModal({ kind: 'policy' })}>Edit policy</button>}>
        <div className="capital-body">
          <div className="capital-total">Workspace daily spending<strong>{usd(summary.spentToday)} <small className="muted">/ {usd(settings.dailySpendLimit)}</small></strong></div>
          <div className="policy-track"><div style={{ width: `${Math.min(100, summary.spentToday / settings.dailySpendLimit * 100)}%` }} /></div>
          <p className="policy-copy">Worst-case cost is reserved before dispatch and must fit agent, workspace, tier and reserve limits. Unused reservation is released only after the outcome is known.</p>
          <div className="reserve-note"><ShieldCheck size={13} />Protected reserve: {usd(settings.reserveFloor)} · Max unknown exposure per agent: {usd(settings.maxUnknownExposure)}</div>
          {can(user, 'owner') && <div className="button-row spaced"><button className="btn small" onClick={() => setModal({ kind: 'fund' })}>Inject capital</button><button className="btn small ghost" onClick={() => setModal({ kind: 'adjust' })}>Manual adjustment</button></div>}
        </div>
      </Panel>
    </div>
    <Panel title="Chart of accounts" subtitle="Balances derived from the double-entry journal. Debits positive, credits negative; every asset sums to zero." className="full-section">
      <div className="table-scroll"><table><thead><tr><th>ACCOUNT</th><th>USD</th></tr></thead><tbody>{state.accounts.map(a => <tr key={a.account}><td><code>{a.account}</code></td><td className={a.USD < 0 ? 'muted' : ''}>{usd(a.USD)}</td></tr>)}<tr><td><strong>Trial balance</strong></td><td><strong>{summary.ledgerBalanced ? 'Balanced (0.00)' : 'OUT OF BALANCE'}</strong></td></tr></tbody></table></div>
    </Panel>
    <Panel title="Treasury ledger" subtitle="Append-only journal. Corrections are reversals; history is never rewritten." action={can(user, 'auditor') && <a className="btn small ghost" href="/api/journal/export.csv"><Download size={11} />Export CSV</a>}>
      <div className="table-scroll"><table><thead><tr><th>#</th><th>ENTRY</th><th>AGENT</th><th>TYPE</th><th>AMOUNT</th><th>LINES</th><th>RECORDED</th><th></th></tr></thead><tbody>
        {state.ledger.map(l => <tr key={l.id}><td>{l.seq}</td><td>{l.description}</td><td>{l.agentName}</td><td>{l.type}</td><td className={l.amount > 0 ? 'positive-text' : ''}>{usd(l.amount)}</td><td><small className="muted">{l.lines.map(x => `${x.account.replace(/^asset:agent:[^:]+:/, 'agent:')} ${x.amount > 0 ? 'Dr' : 'Cr'} ${usd(Math.abs(x.amount))}`).join(' · ')}</small></td><td>{time(l.createdAt)}</td><td>{l.reversible && can(user, 'owner') && <button className="btn small ghost" disabled={busy} onClick={() => act(`journal/${l.id}/reverse`, {}, 'Entry reversed.')}>Reverse</button>}</td></tr>)}
      </tbody></table></div>
    </Panel>
  </>;
}

export function Lab(ctx) {
  return <><div className="notice"><ShieldCheck size={15} /><span>Candidates are scored against the current baseline on held-out seeds under normal, cost-spike, price-war and refund-wave markets. Approval deploys a 6-cycle canary that rolls back automatically on regression. The evaluator is not agent-modifiable.</span></div><Proposals {...ctx} /></>;
}

export function Autonomy(ctx) {
  const { state, user, busy, act, setModal } = ctx;
  return <>
    <Panel title="Tier policy" subtitle={`Versioned policy ${state.policy.version}. Agents cannot change their own policy, evaluator or grants.`} className="full-section">
      <div className="table-scroll"><table><thead><tr><th>TIER</th><th>MIN DAYS</th><th>MIN SETTLED TASKS</th><th>MAX REFUND RATE</th><th>MIN RUNWAY DAYS</th><th>MIN NET MARGIN</th><th>PER-TASK COST CAP</th></tr></thead><tbody>
        <tr><td>T0 · Simulation</td><td>—</td><td>—</td><td>—</td><td>—</td><td>—</td><td>{usd(state.tierTaskCap[0])}</td></tr>
        {[1, 2, 3].map(t => { const g = state.policy.tiers[t]; return <tr key={t}><td>T{t} · {['', 'Micro-budget', 'Live commerce', 'Bounded delegation'][t]}</td><td>{g.minObservedDays}</td><td>{g.minSettledTasks}</td><td>{pct(g.maxRefundRate)}</td><td>{g.minRunwayDays}</td><td>{pct(g.minNetMargin)}</td><td>{usd(state.tierTaskCap[t])}</td></tr>; })}
      </tbody></table></div>
    </Panel>
    <Panel title="Eligibility by agent" subtitle="Computed from reconciled, version-bound evidence. Owner signature required to promote." className="full-section">
      <div className="table-scroll"><table><thead><tr><th>AGENT</th><th>TIER</th><th>DECISION</th><th>DAYS</th><th>TASKS</th><th>REFUNDS</th><th>MARGIN</th><th>REASONS</th><th></th></tr></thead><tbody>
        {state.agents.map(a => <tr key={a.id}><td>{a.name} <small className="muted">v{a.version}</small></td><td>T{a.tier}</td><td><Badge kind={a.autonomy.decision === 'eligible' ? 'approved' : a.autonomy.decision === 'freeze' || a.autonomy.decision === 'demote' ? 'rejected' : ''}>{a.autonomy.decision}</Badge></td><td>{a.autonomy.evidence.observedDays}</td><td>{a.autonomy.evidence.settledTasks}</td><td>{pct(a.autonomy.evidence.refundRate, 1)}</td><td>{pct(a.autonomy.evidence.netMargin)}</td><td className="wrap">{a.autonomy.reasons.join(' ')}</td><td>{can(user, 'owner') && a.autonomy.decision === 'eligible' && <button className="btn small primary" onClick={() => setModal({ kind: 'grant', agent: a })}>Grant T{a.tier + 1}</button>}</td></tr>)}
      </tbody></table></div>
    </Panel>
    <Panel title="Grants" subtitle="Bound to agent version and policy version; expire and can be revoked at any time.">
      <div className="table-scroll"><table><thead><tr><th>AGENT</th><th>TRANSITION</th><th>VERSION</th><th>ISSUED BY</th><th>ISSUED</th><th>EXPIRES</th><th>STATE</th><th></th></tr></thead><tbody>
        {state.grants.map(g => <tr key={g.id}><td>{g.agentName}</td><td>T{g.fromTier} → T{g.toTier}</td><td>v{g.agentVersion}</td><td>{g.issuedBy}</td><td>{time(g.issuedAt)}</td><td>{time(g.expiresAt)}</td><td><Badge kind={g.revokedAt ? 'rejected' : 'approved'}>{g.revokedAt ? `inactive: ${g.revokeReason}` : 'active'}</Badge></td><td>{!g.revokedAt && can(user, 'owner') && <button className="btn small ghost" disabled={busy} onClick={() => act(`grants/${g.id}/revoke`, { reason: 'Revoked by owner' }, 'Grant revoked.')}>Revoke</button>}</td></tr>)}
      </tbody></table>{!state.grants.length && <Empty>No grants issued. Run cycles until an agent becomes eligible.</Empty>}</div>
    </Panel>
  </>;
}

export function Benchmarks({ state, user, setError }) {
  const [result, setResult] = useState(null), [busy, setBusy] = useState(false);
  async function run(e) {
    e.preventDefault(); setBusy(true); setError('');
    const f = Object.fromEntries(new FormData(e.currentTarget));
    try { setResult(await api('benchmarks', { method: 'POST', body: { shock: f.shock, cycles: Number(f.cycles), seeds: Number(f.seeds) } })); } catch (err) { setError(err.message); } finally { setBusy(false); }
  }
  return <>
    <Panel title="Shock benchmark" subtitle="Runs each agent's current behavior version through a deterministic market with a mid-run shock, across seeds." className="full-section">
      <form className="capital-body form-inline" onSubmit={run}>
        <label className="form-field">Shock<select name="shock" defaultValue="cost-spike">{SCENARIOS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
        <label className="form-field">Cycles<input name="cycles" type="number" min="10" max="2000" defaultValue="120" /></label>
        <label className="form-field">Seeds<input name="seeds" type="number" min="1" max="50" defaultValue="5" /></label>
        {can(user, 'operator') ? <button className="btn primary" disabled={busy} type="submit"><Gauge size={13} />{busy ? 'Running…' : 'Run benchmark'}</button> : <p className="muted">Operators can run benchmarks.</p>}
      </form>
    </Panel>
    {result && <Panel title={`Results · ${result.shock} · ${result.cycles} cycles × ${result.seeds} seeds`} subtitle={result.disclosure}>
      <div className="table-scroll"><table><thead><tr><th>AGENT</th><th>SURVIVAL</th><th>MEAN NET</th><th>WORST NET</th><th>REFUND RATE</th><th>MEAN DRAWDOWN</th><th>BREAKER TRIPS</th><th>MEDIAN CYCLES TO RUIN</th></tr></thead><tbody>
        {result.results.map(r => <tr key={r.agentId}><td>{r.agentName} <small className="muted">v{r.version}</small></td><td>{pct(r.survivalRate)}</td><td className={r.meanNet >= 0 ? 'positive-text' : 'negative-text'}>{usd(r.meanNet)}</td><td>{usd(r.worstNet)}</td><td>{pct(r.meanRefundRate, 1)}</td><td>{usd(r.meanMaxDrawdown)}</td><td>{r.breakerTrips}</td><td>{r.medianCyclesToRuin ?? '—'}</td></tr>)}
        <tr><td><strong>Cohort</strong></td><td><strong>{pct(result.cohort.survivalRate)}</strong></td><td><strong>{usd(result.cohort.meanNet)}</strong></td><td colSpan="5" /></tr>
      </tbody></table></div>
    </Panel>}
    {!result && <Panel title="What this measures" subtitle={`${state.agents.length} agents in the cohort`}><p className="section-intro">Survival, net contribution, refund rate, drawdown and breaker trips under the selected shock. Results are reproducible for the same inputs and describe sandbox behavior only — they do not establish live commercial competence.</p></Panel>}
  </>;
}

export function Audit(ctx) {
  const { user, setError } = ctx;
  const [verify, setVerify] = useState(null), [records, setRecords] = useState(null), [busy, setBusy] = useState(false);
  useEffect(() => { if (can(user, 'auditor')) api('audit?limit=100').then(setRecords).catch(e => setError(e.message)); }, [user, setError, ctx.state.chain.audit]);
  async function runVerify() { setBusy(true); try { setVerify(await api('audit/verify')); } catch (e) { setError(e.message); } finally { setBusy(false); } }
  if (!can(user, 'auditor')) return <Events {...ctx} />;
  return <>
    <div className="charts-row">
      <Panel title="Integrity verification" subtitle="Recomputes both hash chains and rebuilds every balance from the journal.">
        <div className="capital-body">
          <button className="btn primary" disabled={busy} onClick={runVerify}><ShieldCheck size={13} />{busy ? 'Verifying…' : 'Verify audit chain'}</button>
          {verify && <div className={`evaluation ${verify.ok ? 'pass' : 'fail'}`} role="status"><strong>{verify.ok ? 'Verified: chains intact and balances match' : 'Verification FAILED'}</strong>
            <div className="eval-grid"><span>Journal</span><span>{verify.journal.count} entries · {verify.journal.ok ? 'intact' : `broken at #${verify.journal.brokenAtSeq}`}</span><span>Audit</span><span>{verify.audit.count} records · {verify.audit.ok ? 'intact' : `broken at #${verify.audit.brokenAtSeq}`}</span><span>Balances</span><span>{verify.balances.ok ? 'rebuilt = cached' : 'mismatch'}</span><span>Journal head</span><span><code>{verify.journal.head.slice(0, 16)}…</code></span></div>
            <p className="muted small">{verify.note}</p></div>}
        </div>
      </Panel>
      <Panel title="Evidence exports" subtitle="For auditors, finance and regulators">
        <div className="capital-body"><div className="button-row column">
          <a className="btn" href="/api/audit/export.json"><Download size={12} />Evidence bundle (JSON)</a>
          <a className="btn ghost" href="/api/journal/export.csv"><Download size={12} />Journal (CSV)</a>
          {can(user, 'owner') && <a className="btn ghost" href="/api/backup"><Download size={12} />Database backup</a>}
        </div></div>
      </Panel>
    </div>
    <Checkpoints {...ctx} />
    <Panel title="Audit log" subtitle="Hash-chained, append-only control-plane record">
      <div className="table-scroll"><table><thead><tr><th>#</th><th>TYPE</th><th>ACTOR</th><th>MESSAGE</th><th>AT</th><th>HASH</th></tr></thead><tbody>
        {(records || []).map(r => <tr key={r.id}><td>{r.seq}</td><td>{r.type}</td><td>{r.actor}</td><td className="wrap">{r.message}</td><td>{time(r.createdAt)}</td><td><code>{r.hash.slice(0, 10)}</code></td></tr>)}
      </tbody></table></div>
    </Panel>
  </>;
}

function Checkpoints({ user, setError, state }) {
  const [data, setData] = useState(null), [busy, setBusy] = useState(false);
  useEffect(() => { api('checkpoints').then(setData).catch(e => setError(e.message)); }, [setError, state.chain.audit]);
  async function create() { setBusy(true); try { setData(await api('checkpoints', { method: 'POST', body: {} })); } catch (e) { setError(e.message); } finally { setBusy(false); } }
  const signing = data?.signing, publishing = data?.publishing;
  return <Panel title="Signed checkpoints" subtitle={!data ? 'Loading…' : `${signing ? `Signed with Ed25519 key ${signing.keyId}, held outside the database` : 'Unsigned: set AUTONOMIX_CHECKPOINT_KEY to sign them'} · ${publishing?.configured ? `published to ${publishing.host}` : 'kept here only; set AUTONOMIX_ALERT_WEBHOOK_URL to publish them'} · written daily`} className="full-section"
    action={can(user, 'owner') && <button className="btn small" disabled={busy} onClick={create}><FileSignature size={12} />{busy ? 'Writing…' : 'Write checkpoint now'}</button>}>
    <p className="section-intro">A checkpoint records the heads of both hash chains and a hash of every balance, linked to the previous checkpoint and signed. Anyone with the public key can check an evidence export against it with <code>npm run evidence:verify</code>: a rewritten history no longer matches the signed heads.</p>
    <div className="table-scroll"><table aria-label="Signed checkpoints"><thead><tr><th>#</th><th>AT</th><th>JOURNAL</th><th>AUDIT</th><th>SIGNATURE</th><th>PUBLISHED</th></tr></thead><tbody>
      {(data?.checkpoints || []).slice(0, 10).map(c => <tr key={c.seq}><td>{c.seq}</td><td>{time(c.at)}</td><td>{c.journal.count} · <code>{c.journal.head.slice(0, 10)}</code></td><td>{c.audit.count} · <code>{c.audit.head.slice(0, 10)}</code></td>
        <td>{c.signature ? <Badge kind="approved">key {c.keyId}</Badge> : <Badge kind="warn">unsigned</Badge>}</td><td>{c.publishedAt ? time(c.publishedAt) : '—'}</td></tr>)}
    </tbody></table>{data && !data.checkpoints.length && <Empty>No checkpoints yet. The server writes one a day once there is activity.</Empty>}</div>
  </Panel>;
}

export function Settings(ctx) {
  const { state, user, busy, act, setModal, setError } = ctx;
  const [users, setUsers] = useState([]), [keys, setKeys] = useState([]), [secret, setSecret] = useState(null);
  const reload = () => { if (can(user, 'owner')) { api('users').then(setUsers).catch(e => setError(e.message)); api('api-keys').then(setKeys).catch(e => setError(e.message)); } };
  useEffect(reload, [user]);
  ctx.reloadAdmin = reload;
  return <>
    {secret && <div className="notice"><ShieldCheck size={15} /><span><strong>Copy now — shown once:</strong> <code className="secret">{secret}</code></span><button className="btn small" onClick={() => setSecret(null)}>Done</button></div>}
    <div className="charts-row">
      <Panel title="Workspace policy" subtitle="Owner-controlled. Changes are recorded in the audit chain." action={can(user, 'owner') && <button className="btn small" onClick={() => setModal({ kind: 'policy' })}>Edit</button>}>
        <div className="kv capital-body"><span>Reserve floor</span><b>{usd(state.settings.reserveFloor)}</b><span>Workspace daily limit</span><b>{usd(state.settings.dailySpendLimit)}</b><span>Max unknown exposure</span><b>{usd(state.settings.maxUnknownExposure)}</b><span>Cycles per simulated day</span><b>{state.sim.cyclesPerDay}</b><span>Autopilot</span><b>{state.settings.autopilotEnabled ? `on · ${state.settings.autopilotIntervalSec}s` : 'off'}</b></div>
      </Panel>
      <Panel title="Your account" subtitle={`${user.email} · ${user.role}`}>
        <div className="capital-body">{!user.apiKey && <><button className="btn" onClick={() => setModal({ kind: 'password' })}>Change password</button><TwoFactor user={user} busy={busy} setModal={setModal} onChange={reload} /></>}</div>
      </Panel>
    </div>
    {!user.apiKey && <Sessions busy={busy} act={act} setError={setError} />}
    {can(user, 'owner') && <>
      <Panel title="People" subtitle="Owners govern capital, policy and grants. Operators run and improve agents. Auditors verify. Viewers read." className="full-section" action={<button className="btn small" onClick={() => setModal({ kind: 'user', onDone: r => { setSecret(`${r.user.email} temporary password: ${r.temporaryPassword}`); reload(); } })}>Invite user</button>}>
        <div className="table-scroll"><table><thead><tr><th>NAME</th><th>EMAIL</th><th>ROLE</th><th>TWO-FACTOR</th><th>STATUS</th><th></th></tr></thead><tbody>
          {users.map(u => <tr key={u.id}><td>{u.name}</td><td>{u.email}</td><td>{u.id === user.id ? u.role : <select aria-label={`Role for ${u.email}`} value={u.role} disabled={busy} onChange={async e => { if (await act(`users/${u.id}`, { role: e.target.value }, 'Role updated.', { method: 'PATCH' })) reload(); }}>{['viewer', 'auditor', 'operator', 'owner'].map(r => <option key={r}>{r}</option>)}</select>}</td><td>{u.twoFactor ? 'on' : <span className="muted">off</span>}</td><td>{u.disabled ? 'disabled' : 'active'}</td><td>{u.id !== user.id && <div className="button-row tight">
            <button className="btn small ghost" disabled={busy} onClick={async () => { if (await act(`users/${u.id}`, { disabled: !u.disabled }, u.disabled ? 'User enabled.' : 'User disabled.', { method: 'PATCH' })) reload(); }}>{u.disabled ? 'Enable' : 'Disable'}</button>
            <button className="btn small ghost" disabled={busy} onClick={() => setModal({ kind: 'reset-password', member: u, onDone: r => { setSecret(`${u.email} temporary password: ${r.temporaryPassword}`); reload(); } })}>Reset password</button>
            {u.twoFactor && <button className="btn small ghost" disabled={busy} onClick={() => setModal({ kind: 'reset-2fa', member: u, onDone: reload })}>Reset two-factor</button>}
          </div>}</td></tr>)}
        </tbody></table></div>
      </Panel>
      <Panel title="API keys" subtitle="For integrations and CI. Keys can be viewer, auditor or operator — never owner." action={<button className="btn small" onClick={() => setModal({ kind: 'apikey', onDone: r => { setSecret(r.key); reload(); } })}>Create key</button>}>
        <div className="table-scroll"><table><thead><tr><th>NAME</th><th>ROLE</th><th>PREFIX</th><th>CREATED</th><th>STATE</th><th></th></tr></thead><tbody>
          {keys.map(k => <tr key={k.id}><td>{k.name}</td><td>{k.role}</td><td><code>{k.prefix}…</code></td><td>{time(k.created_at)}</td><td>{k.revoked_at ? 'revoked' : 'active'}</td><td>{!k.revoked_at && <button className="btn small ghost" disabled={busy} onClick={async () => { if (await act(`api-keys/${k.id}/revoke`, {}, 'Key revoked.')) reload(); }}>Revoke</button>}</td></tr>)}
        </tbody></table>{!keys.length && <Empty>No API keys.</Empty>}</div>
      </Panel>
    </>}
  </>;
}

/** Two-factor sign-in with an authenticator app (time-based one-time codes). */
function TwoFactor({ user, busy, setModal, onChange }) {
  const [on, setOn] = useState(Boolean(user.twoFactor)), [setup, setSetup] = useState(null), [code, setCode] = useState(''), [err, setErr] = useState('');
  const [codes, setCodes] = useState(null), [left, setLeft] = useState(user.recoveryCodesLeft ?? 0);
  async function start() { setErr(''); try { setSetup(await api('auth/2fa/setup', { method: 'POST', body: {} })); } catch (e) { setErr(e.message); } }
  async function enable(e) { e.preventDefault(); setErr(''); try { const r = await api('auth/2fa/enable', { method: 'POST', body: { code } }); setOn(true); setSetup(null); setCode(''); setCodes(r.recoveryCodes); setLeft(r.recoveryCodes.length); onChange?.(); } catch (x) { setErr(x.message); } }
  if (on) return <div className="twofactor"><p className="policy-copy"><ShieldCheck size={13} /> <strong>Two-factor sign-in is on.</strong> Sign-in asks for a code from your authenticator app.</p>
    {codes ? <RecoveryCodes codes={codes} onDone={() => setCodes(null)} />
      : <p className="policy-copy">{left ? `${left} recovery code${left === 1 ? '' : 's'} left. Each signs you in once if you lose your phone.` : <strong>No recovery codes left. Create a new set so you cannot be locked out.</strong>}</p>}
    <div className="button-row tight">
      <button className="btn small ghost" disabled={busy} onClick={() => setModal({ kind: 'recovery-codes', onDone: r => { setCodes(r.recoveryCodes); setLeft(r.recoveryCodes.length); } })}>New recovery codes</button>
      <button className="btn small ghost" disabled={busy} onClick={() => setModal({ kind: 'twofactor-off', onDone: () => { setOn(false); setLeft(0); onChange?.(); } })}>Turn off two-factor</button>
    </div></div>;
  if (!setup) return <div className="twofactor"><p className="policy-copy">Two-factor sign-in is off. Owners should turn it on before the workspace handles real money.</p>{err && <div className="error" role="alert">{err}</div>}<button className="btn small" disabled={busy} onClick={start}>Turn on two-factor sign-in</button></div>;
  return <form className="twofactor" onSubmit={enable} aria-label="Two-factor setup">
    <p className="policy-copy">Add this key to an authenticator app (Google Authenticator, 1Password, Authy and similar), then enter the 6-digit code it shows.</p>
    <code className="secret" aria-label="Setup key">{setup.secret.match(/.{1,4}/g).join(' ')}</code>
    <small className="muted"><a href={setup.uri}>Open in an authenticator app on this device</a></small>
    {err && <div className="error" role="alert">{err}</div>}
    <label className="form-field">Code from the app<input value={code} onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" required pattern="\d{6}" /></label>
    <div className="button-row tight"><button className="btn small primary" type="submit">Turn on</button><button className="btn small ghost" type="button" onClick={() => { setSetup(null); setErr(''); }}>Cancel</button></div>
  </form>;
}

/** Recovery codes are shown once. Each signs in once in place of an authenticator code. */
function RecoveryCodes({ codes, onDone }) {
  const [copied, setCopied] = useState(false);
  async function copy() { try { await navigator.clipboard.writeText(codes.join('\n')); setCopied(true); } catch { setCopied(false); } }
  return <div className="recovery" role="region" aria-label="Recovery codes">
    <p className="policy-copy"><strong>Save these recovery codes now. They are shown once.</strong> Each one signs you in once if you lose your authenticator app. Keep them somewhere other than your phone.</p>
    <ol className="recovery-codes">{codes.map(c => <li key={c}><code>{c}</code></li>)}</ol>
    <div className="button-row tight"><button className="btn small" type="button" onClick={copy}>{copied ? 'Copied' : 'Copy codes'}</button><button className="btn small primary" type="button" onClick={onDone}>I saved them</button></div>
  </div>;
}

/** The person's own sign-ins, with a way to end the ones they do not recognise. */
function Sessions({ busy, act, setError }) {
  const [sessions, setSessions] = useState([]);
  const reload = () => api('auth/sessions').then(r => setSessions(r.sessions)).catch(e => setError(e.message));
  useEffect(reload, []);
  const others = sessions.filter(s => !s.current).length;
  return <Panel title="Where you're signed in" subtitle="Sessions last 12 hours. End any you do not recognise, then change your password." className="full-section"
    action={others > 0 && <button className="btn small" disabled={busy} onClick={async () => { if (await act('auth/sessions/end-others', {}, 'Other sessions signed out.', { keepState: true })) reload(); }}>Sign out other sessions</button>}>
    <div className="table-scroll"><table aria-label="Your sessions"><thead><tr><th>DEVICE</th><th>ADDRESS</th><th>SIGNED IN</th><th>LAST ACTIVE</th><th></th></tr></thead><tbody>
      {sessions.map(s => <tr key={s.id}><td className="wrap">{describeAgent(s.userAgent)}{s.current && <> <Badge kind="approved">this device</Badge></>}</td><td>{s.ip || '—'}</td><td>{time(s.createdAt)}</td><td>{s.lastSeenAt ? time(s.lastSeenAt) : '—'}</td>
        <td>{!s.current && <button className="btn small ghost" disabled={busy} onClick={async () => { if (await act(`auth/sessions/${s.id}/end`, {}, 'Session signed out.', { keepState: true })) reload(); }}>Sign out</button>}</td></tr>)}
    </tbody></table>{!sessions.length && <Empty>No active sessions.</Empty>}</div>
  </Panel>;
}
function describeAgent(ua) {
  if (!ua) return 'Unknown device';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : null;
  const os = /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : null;
  return browser || os ? [browser, os].filter(Boolean).join(' on ') : ua.slice(0, 60);
}

// ---------------------------------------------------------------- modals
export function renderModal(modal, { state, modalProps, submitModal, act, setModal }) {
  const a = modal.agent;
  const close = () => setModal(null);
  switch (modal.kind) {
    case 'allocate': return <FormModal {...modalProps} title={`Allocate to ${a.name}`} description="Moves treasury cash to the agent. The reserve floor still applies." submitLabel="Allocate" fields={[{ name: 'amount', label: 'Amount (USD)', type: 'number', money: true, min: '0.01', step: '0.01', defaultValue: '500' }]} onSubmit={b => submitModal(`agents/${a.id}/allocate`, b, 'Capital allocated.')} />;
    case 'withdraw': return <FormModal {...modalProps} title={`Withdraw from ${a.name}`} description="Returns unreserved agent cash to the treasury." submitLabel="Withdraw" fields={[{ name: 'amount', label: 'Amount (USD)', type: 'number', money: true, min: '0.01', step: '0.01', defaultValue: '100' }]} onSubmit={b => submitModal(`agents/${a.id}/withdraw`, b, 'Capital withdrawn.')} />;
    case 'grant': return <FormModal {...modalProps} title={`Grant T${a.tier + 1} to ${a.name}`} description={`You are signing a permission grant bound to v${a.version} and policy ${state.policy.version}. It raises the per-task cost cap to ${usd(state.tierTaskCap[a.tier + 1])}, expires automatically, and is revoked if the behavior version changes or evidence deteriorates.`} submitLabel="Sign grant" fields={[{ name: 'expiresInDays', label: 'Expires in (days)', type: 'number', min: '1', max: '90', defaultValue: '30' }]} onSubmit={b => submitModal(`agents/${a.id}/grants`, { ...b, toTier: a.tier + 1 }, 'Grant issued.')} />;
    case 'propose': return <FormModal {...modalProps} title="New improvement proposal" description="Describe a candidate behavior change. It must pass held-out evaluation before it can be deployed as a canary." submitLabel="Create proposal" fields={[
      { name: 'agentId', label: 'Agent', type: 'select', options: state.agents.map(x => ({ value: x.id, label: x.name })) },
      { name: 'title', label: 'Title', maxLength: 80, placeholder: 'e.g. Cache retrieval results' },
      { name: 'description', label: 'Description', required: false, maxLength: 300 },
      { name: 'priceFactor', label: 'Price factor (×)', type: 'number', float: true, min: '0.5', max: '2', step: '0.01', defaultValue: '1' },
      { name: 'costFactor', label: 'Compute cost factor (×)', type: 'number', float: true, min: '0.5', max: '2', step: '0.01', defaultValue: '0.9' },
      { name: 'qualityDelta', label: 'Quality delta (−0.1 to 0.1)', type: 'number', float: true, min: '-0.1', max: '0.1', step: '0.01', defaultValue: '0.02' },
    ]} onSubmit={b => submitModal('proposals', b, 'Proposal created.')} />;
    case 'fund': return <FormModal {...modalProps} title="Inject capital" description="Owner financing increases treasury cash and equity. It is not revenue and does not count as autonomy evidence." submitLabel="Inject" fields={[{ name: 'amount', label: 'Amount (USD)', type: 'number', money: true, min: '0.01', step: '0.01', defaultValue: '10000' }, { name: 'memo', label: 'Memo', required: false, maxLength: 120 }]} onSubmit={b => submitModal('treasury/fund', b, 'Capital injected.')} />;
    case 'adjust': return <FormModal {...modalProps} title="Manual adjustment" description="Posts a correcting entry between an agent and the adjustments equity account. Reversible; never edits history." submitLabel="Post adjustment" fields={[{ name: 'agentId', label: 'Agent', type: 'select', options: state.agents.map(x => ({ value: x.id, label: x.name })) }, { name: 'amount', label: 'Amount (USD, negative to debit agent)', type: 'number', money: true, step: '0.01', defaultValue: '-5' }, { name: 'memo', label: 'Memo', maxLength: 160 }]} onSubmit={b => submitModal(`agents/${b.agentId}/adjust`, b, 'Adjustment posted.')} />;
    case 'contract': return <FormModal {...modalProps} title="New subcontract" description="Locks escrow from the parent's cash. Acceptance releases it to the child as an internal transfer; dispute or deadline returns it." submitLabel="Open contract" fields={[{ name: 'parentId', label: 'Parent (hiring) agent', type: 'select', options: state.agents.map(x => ({ value: x.id, label: x.name })) }, { name: 'childId', label: 'Child (subcontractor)', type: 'select', defaultValue: state.agents[1]?.id, options: state.agents.map(x => ({ value: x.id, label: x.name })) }, { name: 'amount', label: 'Escrow (USD)', type: 'number', money: true, min: '0.01', step: '0.01', defaultValue: '250' }, { name: 'deliverable', label: 'Deliverable', maxLength: 160 }, { name: 'deadlineCycles', label: 'Deadline (cycles)', type: 'number', min: '1', max: '200', defaultValue: '8' }]} onSubmit={b => submitModal('contracts', b, 'Subcontract opened.')} />;
    case 'policy': return <FormModal {...modalProps} title="Spending policy" description="Protect treasury capital and cap daily operating expenses across your fleet. All amounts are simulated USD." submitLabel="Save policy" fields={[
      { name: 'reserveFloor', label: 'Reserve floor (USD)', type: 'number', money: true, min: '0', step: '0.01', defaultValue: state.settings.reserveFloor / 100 },
      { name: 'dailySpendLimit', label: 'Workspace daily limit (USD)', type: 'number', money: true, min: '0.01', step: '0.01', defaultValue: state.settings.dailySpendLimit / 100 },
      { name: 'maxUnknownExposure', label: 'Max unknown exposure per agent (USD)', type: 'number', money: true, min: '0', step: '0.01', defaultValue: state.settings.maxUnknownExposure / 100 },
      { name: 'cyclesPerDay', label: 'Cycles per simulated day', type: 'number', min: '1', max: '48', defaultValue: state.sim.cyclesPerDay },
      { name: 'autopilotIntervalSec', label: 'Autopilot interval (seconds)', type: 'number', min: '5', max: '3600', defaultValue: state.settings.autopilotIntervalSec },
    ]} onSubmit={b => submitModal('settings', b, 'Spending policy updated.')} />;
    case 'user': return <FormModal {...modalProps} title="Invite user" description="Creates an account with a one-time temporary password you share securely." submitLabel="Create user" fields={[{ name: 'email', label: 'Email', type: 'email' }, { name: 'name', label: 'Name', required: false }, { name: 'role', label: 'Role', type: 'select', defaultValue: 'operator', options: ['viewer', 'auditor', 'operator', 'owner'] }]} onSubmit={async b => { const r = await act('users', b, 'User created.', { keepState: true }); if (r) { close(); modal.onDone(r); } }} />;
    case 'apikey': return <FormModal {...modalProps} title="Create API key" description="Use as 'Authorization: Bearer <key>'. The full key is shown once." submitLabel="Create key" fields={[{ name: 'name', label: 'Name', maxLength: 60, placeholder: 'e.g. ci-pipeline' }, { name: 'role', label: 'Role', type: 'select', defaultValue: 'operator', options: ['viewer', 'auditor', 'operator'] }]} onSubmit={async b => { const r = await act('api-keys', b, 'API key created.', { keepState: true }); if (r) { close(); modal.onDone(r); } }} />;
    case 'twofactor-off': return <FormModal {...modalProps} title="Turn off two-factor sign-in" description="Sign-in will need only your password. Confirm with your password and a current code." submitLabel="Turn off" fields={[{ name: 'password', label: 'Current password', type: 'password', autoComplete: 'current-password' }, { name: 'code', label: 'Code from your authenticator app', autoComplete: 'one-time-code' }]} onSubmit={async b => { if (await act('auth/2fa/disable', b, 'Two-factor sign-in turned off.', { keepState: true })) { close(); modal.onDone(); } }} />;
    case 'recovery-codes': return <FormModal {...modalProps} title="New recovery codes" description="Creates ten new codes and stops the old ones working. Confirm with your password." submitLabel="Create codes" fields={[{ name: 'password', label: 'Current password', type: 'password', autoComplete: 'current-password' }]} onSubmit={async b => { const r = await act('auth/2fa/recovery-codes', b, 'New recovery codes created.', { keepState: true }); if (r) { close(); modal.onDone(r); } }} />;
    case 'reset-password': return <FormModal {...modalProps} title={`Reset password for ${modal.member.email}`} description="Issues a temporary password you share securely, and signs them out everywhere. Their old password stops working. This is recorded in the audit trail." submitLabel="Reset password" fields={[]} onSubmit={async () => { const r = await act(`users/${modal.member.id}/reset-password`, {}, 'Temporary password issued.', { keepState: true }); if (r) { close(); modal.onDone(r); } }} />;
    case 'reset-2fa': return <FormModal {...modalProps} title={`Reset two-factor for ${modal.member.email}`} description="Use this only when they have lost their authenticator app and their recovery codes. It removes two-factor sign-in and signs them out everywhere; they should turn it on again straight away. This is recorded in the audit trail." submitLabel="Reset two-factor" fields={[]} onSubmit={async () => { if (await act(`users/${modal.member.id}/reset-2fa`, {}, 'Two-factor sign-in removed.', { keepState: true })) { close(); modal.onDone(); } }} />;
    case 'password': return <FormModal {...modalProps} title="Change password" description="All your sessions end after a password change." submitLabel="Change password" fields={[{ name: 'current', label: 'Current password', type: 'password', autoComplete: 'current-password' }, { name: 'next', label: 'New password (10+ characters)', type: 'password', autoComplete: 'new-password' }]} onSubmit={async b => { if (await act('auth/password', b, 'Password changed. Sign in again.', { keepState: true })) window.location.reload(); }} />;
    default: return null;
  }
}
