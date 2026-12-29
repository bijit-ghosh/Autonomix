# Frequently asked questions

### Does Autonomix move real money?
Not by default. Payments, the research writer and email are all simulated until a server setting turns each one on. Connecting live funds also needs the legal and custody decisions in [launch readiness](LAUNCH_READINESS.md).

### Is it an agent framework?
No. It is the control plane around agents: budgets, reservations, accounting, permissions, evaluation and audit. Agents (simulated ones today, and the research writer) run inside those controls.

### Can an agent give itself more permissions?
No. Tiers rise only through an owner-signed, version-bound, expiring grant. Agents cannot change their own policy, signer, evaluator or grants, and failing evidence demotes them automatically.

### What happens if a model call times out?
The intent becomes *unknown*, and its worst-case cost stays reserved. Nothing is retried automatically, because the call may have run and been billed. A person enters the billed cost from the provider's records; then the reservation settles.

### Does "Verified" mean the report is true?
It means each cited claim says what its quoted source passages say. It does not prove the sources are right, which is why a person still reviews every live report.

### Can I run it with Postgres or several servers?
Not yet. It runs as one process with one SQLite file. The store interface is the seam for a server database ([roadmap](ROADMAP.md)). Never point two processes at one SQLite file.

### How do I prove the audit log was not edited?
Set `AUTONOMIX_CHECKPOINT_KEY` so daily checkpoints are signed, publish them through the alert webhook, and give auditors the public key. They run `npm run evidence:verify` on an export. See [alerts and checkpoints](ALERTS_AND_CHECKPOINTS.md).

### I lost my password or authenticator. How do I recover?
- **Lost your phone?** Sign in with one of the ten recovery codes you saved when you turned two-factor on. Each works once; create a new set in Settings → Your account.
- **Lost the phone and the codes?** Another owner opens Settings → People and chooses *Reset two-factor* or *Reset password*. Both sign you out everywhere and are recorded in the audit log.
- **Forgot your password?** Choose *Forgot your password?* on the sign-in page. The link in the email works once, for 30 minutes, and signs you out everywhere once used. Two-factor sign-in stays on. The option appears only when the server has an email service configured.
- **The only owner, and locked out?** Nobody inside the product can help, by design. Restore from a backup with server access. Keep at least two owners, each with two-factor and saved recovery codes.

A password reset by email cannot get past two-factor sign-in: someone who controls your inbox still needs your authenticator or a recovery code.

### Which model does the live writer use?
`claude-opus-5-5` unless `AUTONOMIX_RESEARCH_MODEL` says otherwise. `AUTONOMIX_CHECKER_MODEL` can choose a different model for the Verified check.

### Can I use it commercially?
Yes, under the [MIT license](../LICENSE). Read the [maturity assessment](MATURITY.md) first: the platform is mature, but live selling still needs real-world steps.
