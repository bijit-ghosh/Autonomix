# Autonomix diagrams

All visuals use the pinned [diagram-design](https://github.com/cathrynlavery/diagram-design) skill (revision `bba73a8`) in its **default light** style. Open the HTML files in a browser; GitHub shows them as source. The SVG files are static copies for embedding, and the Mermaid summaries below render directly on GitHub.

| View | Interactive source | Static image | Status |
| --- | --- | --- | --- |
| **System map** (9 parts, 7-step tour, component table) | [architecture.html](architecture.html) | [architecture.svg](architecture.svg) | Current: 1.4 |
| **A paid research job** (8-step sequence, failure handling) | [architecture-job.html](architecture-job.html) | [architecture-job.svg](architecture-job.svg) | Current: 1.4 |
| Economic cycle | [economic-cycle.html](economic-cycle.html) | | Implemented in simulation |
| Autonomy path | [autonomy.html](autonomy.html) | | T0→T1 grants implemented; T2/T3 need live evidence |

The interactive figures start on the complete diagram. **Previous / Next / Play / Replay**, the arrow keys, Space, R, Home and End step through them, and hovering a box shows a note. They show the full diagram without JavaScript, when printed, and when the reader prefers reduced motion. Every fact in a step is also written in the page text. The v0.1 `runtime.html` was retired in 1.4 and replaced by `architecture.html`.

## 1. Runtime today (1.4)

```mermaid
flowchart LR
  People[Console · customer link · order page] --> API[HTTP API + roles]
  Outside[Payment provider] -- signed webhook --> API
  API --> Runtime[Runtime: intents, scheduler]
  API --> Store[SQLite store]
  Runtime -- reserve · record --> Store
  Store --> Core[Domain core: ledger, policy, research checks, alerts]
  Runtime --> Writers[Research writers: simulated / Claude]
  Runtime --> Notify[Email · alert webhook · checkpoint signer]
  Writers --> Ext[Outside services, off until configured]
  Notify --> Ext
```

## 2. Economic cycle (implemented in simulation)

```mermaid
flowchart LR
  Plan[Plan and bounded quote] --> Gate{Grant and cash valid?}
  Gate -->|No| Stop[Stop or escalate]
  Gate -->|Yes| Reserve[Reserve maximum cost]
  Reserve --> Execute[Execute through adapter]
  Execute --> Reconcile[Verify and reconcile]
  Reconcile --> Account[Post actual costs and receipts]
  Account --> Plan
```

Unknown outcomes retain reservations. Retry with the same identity after reconciliation; a local rollback cannot undo an external payment. See [economic mechanics](../ECONOMIC_MECHANICS.md).

## 3. Autonomy path (T0→T1 implemented)

```mermaid
stateDiagram-v2
  T0: T0 Simulation
  T1: T1 Micro-budget pilot
  T2: T2 Live commerce
  T3: T3 Bounded delegation
  T0 --> T1: evidence + authorized grant
  T1 --> T2: live evidence + authorized grant
  T2 --> T3: delegation evidence + authorized grant
```

At any active tier, hard breaches freeze new effects; deteriorating evidence restricts permissions. Recovery requires reconciliation and explicit authorization. Eligibility never grants permission. See [full autonomy rules](../PROGRESSIVE_AUTONOMY.md).

## Maintenance

- Update diagrams when component boundaries or permission mechanics change.
- Keep **implemented** and **target** labels explicit; do not suggest that a roadmap feature runs today.
- HTML is the editable visual source; Mermaid is a concise GitHub-readable summary, not a pixel-identical export.
- Use the pinned diagram-design skill in `AGENTS.md`; run its `self_check.py` and `verify_geometry.py`, then inspect desktop and narrow-screen renders.
- Diagrams use web fonts with system fallbacks. The two architecture pages carry the skill's own motion controller (inline, verbatim); the others have no JavaScript. Nothing is added to the app.
- Simplifications: compatibility exports and error-handler internals are omitted; the economic diagram combines authorization with reservation and accounting with evaluation; autonomy lists global interruption/recovery rules instead of repeating arrows from every tier.

Validation (1.4): `architecture.html` and `architecture-job.html` pass `self_check.py`, `verify_geometry.py`, `verify-motion.py` and `lint-skin.py`. They were rendered static and mid-tour, and checked at 390px with no page overflow and no script errors. Earlier: the economic and autonomy files pass the pinned skill's structural and geometry checks. Desktop renders were inspected: no overlapping nodes, disconnected arrows, crossed boxes or illegible labels; the long economic footer was shortened for breathing room. At 390px each diagram scrolls locally without page overflow. Browser review used the installed Chromium because the skill export helper's bundled browser was unavailable. System font fallbacks were used where web fonts could not load.
