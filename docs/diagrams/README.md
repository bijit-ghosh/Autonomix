# Autonomix at a glance

Three compact views. HTML sources use the user-selected **default light** diagram-design style; open locally in a browser. GitHub renders the Mermaid summaries below directly.

| View | Editable visual | Status |
| --- | --- | --- |
| Runtime | [runtime.html](runtime.html) | HTML visual shows v0.1; Mermaid below is current (1.0) |
| Economic cycle | [economic-cycle.html](economic-cycle.html) | Implemented in simulation (1.0) |
| Autonomy | [autonomy.html](autonomy.html) | T0→T1 grants implemented; T2/T3 require live evidence |

The HTML visuals predate 1.0 and have not been regenerated; regenerate them with the pinned diagram-design skill when requested.

## 1. Runtime today (1.0)

```mermaid
flowchart LR
  UI[Authenticated console] --> API[HTTP API + roles]
  API --> Runtime[Intent runtime + autopilot]
  Runtime --> Exec[Simulated execution adapter]
  API --> Store[SQLite adapter]
  Runtime --> Store
  Store --> Core[core engine: ledger, intents, breakers, grants]
  Core --> Tier[Tier evaluator]
  Store --> DB[(Journal + audit hash chains)]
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
- Diagrams use web fonts with system fallbacks if unavailable. No JavaScript or runtime dependency is added.
- Simplifications: compatibility exports and error-handler internals are omitted; the economic diagram combines authorization with reservation and accounting with evaluation; autonomy lists global interruption/recovery rules instead of repeating arrows from every tier.

Validation: all three HTML files pass the pinned skill's structural and geometry checks. Desktop renders were inspected: no overlapping nodes, disconnected arrows, crossed boxes or illegible labels; the long economic footer was shortened for breathing room. At 390px each diagram scrolls locally without page overflow. Browser review used the installed Chromium because the skill export helper's bundled browser was unavailable. System font fallbacks were used where web fonts could not load.
