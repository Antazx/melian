# Require review of deferred CI capabilities before release

Deferring sharding, test caching or a safety check until it becomes relevant risks losing track of the decision. Keep thresholds and prerequisites under version control and run `ci:doctor` during full and scheduled checks, using separate local and hosted evidence. A recommendation requires evaluation, not automatic adoption.

## Consequences

- Record aggregate metrics on each run outside Git. By default, look for five breaches in twenty comparable runs. Check newly satisfied prerequisites directly, without waiting for performance samples.
- Flag a recommendation immediately, escalate after seven days and block releases after fourteen days without evaluation. Ordinary pull requests remain unblocked by these reminders. Required safety checks still apply immediately.
- Benchmark an optimization against the current behavior, verify equivalent results and measure the benefit after adoption. Record a reason and a new review date when declining or postponing it.
- Version review decisions, opening dates and deadlines in Git so a fresh clone preserves outstanding reviews. Keep measurement histories outside Git. Missing history means insufficient evidence and cannot clear an existing obligation.
