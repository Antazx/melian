---
name: melian-bun-aot
description: Verify Melian builds, offline execution, functional equivalence and performance across Bun source, packaged JIT and AOT variants.
---

# Establish equivalence before measuring speed

Read the lockfile, project scripts and entry point. Record the pinned Bun
version and check local CLI help for actual AOT support. If unavailable,
report the missing capability. A packaged JIT binary does not prove AOT.
Keep builds in separate fresh output paths. Record target OS, architecture,
emulation, revision and resource limits.

1. Run strict type checking separately. Run tests in supported modes.
   Build both executables for the target. Where a clean runtime is
   available, exercise both binaries without a system Bun installation.
2. Run the same ordered synthetic batch through all three processes with
   identical stubbed predictions. Compare each to the expected events and
   effects, then compare variants. Normalize only generated references and
   timestamps, preserving identity across retries. Retain the smallest
   mismatch as a regression case.
3. Repeat with pinned local inference and cached weights after a cold
   offline start. Replay captured synthetic predictions to locate drift.
   Investigate divergence before any pilot. A conventional fallback must
   independently pass every safety check.
4. For benchmarks, start with ten launches per variant, a 20-message warmup
   and five 200-message batches. Rotate order, hold concurrency constant and
   record deviations. Separate startup, first alert and steady-state p50/p95,
   throughput, errors, CPU and peak memory. Separate model cost, download,
   build and delivery. Keep native and emulated measurements apart.

Report actual commands, pass/fail/skipped by variant and dispersion across
repetitions. Avoid performance claims when variation obscures the difference.
