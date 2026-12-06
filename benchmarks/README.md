# Autonomix Bench design

The benchmark runner is planned. See [benchmark specification](../docs/BENCHMARKS.md) for cohort windows, shocks, metrics and replay limitations.

A future scenario pack contains a versioned manifest, initial capital and obligations, persona references, allowed adapters, deterministic demand fixtures, shock schedule, scorer configuration and expected accounting invariants. Register packs through an interface rather than adding vertical-specific branches to core logic. All live and simulated outcomes must remain separately labeled.

The current deterministic economy and its injected clock/ID replay test are groundwork, not a 7/30/90-day business benchmark.
