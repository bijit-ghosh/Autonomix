import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Activity, Bot, ChevronRight, FileSearch, FlaskConical, Gauge, LayoutDashboard, LogOut, OctagonX, Play, Plus, ScrollText, Settings2, ShieldCheck, Wallet, Workflow, Zap } from 'lucide-react';
import { api, can } from './api.js';
import { FormModal } from './ui.jsx';
import * as V from './views.jsx';
import { Pilot, renderPilotModal } from './pilot.jsx';

const SECTIONS = [
  ['Overview', LayoutDashboard, 'Your agents. Their economy.'],
  ['Agents', Bot, 'An accountable workforce.'],
  ['Operations', Workflow, 'Every effect, reserved and reconciled.'],
  ['Research pilot', FileSearch, 'One paid workflow, fully accounted for.'],
  ['Treasury', Wallet, 'Capital with a purpose.'],
  ['Improvement lab', FlaskConical, 'Better, with evidence.'],
  ['Autonomy', ShieldCheck, 'Permissions are earned, not assumed.'],
  ['Benchmarks', Gauge, 'Stress before you scale.'],
  ['Audit', ScrollText, 'Every action, accounted for.'],
  ['Settings', Settings2, 'Policy, people and access.'],
];

export default function Workspace({ user, org, onSignOut }) {
  const [state, setState] = useState(null), [view, setView] = useState('Overview'), [error, setError] = useState(''), [busy, setBusy] = useState(false), [modal, setModal] = useState(null), [toast, setToast] = useState('');
  const toastTimer = useRef();
  const load = useCallback(async () => { try { setState(await api('state')); setError(''); } catch (e) { if (e.status === 401) onSignOut(); else setError(e.message); } }, [onSignOut]);
  useEffect(() => { load(); return () => clearTimeout(toastTimer.current); }, [load]);
  useEffect(() => { if (!state?.settings.autopilotEnabled) return; const t = setInterval(load, 5000); return () => clearInterval(t); }, [state?.settings.autopilotEnabled, load]);

  const notify = message => { setToast(message); clearTimeout(toastTimer.current); toastTimer.current = setTimeout(() => setToast(''), 4000); };
  /** Runs a mutation; returns the response (or null on error). */
  const act = useCallback(async (path, body = {}, message = 'Workspace updated.', { method = 'POST', keepState = false } = {}) => {
    setBusy(true); setError('');
    try {
      const data = await api(path, { method, body });
      if (!keepState && data && data.summary) setState(data);
      if (message) notify(message);
      return data ?? true;
    } catch (e) {
      setError(e.details?.report ? `${e.message}` : e.message);
      return null;
    } finally { setBusy(false); }
  }, []);

  if (!state) return <div className="loading"><div className="loading-inner">{error ? <><p role="alert">{error}</p><button className="btn" onClick={load}>Retry</button></> : 'Opening your workspace…'}</div></div>;
  const pending = state.proposals.filter(p => p.status === 'pending').length;
  const waiting = (state.jobs || []).filter(j => j.status === 'in_review' || j.status === 'delivered').length + (state.inquiries || []).filter(q => q.status === 'new').length;
  const ctx = { state, user, busy, act, setModal, setView, view, notify, load, setError };
  const [, , title] = SECTIONS.find(([name]) => name === view);
  const Page = { Overview: V.Overview, Agents: V.AgentsPage, Operations: V.Operations, 'Research pilot': Pilot, Treasury: V.Treasury, 'Improvement lab': V.Lab, Autonomy: V.Autonomy, Benchmarks: V.Benchmarks, Audit: V.Audit, Settings: V.Settings }[view];
  const modalProps = { busy, error, onClose: () => { setModal(null); setError(''); } };
  const submitModal = async (path, body, message) => { if (await act(path, body, message)) setModal(null); };

  return <div className="app">
    <aside className="sidebar">
      <div className="brand"><span className="brandmark"><Zap size={27} fill="currentColor" /></span><span className="brand-name">autonomix<span style={{ color: '#c9ef8a' }}>.</span></span></div>
      <div className="workspace"><span>{(org?.name || 'AX').slice(0, 2).toUpperCase()}</span><div><strong>{org?.name || state.workspace.name}</strong><small>{user.role} · simulation</small></div></div>
      <div className="nav-label">CONTROL PLANE</div>
      <nav className="nav" aria-label="Main navigation">{SECTIONS.map(([name, Icon]) => <button key={name} className={view === name ? 'active' : ''} onClick={() => { setView(name); setError(''); }} aria-label={name} aria-current={view === name ? 'page' : undefined}><Icon size={17} /><span>{name}</span>{name === 'Improvement lab' && pending > 0 && <span className="nav-count">{pending}</span>}{name === 'Research pilot' && waiting > 0 && <span className="nav-count">{waiting}</span>}</button>)}</nav>
      <div className="side-bottom">
        <div className="engine-status"><i className={`dot ${state.frozen.active ? 'red' : ''}`} />{state.frozen.active ? 'Workspace frozen' : state.settings.autopilotEnabled ? 'Autopilot running' : 'Economic engine online'}<p>Cycle {state.tick} · day {state.day}</p></div>
        <div className="profile"><span className="avatar">{(user.name || user.email || 'U').slice(0, 2).toUpperCase()}</span><div>{user.name || user.email}<small>{user.email}</small></div><button className="icon-btn" aria-label="Sign out" onClick={onSignOut}><LogOut size={14} /></button></div>
      </div>
    </aside>
    <main className="main">
      <header className="topbar"><div className="breadcrumb">Workspace <ChevronRight size={12} /><strong>{view}</strong></div><div className="top-right">{state.frozen.active ? <span className="environment danger"><i className="dot red" />Frozen</span> : <span className="environment"><i className="dot" />Simulation environment</span>}<span>USD</span></div></header>
      <div className="content">
        <div className="heading"><div><div className="eyebrow">AUTONOMOUS OPERATIONS / {view}</div><h1>{title}</h1><p>An economic control plane for agents built to sustain themselves.</p></div>
          <div className="button-row">
            {can(user, 'operator') && <button className="btn ghost" disabled={busy || state.frozen.active} onClick={() => act('simulate', {}, 'Cycle completed. Review Operations for outcomes and policy blocks.')}><Play size={13} />Run cycle</button>}
            {can(user, 'operator') && <button className="btn ghost" disabled={busy || state.frozen.active} onClick={() => act('simulate', { scenario: 'downturn' }, 'Downturn cycle completed. Loss-making agents may have been paused.')}><FlaskConical size={13} />Run downturn</button>}
            {can(user, 'owner') && <button className="btn primary" onClick={() => { setError(''); setModal({ kind: 'agent' }); }}><Plus size={14} />Create agent</button>}
            {can(user, 'operator') && !state.frozen.active && <button className="btn danger" disabled={busy} onClick={() => { setError(''); setModal({ kind: 'freeze' }); }}><OctagonX size={13} />Emergency stop</button>}
          </div>
        </div>
        {state.frozen.active
          ? <div className="notice danger" role="status"><OctagonX size={15} /><span><strong>Workspace frozen</strong> by {state.frozen.by}: {state.frozen.reason}. New work is blocked; reconciliation continues.</span>{can(user, 'owner') && <button className="btn small" onClick={() => setModal({ kind: 'unfreeze' })}>Release freeze</button>}</div>
          : <div className="notice"><FlaskConical size={15} /><span><strong>Sandbox mode.</strong> Funds, workloads, and performance are simulated. No live assets are connected.</span><span className="notice-tag">SAFE TO EXPLORE</span></div>}
        {error && !modal && <div className="error" role="alert">{error}<button className="icon-btn" aria-label="Dismiss error" onClick={() => setError('')}>×</button></div>}
        <Page {...ctx} />
        <footer className="footer"><span><ShieldCheck size={11} />Policy-enforced economics · Simulation only · Ledger {state.summary.ledgerBalanced ? 'balanced' : 'OUT OF BALANCE'}</span><span>Autonomix / v1.4</span></footer>
      </div>
    </main>
    {toast && <div className="toast" role="status">{toast}</div>}
    {modal?.kind === 'agent' && <FormModal {...modalProps} title="Create an agent" description="Allocate a simulated budget and define the work. New agents start at Tier 0; spending controls apply from the first cycle." submitLabel="Create agent" fields={[
      { name: 'name', label: 'Agent name', maxLength: 60, placeholder: 'e.g. Orion' },
      { name: 'strategy', label: 'Strategy', type: 'select', options: ['Market research', 'Content studio', 'Code intelligence', 'Data analysis'] },
      { name: 'budget', label: 'Initial budget (USD)', type: 'number', money: true, min: '0.01', step: '0.01', defaultValue: '1000' },
      { name: 'dailyLimit', label: 'Daily limit (USD)', type: 'number', money: true, min: '0.01', step: '0.01', defaultValue: '100' },
    ]} onSubmit={body => submitModal('agents', body, 'Agent created with a capped sandbox budget.')} />}
    {modal?.kind === 'freeze' && <FormModal {...modalProps} title="Emergency stop" description="Freezing blocks every new intent immediately, including queued ones at dispatch. Reconciliation of in-flight outcomes continues. Only an owner can release the freeze." submitLabel="Freeze workspace" fields={[{ name: 'reason', label: 'Reason', maxLength: 200, placeholder: 'e.g. Suspected provider incident' }]} onSubmit={body => submitModal('freeze', body, 'Workspace frozen.')} />}
    {modal?.kind === 'unfreeze' && <FormModal {...modalProps} title="Release freeze" description="Confirm the incident is resolved and in-flight outcomes are reconciled. The reason is recorded in the audit chain." submitLabel="Release freeze" fields={[{ name: 'reason', label: 'Recovery reason', maxLength: 200 }]} onSubmit={body => submitModal('unfreeze', body, 'Freeze released.')} />}
    {modal && (modal.kind.startsWith('job-') || modal.kind.startsWith('retainer-') || modal.kind.startsWith('message-') || modal.kind.startsWith('inquiry-') || modal.kind === 'pilot-policy' ? renderPilotModal(modal, { ...ctx, modalProps, submitModal }) : V.renderModal(modal, { ...ctx, modalProps, submitModal }))}
  </div>;
}
