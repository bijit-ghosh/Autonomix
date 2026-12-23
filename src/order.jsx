import React, { useEffect, useState } from 'react';
import { BadgeCheck, CheckCircle2, LoaderCircle, ShieldCheck, Zap } from 'lucide-react';
import { api, usd } from './api.js';

// Public order page: a prospective customer picks a template and tier and asks for a quote.
// Nothing is priced, charged or emailed here; the business reviews the request and sends a quote.
export default function Order({ link }) {
  const [page, setPage] = useState(null), [error, setError] = useState(''), [busy, setBusy] = useState(false), [done, setDone] = useState(null);
  const [tier, setTier] = useState('standard'), [factCheck, setFactCheck] = useState(false), [template, setTemplate] = useState('report');
  useEffect(() => { api(`order/${link}`).then(setPage, e => setError(e.message)); }, [link]);
  async function submit(e) {
    e.preventDefault(); setBusy(true); setError('');
    const f = Object.fromEntries(new FormData(e.currentTarget));
    try { setDone(await api(`order/${link}`, { method: 'POST', body: { customer: f.customer, email: f.email, question: f.question, scope: f.scope, tier, template, factCheck } })); }
    catch (err) { setError(err.message); } finally { setBusy(false); }
  }
  if (!page) return <div className="loading"><div className="loading-inner">{error ? <p role="alert">{error}</p> : <><LoaderCircle className="spin" /> Opening the order page</>}</div></div>;
  const t = page.tiers.find(x => x.id === tier), tpl = page.templates.find(x => x.id === template);
  const listPrice = t.listPrice + (factCheck ? t.verifiedSurcharge : 0);
  return <main className="portal">
    <header className="portal-head">
      <div className="brand"><span className="brandmark"><Zap size={20} fill="currentColor" /></span><span className="brand-name">{page.organization}</span></div>
      <span className="muted">Research reports with cited, checked sources</span>
    </header>
    {done ? <section className="portal-card" aria-labelledby="order-done">
      <h1 id="order-done"><CheckCircle2 size={22} /> Request Q{done.number} received</h1>
      <p className="portal-status" role="status">{done.message}</p>
      <p className="muted">You will get a fixed price and a private link. You pay only if you accept the quote, and your payment is held until you accept the report.</p>
    </section> : <section className="portal-card" aria-labelledby="order-title">
      <p className="eyebrow-sm">Request a quote</p>
      <h1 id="order-title">What do you need researched?</h1>
      {!page.accepting && <p className="portal-status bad" role="status">This page is not taking requests right now. Please check back later.</p>}
      {error && <div className="error" role="alert">{error}</div>}
      <form className="order-form" onSubmit={submit}>
        <fieldset className="order-options" disabled={!page.accepting}><legend>Report type</legend>
          {page.templates.map(x => <label key={x.id} className={`order-option ${template === x.id ? 'picked' : ''}`}><input type="radio" name="template" value={x.id} checked={template === x.id} onChange={() => setTemplate(x.id)} /><strong>{x.label}</strong><small>{x.description}</small></label>)}
        </fieldset>
        <fieldset className="order-options" disabled={!page.accepting}><legend>Depth</legend>
          {page.tiers.map(x => <label key={x.id} className={`order-option ${tier === x.id ? 'picked' : ''}`}><input type="radio" name="tier" value={x.id} checked={tier === x.id} onChange={() => setTier(x.id)} /><strong>{x.label} · from {usd(x.listPrice)}</strong><small>{x.words[0]}–{x.words[1]} words · {x.minSources}+ sources · {x.review.toLowerCase()}</small></label>)}
        </fieldset>
        <label className="form-check order-verified"><input type="checkbox" checked={factCheck} onChange={e => setFactCheck(e.target.checked)} disabled={!page.accepting} /><span><BadgeCheck size={14} /> <strong>Verified (+{usd(t.verifiedSurcharge)})</strong> — every cited claim is checked against the passages quoted from its sources before a person reviews the report.</span></label>
        <label className="form-field">Your question<textarea name="question" required minLength={15} maxLength={600} rows={3} placeholder="e.g. Which vendors lead AI spend-control tooling for mid-size firms, and how do they compare on price?" disabled={!page.accepting} /></label>
        <label className="form-field">Scope notes (optional)<input name="scope" maxLength={600} placeholder="Regions, time frame, competitors to include" disabled={!page.accepting} /></label>
        <div className="form-grid">
          <label className="form-field">Name or company<input name="customer" required maxLength={80} autoComplete="organization" disabled={!page.accepting} /></label>
          <label className="form-field">Email for your quote<input name="email" type="email" required maxLength={190} autoComplete="email" disabled={!page.accepting} /></label>
        </div>
        <p className="muted">{tpl.label}, {t.label}{factCheck ? ', verified' : ''}: list price {usd(listPrice)}. Your quote confirms the final price; nothing is charged now.</p>
        <button className="btn primary" type="submit" disabled={busy || !page.accepting}>{busy ? 'Sending…' : 'Request a quote'}</button>
      </form>
    </section>}
    <footer className="portal-foot"><ShieldCheck size={12} /> We use your email only to send this quote. Payments are held until you accept the report.{page.simulated ? ' This workspace runs in sandbox mode: payments are simulated.' : ''}</footer>
  </main>;
}
