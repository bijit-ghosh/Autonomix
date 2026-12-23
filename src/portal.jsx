import React, { useEffect, useState } from 'react';
import { CheckCircle2, CircleAlert, LoaderCircle, ShieldCheck, Zap } from 'lucide-react';
import { api, usd, time } from './api.js';

// Customer page for one research job, opened from the link the operator sends.
// The customer can pay (sandbox only), read the delivered report and accept or dispute it.

const STEPS = [
  ['quoted', 'Quote'], ['funded', 'Paid'], ['producing', 'Researching'], ['in_review', 'Quality review'], ['delivered', 'Delivered'], ['completed', 'Accepted'],
];
const ORDER = { quoted: 0, funded: 1, needs_revision: 2, producing: 2, in_review: 3, delivered: 4, completed: 5, refunded: 5, failed: 5, cancelled: 5 };
const STATUS_TEXT = {
  quoted: 'Waiting for payment.', funded: 'Payment received. Research starts shortly.', producing: 'Research and writing in progress.',
  needs_revision: 'The draft is being revised before review.', in_review: 'A reviewer is checking the report before delivery.',
  delivered: 'Your report is ready. Please accept it, or tell us what is wrong.', completed: 'You accepted this report. Thank you.',
  refunded: 'You disputed this report and were refunded in full.', failed: 'We could not deliver a report that met our checks. Your payment was returned.',
  cancelled: 'This job was cancelled. Any payment was returned.',
};

/** Minimal, safe Markdown rendering for reports: headings, paragraphs, lists, emphasis and links. No raw HTML. */
function inline(text, key) {
  const out = [];
  const rx = /(https?:\/\/[^\s)<>\]]+)|_([^_]+)_|\*\*([^*]+)\*\*/g;
  let last = 0, m, i = 0;
  while ((m = rx.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    if (m[1]) { const url = m[1].replace(/[.,;]+$/, ''); out.push(<a key={`${key}-${i++}`} href={url} target="_blank" rel="noopener noreferrer nofollow">{url}</a>); rx.lastIndex = m.index + url.length; }
    else if (m[2]) out.push(<em key={`${key}-${i++}`}>{m[2]}</em>);
    else out.push(<strong key={`${key}-${i++}`}>{m[3]}</strong>);
    last = rx.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
function Report({ markdown }) {
  const blocks = [];
  let para = [], list = [];
  const flush = () => {
    if (para.length) { blocks.push(<p key={blocks.length}>{inline(para.join(' '), blocks.length)}</p>); para = []; }
    if (list.length) { const items = list; blocks.push(<ol key={blocks.length}>{items.map((t, i) => <li key={i}>{inline(t, `${blocks.length}-${i}`)}</li>)}</ol>); list = []; }
  };
  for (const line of markdown.split('\n')) {
    const h = line.match(/^(#{1,3})\s+(.+)$/);
    const li = line.match(/^\s*(?:[-*]|\d+[.)])\s+(.+)$/);
    if (h) { flush(); const Tag = `h${Math.min(3, h[1].length + 1)}`; blocks.push(<Tag key={blocks.length}>{h[2]}</Tag>); }
    else if (li) { if (para.length) flush(); list.push(li[1]); }
    else if (!line.trim()) flush();
    else { if (list.length) flush(); para.push(line.trim()); }
  }
  flush();
  return <article className="portal-report">{blocks}</article>;
}

export default function Portal({ token }) {
  const [data, setData] = useState(null), [error, setError] = useState(''), [busy, setBusy] = useState(false), [disputing, setDisputing] = useState(false), [reason, setReason] = useState('');
  useEffect(() => { api(`portal/${token}`).then(setData, e => setError(e.message)); }, [token]);
  async function run(path, body = {}) {
    setBusy(true); setError('');
    try { setData(await api(`portal/${token}/${path}`, { method: 'POST', body })); setDisputing(false); }
    catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  if (!data) return <div className="loading"><div className="loading-inner">{error ? <p role="alert">{error}</p> : <><LoaderCircle className="spin" /> Opening your report</>}</div></div>;
  const j = data.job, step = ORDER[j.status] ?? 0, closedBad = ['refunded', 'failed', 'cancelled'].includes(j.status);
  return <main className="portal">
    <header className="portal-head">
      <div className="brand"><span className="brandmark"><Zap size={20} fill="currentColor" /></span><span className="brand-name">{data.organization}</span></div>
      <span className="muted">Research report #{j.number} for {j.customer}</span>
    </header>
    <section className="portal-card" aria-labelledby="portal-title">
      <p className="eyebrow-sm">{j.tier === 'brief' ? 'Brief' : j.tier === 'deep' ? 'Deep dive' : 'Standard'}{j.factCheck ? ' verified' : ''} report · {usd(j.price)}</p>
      <h1 id="portal-title">{j.question}</h1>
      <ol className="portal-steps" aria-label="Progress">{STEPS.map(([id, label], i) => <li key={id} className={i < step || (i === step && j.status === 'completed') ? 'done' : i === step && !closedBad ? 'current' : ''}>{label}</li>)}</ol>
      <p className={`portal-status ${closedBad ? 'bad' : ''}`} role="status">{STATUS_TEXT[j.status] || j.status}</p>
      {error && <div className="error" role="alert">{error}</div>}
      {j.status === 'quoted' && <div className="portal-actions">
        {data.paymentMode === 'simulated'
          ? <><button className="btn primary" disabled={busy} onClick={() => run('pay')}>Pay {usd(j.price)} (simulated)</button><small className="muted">Sandbox: no card is charged and no money moves.</small></>
          : <small className="muted">You will receive a payment link from {data.organization}.</small>}
      </div>}
      {j.payment?.status === 'held' && j.status !== 'quoted' && <p className="portal-note"><ShieldCheck size={14} /> Your payment ({j.payment.ref}) is held until you accept the report. If you dispute it, you are refunded in full.</p>}
    </section>
    {j.report && <section className="portal-card">
      {j.report.simulated && <p className="portal-note warn"><CircleAlert size={14} /> This is a simulated report from a sandbox. Its sources are placeholders.</p>}
      {j.verified && <p className="portal-note"><CheckCircle2 size={14} /> Verified: {j.verified.claims} cited claims were each checked against the passages quoted from their sources ({j.verified.supported} supported{j.verified.unclear ? `, ${j.verified.unclear} unclear` : ''}).</p>}
      <p className="portal-note"><CheckCircle2 size={14} /> Passed {j.report.checksPassed} of {j.report.checks} automatic checks and a human review. Fingerprint <code>{j.report.fingerprint}</code>{j.delivery?.at ? ` · delivered ${time(j.delivery.at)}` : ''}.</p>
      <Report markdown={j.report.markdown} />
      {j.status === 'delivered' && (!disputing
        ? <div className="portal-actions"><button className="btn primary" disabled={busy} onClick={() => run('accept')}>Accept report</button><button className="btn ghost" disabled={busy} onClick={() => setDisputing(true)}>Something is wrong</button></div>
        : <form className="portal-actions column" onSubmit={e => { e.preventDefault(); run('dispute', { reason }); }}>
          <label className="form-field">What is wrong with the report?<textarea value={reason} onChange={e => setReason(e.target.value)} required maxLength={300} rows={3} /></label>
          <div className="button-row tight"><button className="btn primary" disabled={busy || !reason.trim()} type="submit">Dispute and get a refund</button><button className="btn ghost" type="button" onClick={() => setDisputing(false)}>Back</button></div>
        </form>)}
      {j.status === 'refunded' && j.disputeReason && <p className="muted">Your note: {j.disputeReason}</p>}
    </section>}
    <footer className="portal-foot"><ShieldCheck size={12} /> Payments are held, not spent, until you accept. Every step is recorded in an audit trail.</footer>
  </main>;
}
