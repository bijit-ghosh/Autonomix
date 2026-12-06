# Autonomix contributor rules

Read README.md, docs/OBJECTIVE.md, docs/ARCHITECTURE.md and docs/PROGRESSIVE_AUTONOMY.md before changing runtime semantics.

## Boundaries

- `core/` is provider-independent domain logic. Do not import SDKs, databases, HTTP clients, filesystem or process APIs. Inject clock and ID sources. Do not use network or wall-clock globals in domain decisions.
- `adapters/` implements integrations; `server/` composes the application and exposes HTTP. Existing compatibility exports preserve callers.
- Every future external effect must pass policy authorization. Paid effects require a durable reservation before dispatch; actual expense is recorded from usage/settlement, not from reservation alone.
- Agents cannot change their own policy, signer, evaluator or grants. Eligibility is not authorization. Simulation results never establish live commercial competence.
- Preserve integer asset units, capital reconciliation and atomic rejection. Future journals must balance per asset; corrections use reversals.
- Unknown external outcomes require reconciliation. Never pretend a database rollback undoes a payment or message.
- Label implemented features and proposed designs explicitly. Never connect live funds as a side effect of a documentation or simulation change.

## Validation

Run `npm test`, `npm run build`, and `npm run test:e2e` for runtime changes. Browser tests require installed Chromium (`npx playwright install chromium`). Add meaningful tests for economic or permission rules and retain existing API behavior during migrations. Do not commit databases, credentials, build outputs or node_modules.

Commit and push validated milestones within the user's authorized scope. Preserve shared history; use feature branches for subsequent independent work.

## Architecture diagram skill preference

When the user requests architecture or architectural design (including the shorthand “architecture”), use cathrynlavery's **diagram-design** skill for the visual design portion of the work:

- Source: https://github.com/cathrynlavery/diagram-design
- Reviewed revision: `bba73a8115d619bf7b48256b1bf81d5351f26463`
- Entry point: `skills/diagram-design/SKILL.md` in that repository.

Resolve an installed copy first. If unavailable, fetch a local checkout of the source at the reviewed revision and read the complete SKILL.md plus the relevant referenced files before generating diagrams. Do not assume a global installation exists. Keep the upstream skill and its assets together so relative references and validation scripts work. Explicitly review a newer revision before adopting it.

Apply the skill's diagram selection, brand/style setup, accessible HTML/SVG output, geometry checks and visual review workflow. Use Autonomix's actual implementation and approved design documents as the content source; distinguish current implementation from target architecture. Preserve editable source and link the output from the relevant architecture document. This preference does not itself request regeneration of existing diagrams.

The skill governs presentation; it does not replace engineering analysis, economic invariants, permission boundaries or tests. Follow the user's explicit preferences over skill defaults. Do not submit issues or other external messages merely because a skill suggests doing so unless authorized for that action.

Diagram style choice: the user selected diagram-design’s default light style on 2026-12-06. Reuse it for Autonomix diagrams unless the user requests another style; do not repeat first-time style onboarding.
