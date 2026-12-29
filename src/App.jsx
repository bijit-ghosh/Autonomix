import { useEffect, useState } from 'react';
import { LoaderCircle, Zap, ShieldCheck } from 'lucide-react';
import { api } from './api.js';
import Workspace from './Workspace.jsx';
import Portal from './portal.jsx';
import Order from './order.jsx';

export default function App() {
  // Customer links are public pages for one job; they never load the operator console.
  const portal = window.location.pathname.match(/^\/portal\/([A-Za-z0-9._-]+)$/);
  if (portal) return <Portal token={portal[1]} />;
  const order = window.location.pathname.match(/^\/order\/([A-Za-z0-9._-]+)$/);
  if (order) return <Order link={order[1]} />;
  if (window.location.pathname === '/reset') return <ResetPassword />;
  return <Console />;
}

function Console() {
  const [auth, setAuth] = useState(null), [error, setError] = useState('');
  async function refresh() { setError(''); try { setAuth(await api('auth/status')); } catch (e) { setError(e.message); } }
  useEffect(() => { refresh(); }, []);
  if (!auth) return <div className="loading"><div className="loading-inner">{error ? <><p role="alert">{error}</p><button className="btn" onClick={refresh}>Retry</button></> : <><LoaderCircle className="spin" /> Opening Autonomix</>}</div></div>;
  if (!auth.user) return <AuthScreen auth={auth} onDone={refresh} />;
  return <Workspace user={auth.user} org={auth.org} onSignOut={async () => { await api('auth/logout', { method: 'POST', body: {} }); refresh(); }} />;
}

function AuthScreen({ auth, onDone }) {
  const [mode, setMode] = useState(auth.needsSetup ? 'setup' : 'login'), [busy, setBusy] = useState(false), [error, setError] = useState(''), [needsCode, setNeedsCode] = useState(false);
  async function submit(e) {
    e.preventDefault(); setBusy(true); setError('');
    const body = Object.fromEntries(new FormData(e.currentTarget));
    try { await api(mode === 'setup' ? 'auth/setup' : mode === 'register' ? 'auth/register' : 'auth/login', { method: 'POST', body }); onDone(); }
    catch (err) { if (err.data?.needsCode) setNeedsCode(true); setError(err.message); } finally { setBusy(false); }
  }
  const [sent, setSent] = useState('');
  async function forgot(e) {
    e.preventDefault(); setBusy(true); setError(''); setSent('');
    try { const r = await api('auth/forgot', { method: 'POST', body: Object.fromEntries(new FormData(e.currentTarget)) }); setSent(r.message); }
    catch (err) { setError(err.message); } finally { setBusy(false); }
  }
  if (mode === 'forgot') return <AuthCard title="Reset your password" lead="Enter your email. If it belongs to an account, we'll send a link to choose a new password.">
    {error && <div className="error" role="alert">{error}</div>}
    {sent ? <p className="notice" role="status">{sent}</p> : <form onSubmit={forgot}>
      <label className="form-field">Email<input name="email" type="email" required autoComplete="email" autoFocus /></label>
      <button className="btn primary wide" disabled={busy} type="submit">{busy ? 'Working…' : 'Send reset link'}</button>
    </form>}
    <button className="text-btn center" onClick={() => { setMode('login'); setError(''); setSent(''); }}>Back to sign in</button>
  </AuthCard>;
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
        {mode === 'login' && needsCode && <label className="form-field">Authentication code<input name="code" required maxLength={24} autoComplete="one-time-code" autoFocus aria-describedby="code-help" /><small id="code-help" className="muted">The 6-digit code from your authenticator app, or one of your recovery codes.</small></label>}
        <button className="btn primary wide" disabled={busy} type="submit">{busy ? 'Working…' : mode === 'setup' ? 'Create owner and workspace' : mode === 'register' ? 'Create organization' : 'Sign in'}</button>
      </form>
      {mode === 'login' && auth.passwordResetByEmail && <button className="text-btn center" onClick={() => { setMode('forgot'); setError(''); }}>Forgot your password?</button>}
      {!auth.needsSetup && auth.allowSignup && <button className="text-btn center" onClick={() => setMode(mode === 'login' ? 'register' : 'login')}>{mode === 'login' ? 'New organization? Create one' : 'Have an account? Sign in'}</button>}
      <p className="auth-foot"><ShieldCheck size={12} /> Simulation environment · no live funds are connected</p>
    </section>
  </main>;
}

function AuthCard({ title, lead, children }) {
  return <main className="auth">
    <section className="auth-card" aria-labelledby="auth-title">
      <div className="brand"><span className="brandmark"><Zap size={26} fill="currentColor" /></span><span className="brand-name">autonomix<span style={{ color: '#c9ef8a' }}>.</span></span></div>
      <h1 id="auth-title">{title}</h1>
      <p className="muted">{lead}</p>
      {children}
      <p className="auth-foot"><ShieldCheck size={12} /> Simulation environment · no live funds are connected</p>
    </section>
  </main>;
}

// The page an emailed reset link opens. The token is in the URL fragment, which browsers never send to the
// server, and it is removed from the address bar (and history) as soon as the page has read it.
function ResetPassword() {
  const [token] = useState(() => window.location.hash.slice(1));
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [done, setDone] = useState(null);
  useEffect(() => { if (window.location.hash) window.history.replaceState(null, '', '/reset'); }, []);
  async function submit(e) {
    e.preventDefault(); setError('');
    const { password, confirm } = Object.fromEntries(new FormData(e.currentTarget));
    if (password !== confirm) { setError('The two passwords do not match.'); return; }
    setBusy(true);
    try { setDone(await api('auth/reset', { method: 'POST', body: { token, password } })); }
    catch (err) { setError(err.message); } finally { setBusy(false); }
  }
  if (done) return <AuthCard title="Password changed" lead={`Your new password is set and every session was signed out.${done.twoFactor ? ' Two-factor sign-in is still on: you will need your authenticator app or a recovery code.' : ''}`}>
    <a className="btn primary wide" href="/">Sign in</a>
  </AuthCard>;
  if (!token) return <AuthCard title="Reset link missing" lead="Open the link from your email again, or ask for a new one from the sign-in page.">
    <a className="btn primary wide" href="/">Go to sign in</a>
  </AuthCard>;
  return <AuthCard title="Choose a new password" lead="At least 10 characters. Your other sessions will be signed out.">
    {error && <div className="error" role="alert">{error}</div>}
    <form onSubmit={submit}>
      <label className="form-field">New password<input name="password" type="password" required minLength={10} autoComplete="new-password" autoFocus /></label>
      <label className="form-field">Repeat new password<input name="confirm" type="password" required minLength={10} autoComplete="new-password" /></label>
      <button className="btn primary wide" disabled={busy} type="submit">{busy ? 'Working…' : 'Set new password'}</button>
    </form>
    <a className="text-btn center" href="/">Back to sign in</a>
  </AuthCard>;
}
