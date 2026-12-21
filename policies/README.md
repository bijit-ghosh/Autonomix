# Versioned policy design

The `core/autonomy.js` evaluator accepts a versioned policy object. In 1.0 the default policy (`DEFAULT_POLICY` in `core/engine.js`, version `autonomy-policy-2026.12`) gates owner-signed grants in the control plane; no policy enables live external capability. Its tested contract is documented in `core/autonomy.test.js`; thresholds there are test fixtures, not recommended production defaults.

A production policy must version evidence freshness, tier gates, per-action and aggregate loss ceilings, allowed tools/counterparties, grant expiry, escalation rules, recovery conditions and settlement assumptions. Missing fields fail closed. Policy changes require operator review and invalidate incompatible evidence and grants.

Economic caps live in each organization's workspace state and are edited by owners (audited). Migrating policy and personas to validated manifest files is planned.
