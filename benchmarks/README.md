# Autonomix Bench design

A deterministic shock benchmark is implemented in `core/evaluation.js` (`runBenchmark`, exposed at `POST /api/benchmarks` and the Benchmarks page) with six market scenarios; held-out candidate evaluation uses the same simulator. See [benchmark specification](../docs/BENCHMARKS.md) for the fuller 7/30/90-day cohort design.

A future scenario pack contains a versioned manifest, initial capital and obligations, persona references, allowed adapters, deterministic demand fixtures, shock schedule, scorer configuration and expected accounting invariants. Register packs through an interface rather than adding vertical-specific branches to core logic. All live and simulated outcomes must remain separately labeled.

Manifest-based scenario packs and long-horizon live cohorts remain future work.
