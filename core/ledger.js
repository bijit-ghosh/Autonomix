// Double-entry journal primitives. Pure: no clock, no IDs, no I/O.
// Amounts are signed integer minor units: positive = debit, negative = credit.
// Every entry must balance per asset. Entries are append-only; corrections are reversals.

export const USD = 'USD';
export const MAX_AMOUNT = 1_000_000_000_000;

export class LedgerError extends Error {
  constructor(message) { super(message); this.status = 400; }
}

export function validateEntry(entry) {
  if (!entry || typeof entry.id !== 'string' || !entry.id) throw new LedgerError('Journal entry requires an id.');
  if (!Array.isArray(entry.lines) || entry.lines.length < 2) throw new LedgerError('Journal entry requires at least two lines.');
  const sums = new Map();
  for (const line of entry.lines) {
    if (!line || typeof line.account !== 'string' || !line.account) throw new LedgerError('Journal line requires an account.');
    if (typeof line.asset !== 'string' || !/^[A-Z0-9]{2,12}$/.test(line.asset)) throw new LedgerError('Journal line requires an asset code.');
    if (!Number.isSafeInteger(line.amount) || line.amount === 0 || Math.abs(line.amount) > MAX_AMOUNT) throw new LedgerError('Journal line amount must be a nonzero safe integer.');
    sums.set(line.asset, (sums.get(line.asset) || 0) + line.amount);
  }
  for (const [asset, sum] of sums) if (sum !== 0) throw new LedgerError(`Journal entry does not balance for ${asset} (off by ${sum}).`);
  return entry;
}

/** Applies a validated entry to a balances map ({account: {asset: amount}}), mutating it. */
export function applyEntry(balances, entry) {
  validateEntry(entry);
  for (const { account, asset, amount } of entry.lines) {
    const row = balances[account] || (balances[account] = {});
    row[asset] = (row[asset] || 0) + amount;
    if (row[asset] === 0) delete row[asset];
    if (!Object.keys(row).length) delete balances[account];
  }
  return balances;
}

export function balanceOf(balances, account, asset = USD) {
  return balances[account]?.[asset] || 0;
}

/** Sum of balances for accounts matching a prefix. */
export function sumPrefix(balances, prefix, asset = USD) {
  let total = 0;
  for (const [account, row] of Object.entries(balances)) if (account.startsWith(prefix)) total += row[asset] || 0;
  return total;
}

/** A balanced ledger sums to zero for every asset. */
export function trialBalance(balances) {
  const totals = {};
  for (const row of Object.values(balances)) for (const [asset, amount] of Object.entries(row)) totals[asset] = (totals[asset] || 0) + amount;
  const balanced = Object.values(totals).every(value => value === 0);
  return { totals, balanced };
}

export function reversalLines(entry) {
  return entry.lines.map(line => ({ ...line, amount: -line.amount }));
}

/** Rebuilds balances from a full journal; used for reconciliation against cached balances. */
export function rebuildBalances(entries) {
  const balances = {};
  for (const entry of entries) applyEntry(balances, entry);
  return balances;
}

/** Stable JSON used for hash chaining (sorted object keys). */
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().filter(k => value[k] !== undefined).map(k => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  return JSON.stringify(value);
}
