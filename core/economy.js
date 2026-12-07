export const SCENARIOS = Object.freeze({
  normal: { revenueNum: 1, revenueDen: 1, expenseMultiplier: 1 },
  downturn: { revenueNum: 1, revenueDen: 5, expenseMultiplier: 2 },
});
export const LOSS_STREAK_LIMIT = 3;
export class DomainError extends Error { constructor(message, status = 400) { super(message); this.status = status; } }
// Domain logic receives deterministic clock and identifier sources from its caller.
export function createEconomy({ now, id }) {
  if (typeof now !== 'function' || typeof id !== 'function') throw new TypeError('Clock and identifier functions are required.');
function money(value, label, minimum = 0) {
  if (!Number.isSafeInteger(value) || value < minimum || value > 1_000_000_000_000) throw new DomainError(`${label} must be an integer number of cents between ${minimum} and 1000000000000.`);
  return value;
}
function event(state, type, message) { state.events.unshift({ id: id(), type, message, createdAt: now() }); }
function ledger(state, agent, type, amount, description) { state.ledger.unshift({ id: id(), agentId: agent.id, agentName: agent.name, type, amount, description, createdAt: now() }); }
function seedState() {
  const seeds = [
    ['agent-atlas', 'Atlas', 'Market research', 3_200_000, 684_000, 148_000, 98, 184],
    ['agent-nova', 'Nova', 'Content studio', 2_400_000, 428_000, 172_000, 96, 126],
    ['agent-sentinel', 'Sentinel', 'Code intelligence', 1_800_000, 196_000, 225_000, 99, 92],
  ];
  const state = { mode: 'simulation', frozen: false, tick: 0, day: now().slice(0,10), treasury: { balance: 12_500_000, initialBalance: 19_900_000 }, settings: { reserveFloor: 5_000_000, dailySpendLimit: 120_000 }, agents: [], ledger: [], proposals: [], events: [] };
  for (const [agentId,name,strategy,budget,revenue,costs,successRate,tasksCompleted] of seeds) {
    const agent = { id: agentId, name, strategy, budget, revenue, costs, balance: budget + revenue - costs, dailyLimit: 40_000, spentToday: 0, status: 'active', autonomy: 1, successRate, tasksCompleted, version: 1, lossStreak: 0 };
    state.agents.push(agent);
    ledger(state,agent,'allocation',-budget,'Initial simulated treasury allocation');
    ledger(state,agent,'expense',-costs,'Seed history: compute and operating costs');
    ledger(state,agent,'revenue',revenue,'Seed history: delivered services');
  }
  state.proposals.push({ id:'proposal-atlas', agentId:'agent-atlas', agentName:'Atlas', title:'Batch research requests', description:'Evaluate a simulated batched research workflow. Approval enables a fixed 10% revenue uplift in the sandbox; no code is rewritten or deployed.', expectedImpact:'+10% simulated revenue per cycle', risk:'low', status:'pending', createdAt:now() }, { id:'proposal-nova', agentId:'agent-nova', agentName:'Nova', title:'Introduce an editorial review step', description:'Evaluate a simulated revision loop for content tasks. Approval enables a fixed 10% revenue uplift in the sandbox; no external messages are sent.', expectedImpact:'+10% simulated revenue per cycle', risk:'medium', status:'pending', createdAt:now() });
  event(state,'system','Sandbox initialized. All funds, workloads, and performance are simulated.');
  return state;
}
function totalBalance(s) { return s.treasury.balance + s.agents.reduce((n,a)=>n+a.balance,0); }
function rollDay(s) { const day = now().slice(0,10); if (s.day !== day) { s.day = day; for (const a of s.agents) a.spentToday = 0; } }
function present(state) {
  const s = structuredClone(state); rollDay(s);
  const totalRevenue=s.agents.reduce((n,a)=>n+a.revenue,0), totalCosts=s.agents.reduce((n,a)=>n+a.costs,0);
  s.summary = { totalBalance:totalBalance(s), totalRevenue, totalCosts, netProfit:totalRevenue-totalCosts, frozen:Boolean(s.frozen),activeAgents:s.agents.filter(a=>a.status==='active').length,totalAgents:s.agents.length,runwayDays:Math.floor(Math.max(0,totalBalance(s)-s.settings.reserveFloor)/s.settings.dailySpendLimit) };
  return s;
}
function mutate(original, action, payload = {}) {
  const s = structuredClone(original); rollDay(s);
  if (action === 'create') {
    if (s.frozen) throw new DomainError('Operator freeze is active; unfreeze before allocating capital.', 409);
    const name = typeof payload.name === 'string' ? payload.name.trim() : '';
    const strategy = typeof payload.strategy === 'string' ? payload.strategy.trim() : '';
    if (!name || name.length > 60) throw new DomainError('Agent name must contain 1–60 characters.');
    if (!strategy || strategy.length > 160) throw new DomainError('Strategy must contain 1–160 characters.');
    if (s.agents.some(a=>a.name.toLowerCase()===name.toLowerCase())) throw new DomainError('An agent with that name already exists.');
    const budget=money(payload.budget,'Budget',1), dailyLimit=money(payload.dailyLimit,'Daily limit',1);
    if (dailyLimit > budget) throw new DomainError('Daily limit cannot exceed the agent budget.');
    if (budget > s.treasury.balance) throw new DomainError('Insufficient unallocated treasury balance.');
    if (s.treasury.balance-budget < s.settings.reserveFloor) throw new DomainError('Allocation would breach the treasury reserve floor.');
    const agent={id:id(),name,strategy,budget,dailyLimit,balance:budget,spentToday:0,revenue:0,costs:0,status:'active',autonomy:1,successRate:100,tasksCompleted:0,version:1,lossStreak:0};
    s.treasury.balance-=budget; s.agents.push(agent); ledger(s,agent,'allocation',-budget,'Simulated treasury allocation'); event(s,'agent',`${name} created with a capped sandbox budget.`);
  } else if (action === 'pause' || action === 'resume') {
    const a=s.agents.find(a=>a.id===payload.id); if (!a) throw new DomainError('Agent not found.',404);
    const status=action==='pause'?'paused':'active'; if(a.status===status) throw new DomainError(`Agent is already ${status}.`,409);
    a.status=status; event(s,'agent',`${a.name} ${status==='active'?'resumed':'paused'} by operator.`);
  } else if(action==='freeze'||action==='unfreeze') {
    const target = action==='freeze';
    if (Boolean(s.frozen)===target) throw new DomainError(`Operations are already ${target?'frozen':'running'}.`,409);
    s.frozen=target; if(target) s.frozenAt=now(); else delete s.frozenAt;
    event(s,'policy',target?'Operator emergency stop: all new simulated spending and allocations are halted.':'Operator lifted the emergency stop; simulated operations may resume.');
  } else if(action==='simulate') {
    if (s.frozen) throw new DomainError('Operator freeze is active; unfreeze before running a simulation cycle.', 409);
    const scenarioName = payload.scenario === undefined ? 'normal' : payload.scenario;
    const scenario = Object.hasOwn(SCENARIOS, scenarioName) ? SCENARIOS[scenarioName] : null;
    if (!scenario) throw new DomainError(`Scenario must be one of: ${Object.keys(SCENARIOS).join(', ')}.`);
    s.tick++;
    for(const [index,a] of s.agents.entries()) {
      if(a.status!=='active') continue;
      const expense=(1800+(index%3)*700)*scenario.expenseMultiplier;
      const spent=s.agents.reduce((n,a)=>n+a.spentToday,0);
      let reason='';
      if(a.balance<expense) reason='insufficient agent balance';
      else if(a.spentToday+expense>a.dailyLimit) reason='agent daily spending limit';
      else if(spent+expense>s.settings.dailySpendLimit) reason='workspace daily spending limit';
      else if(totalBalance(s)-expense<s.settings.reserveFloor) reason='reserve floor';
      if(reason) { event(s,'policy',`${a.name}: cycle blocked by ${reason}.`); continue; }
      const revenue=Math.round((3300+(index%3)*900)*(1+(a.version-1)*0.1)*scenario.revenueNum/scenario.revenueDen);
      a.balance-=expense; a.costs+=expense; a.spentToday+=expense;
      ledger(s,a,'expense',-expense,`Cycle ${s.tick}: simulated compute and tools`);
      a.balance+=revenue; a.revenue+=revenue; a.tasksCompleted++;
      ledger(s,a,'revenue',revenue,`Cycle ${s.tick}: simulated service delivery`);
      event(s,'execution',`${a.name} completed sandbox cycle ${s.tick}${scenarioName==='normal'?'':` (${scenarioName})`}.`);
      a.lossStreak = revenue < expense ? (a.lossStreak || 0) + 1 : 0;
      if (a.lossStreak >= LOSS_STREAK_LIMIT) {
        a.status='paused'; a.autonomy=Math.max(0,a.autonomy-1); a.lossStreak=0;
        event(s,'policy',`${a.name}: paused automatically after ${LOSS_STREAK_LIMIT} consecutive loss-making cycles; autonomy lowered to ${a.autonomy}. Operator review required to resume.`);
      }
    }
  } else if(action==='approve'||action==='reject') {
    const p=s.proposals.find(p=>p.id===payload.id); if(!p) throw new DomainError('Proposal not found.',404);
    if(p.status!=='pending') throw new DomainError('Proposal has already been reviewed.',409);
    p.status=action==='approve'?'approved':'rejected'; p.reviewedAt=now();
    if(action==='approve') { const a=s.agents.find(a=>a.id===p.agentId); a.version++; a.autonomy=2; }
    event(s,'governance',`${p.agentName}: "${p.title}" ${p.status} by operator.`);
  } else if(action==='settings') {
    const reserveFloor=money(payload.reserveFloor,'Reserve floor'), dailySpendLimit=money(payload.dailySpendLimit,'Workspace daily limit',1);
    if(reserveFloor>s.treasury.balance) throw new DomainError('Reserve floor cannot exceed unallocated treasury balance.');
    s.settings={reserveFloor,dailySpendLimit}; event(s,'policy','Workspace reserve floor and daily spending limit updated by operator.');
  } else throw new DomainError('Unknown action.',404);
  return s;
}

return { seedState, present, mutate };
}
