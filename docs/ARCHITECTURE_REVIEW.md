# Architecture review and gap analysis

Reviewed at commit `18bda03` (December 2026). Visual: [architecture status](diagrams/architecture-status.html). Target design: [ARCHITECTURE.md](ARCHITECTURE.md).

## Verdict

The design is ahead of the code, which is the correct order for a system that will eventually move money. The T0 sandbox is sound and its domain rules hold under fuzzing. The gaps that matter are the controls that every comparable system treats as table stakes: an external stop, a trusted approval path, a tamper-evident record and an isolated signer. One of those, the stop, is now built. The rest are sequenced below.

## What was compared

There is no single repository that does what Autonomix does, so the comparison uses the closest equivalents in each part of the architecture. Findings come from the pages named in the sources; where a page did not mention a feature the table says so, which is not the same as the feature being absent.

- **Spend governance for agents:** PayGraph (policy engine in front of card and x402 rails) and Fireblocks' x402 agent spending controls (policy enforced outside the agent, isolated signing).
- **Most-starred agent repository:** ECC, listed first in one third-party ranking snapshot (22 November 2026). It is an agent harness for coding agents, so it is a packaging and governance benchmark, not an architectural twin. I could not verify its star count from GitHub directly.

| Capability | Autonomix now | PayGraph | Fireblocks x402 controls | ECC |
| --- | --- | --- | --- | --- |
| Per-transaction and daily caps | Per-agent and workspace daily caps, reserve floor | Yes (`max_transaction`, `daily_budget`) | Yes, enforced by policy outside the agent | Not applicable |
| Allow and deny lists | Not built | Vendor and MCC lists | Destination allowlists | Not applicable |
| Human approval for large spend | Operator reviews improvements only | Mentioned, not detailed | Threshold approval in a mobile app; two approvers for policy changes | Not applicable |
| Emergency stop | **Added in this review** | Not stated | Revoke one agent's credentials | Not stated |
| Signer isolation | Design only | Rails hold credentials | Agent never holds keys | Not applicable |
| Per-agent isolation of funds | Logical allocation inside one state row | Not stated | Separate vault and scoped API user per agent | Not applicable |
| Audit trail | Mutable event list | Audit logger component | On-chain plus facilitator records, reconcilable | Not stated |
| Ledger and reconciliation | Design only | Not stated | Reconcile chain against facilitator | Not applicable |
| Security scanning of the agent setup | Not built | Not stated | Not stated | AgentShield scanner |
| Installable package | No (private app) | `pip install paygraph` with extras | Hosted product | `npx` setup, plugins, npm packages |
| SECURITY, CHANGELOG, dependency updates | None before this review | No SECURITY.md visible | Not applicable | CHANGELOG, docs, LICENSE |

## Gaps, ranked

| # | Gap | Why it is critical | Status |
| --- | --- | --- | --- |
| 1 | No external stop | Every serious comparator has a way to cut an agent off without the agent's cooperation. Autonomix could only pause agents one at a time. | **Built:** operator emergency stop halts all spending and allocation, rejects atomically, survives restarts, appears in the console. Still lives in the same process as the agents, so it is not yet an out-of-band control. |
| 2 | Dev workflow rejected every write | A new contributor running `npm run dev` could not use the product. | **Fixed:** the Vite proxy forwarded the wrong Host. Verified against the live dev stack. |
| 3 | Open by default | The server bound to all interfaces with no authentication. | **Fixed:** binds to loopback unless `HOST` is set. |
| 4 | No security headers | Missing CSP, framing and sniffing protections; API responses cacheable. | **Fixed:** headers on every response, `no-store` on the API. |
| 5 | Evaluator threw on `null` | A control component that crashes is not failing closed. | **Fixed:** non-object input now returns a freeze decision. |
| 6 | Policy gate for all effects | Caps exist only inside the simulation loop. Real effects need one gate that every adapter must pass. | Design only. Next after the ledger. |
| 7 | Double-entry ledger and reconciliation | The current state is one mutable JSON row. It cannot prove what happened or detect missing money. | Design only. Gating item for any live connector. |
| 8 | Identity, roles and approval thresholds | There is no notion of who is acting. Required for hosted beta and for two-person approval of policy changes. | Design only. |
| 9 | Signer isolation and per-agent funds | Fireblocks' model (agent never holds keys, separate vault per agent) is the reference. | Design only. |
| 10 | Tamper-evident evidence | The activity feed can be rewritten. Hash links anchored outside the database fix this. | Design only. |
| 11 | Scanning of agent configuration | ECC ships a scanner for prompts, hooks and permissions. Autonomix will need an equivalent once agents carry real grants. | Not started. |

## Packaging added

`SECURITY.md` (reporting path and threat model), `CHANGELOG.md`, Dependabot for npm and GitHub Actions, issue and pull request templates, and an `npm audit` step in CI.

Not added: a container image, because I could not build and run one in this environment, and a published package, because the project is private and unauthenticated by design.

## Recommended order

1. Normalized double-entry ledger with reservations and idempotency keys (gaps 7 and 6 depend on it).
2. One policy gate that every effect must pass, with allowlists and approval thresholds.
3. Identity and roles, then two-person approval for policy and grant changes.
4. Move the emergency stop out of the agent process so it holds when the runtime is compromised.
5. Hash-linked evidence anchored outside the database.

Stop at the first item that fails review. No live money should connect before items 1 to 4 exist.

## Sources

- [PayGraph](https://github.com/mvanhorn/paygraph) (page retrieved 20 September 2026; a fork with no stars, used for its architecture only)
- [Fireblocks: x402 agent spending controls](https://developers.fireblocks.com/docs/x402-agent-spending-controls)
- [ECC README](https://raw.githubusercontent.com/affaan-m/ECC/HEAD/README.md) (retrieved 2 December 2026)
- [Third-party ranking of agent repositories](https://ai-sovereign.com/blog/top-ai-agent-projects-github-november-2026) (22 November 2026 snapshot; repository paths inferred by that site)
