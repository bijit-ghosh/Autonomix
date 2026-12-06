# Versioned policy design

The standalone `core/autonomy.js` evaluator accepts a versioned policy object. No policy file currently enables live runtime behavior. Its tested contract is documented in `core/autonomy.test.js`; thresholds there are test fixtures, not recommended production defaults.

A production policy must version evidence freshness, tier gates, per-action and aggregate loss ceilings, allowed tools/counterparties, grant expiry, escalation rules, recovery conditions and settlement assumptions. Missing fields fail closed. Policy changes require operator review and invalidate incompatible evidence and grants.

Current economic caps are still stored in the sandbox SQLite state and edited through the console. Migrating those settings and seeded personas to validated manifests is planned, not completed.
