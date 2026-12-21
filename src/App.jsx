import React, { useEffect, useState } from 'react';
import { LoaderCircle, Zap, ShieldCheck } from 'lucide-react';
import { api } from './api.js';
import Workspace from './Workspace.jsx';

export default function App() {
  const [auth, setAuth] = useState(null), [error, setError] = useState('');
  async function refresh() { setError(''); try { setAuth(await api('auth/status')); } catch (e) { setError(e.message); } }
  useEffect(() => { refresh(); }, []);
  if (!auth) return <div className="loading"><div className="loading-inner">{error ? <><p role="alert">{error}</p><button className="btn" onClick={refresh}>Retry</button></> : <><LoaderCircle className="spin" /> Opening Autonomix</>}</div></div>;
  if (!auth.user) return <AuthScreen auth={auth} onDone={refresh} />;
  return <Workspace user={auth.user} org={auth.org} onSignOut={async () => { await api('auth/logout', { method: 'POST', body: {} }); refresh(); }} />;
}

function AuthScreen({ auth, onDone }) {
  const [mode, setMode] = useState(auth.needsSetup ? 'setup' : 'login'), [busy, setBusy] = useState(false), [error, setError] = useState('');
  async function submit(e) {
    e.preventDefault(); setBusy(true); setError('');
    const body = Object.fromEntries(new FormData(e.currentTarget));
    try { await api(mode === 'setup' ? 'auth/setup' : mode === 'register' ? 'auth/register' : 'auth/login', { method: 'POST', body }); onDone(); }
    catch (err) { setError(err.message); } finally { setBusy(false); }
  }
  const heading = mode === 'setup' ? 'Create the owner account' : mode === 'register' ? 'Create an organization' : 'Sign in';
  return <main className="auth">
    <section className="auth-card" aria-labelledby="auth-title">
      <div className="brand"><span className="brandmark"><Zap size={26} fill="currentColor" /></span><span className="brand-name">autonomix<span style={{ color: '#c9ef8a' }}>.</span></span></div>
      <h1 id="auth-title">{heading}</h1>
      <p className="muted">{mode === 'setup' ? 'First run: this account becomes the organization owner. Owners control capital, policy and autonomy grants.' : 'The economic control plane for accountable agents.'}</p>
      {error && <div className="error" role="alert">{error}</div>}
      <form onSubmit={submit}>
        {mode !== 'login' && <label className="form-field">Organization name<input name="orgName" required maxLength={80} placeholder="Acme Operations" /></label>}
        {mode !== 'login' && <label className="form-field">Your name<input name="name" maxLength={80} autoComplete="name" /></label>}
        <label className="form-field">Email<input name="email" type="email" required autoComplete="email" /></label>
        <label className="form-field">Password<input name="password" type="password" required minLength={mode === 'login' ? 1 : 10} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} /></label>
        <button className="btn primary wide" disabled={busy} type="submit">{busy ? 'Working…' : mode === 'setup' ? 'Create owner and workspace' : mode === 'register' ? 'Create organization' : 'Sign in'}</button>
      </form>
      {!auth.needsSetup && auth.allowSignup && <button className="text-btn center" onClick={() => setMode(mode === 'login' ? 'register' : 'login')}>{mode === 'login' ? 'New organization? Create one' : 'Have an account? Sign in'}</button>}
      <p className="auth-foot"><ShieldCheck size={12} /> Simulation environment · no live funds are connected</p>
    </section>
  </main>;
}
