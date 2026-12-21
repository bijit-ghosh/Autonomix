// Executable conformance checks every execution adapter must pass before it is registered.
// Returns a list of failures; empty means conformant for the checked properties.
export async function checkExecutionAdapter(adapter, sampleIntent) {
  const failures = [];
  const valid = r => r && ['succeeded', 'rejected', 'unknown'].includes(r.outcome) && (r.outcome === 'unknown' || (Number.isSafeInteger(r.actualCost) && r.actualCost >= 0 && r.actualCost <= sampleIntent.maxCost && Number.isSafeInteger(r.revenue ?? 0) && Number.isSafeInteger(r.refund ?? 0) && (r.refund ?? 0) <= (r.revenue ?? 0)));
  if (typeof adapter?.name !== 'string') failures.push('Adapter must declare a name.');
  if (typeof adapter?.live !== 'boolean') failures.push('Adapter must declare whether it is live.');
  for (const fn of ['execute', 'lookup']) if (typeof adapter?.[fn] !== 'function') failures.push(`Adapter must implement ${fn}().`);
  if (failures.length) return failures;
  const first = await adapter.execute(sampleIntent);
  const second = await adapter.execute(sampleIntent);
  if (!valid(first)) failures.push('execute() returned a non-normalized outcome or exceeded the reserved maximum.');
  if (JSON.stringify(first) !== JSON.stringify(second)) failures.push('execute() is not idempotent for a repeated idempotency key.');
  const looked = await adapter.lookup({ ...sampleIntent, providerRef: first.providerRef });
  if (!valid(looked)) failures.push('lookup() returned a non-normalized outcome.');
  return failures;
}
