export class ApiError extends Error { constructor(message, status, details, data) { super(message); this.status = status; this.details = details; this.data = data; } }

export async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`/api/${path}`, { method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), credentials: 'same-origin' });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) throw new ApiError(data?.error || 'The request could not be completed.', res.status, data?.details, data);
  return data;
}

export const usd = cents => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 }).format((cents || 0) / 100);
export const time = value => (value ? new Date(value).toLocaleString() : '—');
export const pct = (value, digits = 0) => (Number.isFinite(value) ? `${(value * 100).toFixed(digits)}%` : '—');
export const RANK = { viewer: 0, auditor: 1, operator: 2, owner: 3 };
export const can = (user, role) => !!user && RANK[user.role] >= RANK[role];
