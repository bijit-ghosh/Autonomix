import React, { useEffect, useRef } from 'react';
import { X } from 'lucide-react';

export function Panel({ title, subtitle, action, children, className = '' }) {
  return <section className={`panel ${className}`}><div className="panel-head"><div><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div>{action}</div>{children}</section>;
}

export function Stat({ label, value, caption, icon: Icon, tone }) {
  return <div className={`stat ${tone || ''}`}><div className="stat-label">{label}{Icon && <Icon size={15} />}</div><div className="stat-value">{value}</div><div className="stat-caption">{caption}</div></div>;
}

export function Badge({ kind, children }) { return <span className={`status ${kind || ''}`}><i />{children}</span>; }

export function Empty({ children }) { return <p className="empty">{children}</p>; }

export function Modal({ title, description, busy, error, onClose, children }) {
  const dialog = useRef();
  const latest = useRef({ busy, onClose }); latest.current = { busy, onClose };
  useEffect(() => {
    const previous = document.activeElement; const node = dialog.current;
    node.querySelector('input,select,textarea')?.focus();
    function key(e) {
      if (e.key === 'Escape' && !latest.current.busy) latest.current.onClose();
      if (e.key === 'Tab') {
        const items = [...node.querySelectorAll('button:not(:disabled),input,select,textarea')]; const first = items[0], last = items.at(-1);
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); } else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    }
    node.addEventListener('keydown', key);
    return () => { node.removeEventListener('keydown', key); previous?.focus(); };
  }, []);
  return <div className="overlay"><section className="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title" ref={dialog}><div className="modal-header"><h2 id="modal-title">{title}</h2><button className="icon-btn" disabled={busy} aria-label="Close dialog" onClick={onClose}><X size={19} /></button></div>{description && <p>{description}</p>}{error && <div className="error" role="alert">{error}</div>}{children}</section></div>;
}

/** Declarative form modal. fields: [{name,label,type,options,defaultValue,min,step,required,money}] */
export function FormModal({ title, description, fields, submitLabel, busy, error, onClose, onSubmit }) {
  function submit(e) {
    e.preventDefault();
    const raw = Object.fromEntries(new FormData(e.currentTarget));
    const out = {};
    for (const f of fields) {
      const v = raw[f.name];
      if (f.type === 'checkbox') out[f.name] = v === 'on';
      else if (f.money) out[f.name] = Math.round(Number(v) * 100);
      else if (f.type === 'number') out[f.name] = f.float ? Number(v) : Number.parseInt(v, 10);
      else if (v !== undefined && v !== '') out[f.name] = v;
    }
    onSubmit(out);
  }
  return <Modal title={title} description={description} busy={busy} error={error} onClose={onClose}>
    <form onSubmit={submit}>
      {fields.map(f => f.type === 'select'
        ? <label className="form-field" key={f.name}>{f.label}<select name={f.name} defaultValue={f.defaultValue}>{f.options.map(o => typeof o === 'string' ? <option key={o}>{o}</option> : <option key={o.value} value={o.value}>{o.label}</option>)}</select></label>
        : f.type === 'checkbox'
          ? <label className="form-check" key={f.name}><input type="checkbox" name={f.name} defaultChecked={f.defaultValue} />{f.label}</label>
          : <label className="form-field" key={f.name}>{f.label}<input name={f.name} type={f.type || 'text'} required={f.required !== false} defaultValue={f.defaultValue} min={f.min} max={f.max} step={f.step} maxLength={f.maxLength} placeholder={f.placeholder} autoComplete={f.autoComplete} /></label>)}
      <div className="modal-actions"><button className="btn ghost" type="button" disabled={busy} onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} type="submit">{busy ? 'Saving…' : submitLabel}</button></div>
    </form>
  </Modal>;
}
