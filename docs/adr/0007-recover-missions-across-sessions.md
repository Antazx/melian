# Recover missions across sessions without repeating external effects

Keep operational state in local SQLite through Bun, outside Git and synced folders, so a mission survives the loss of a conversation or temporary handoff. Version policies, configuration, schemas and migrations in Git and record the policy revision used by each run. A local transaction cannot commit a GitHub operation atomically, so record intent before acting and reconcile the observed result before retrying.

## Recovery protocol

- Commit state transitions and their event history together. Track missions, tickets, dependencies, attempts, reviews, evidence, reservations, pending operations, metrics, budgets and blockers. Keep handoffs sanitized and exclude secrets, real messages and raw logs.
- Checkpoint before and after consequential actions. On startup and resume, reconcile local records with Git, worktrees, remote revisions, pull requests, comments and issue states. Reuse confirmed effects, repeat only operations known to be safe and stop the affected operation when the outcome remains ambiguous.
- Preserve manual changes, suspend conflicting actions and invalidate affected evidence. Keep consistent rotating backups, check integrity and back up before migrations. Preserve damaged state for diagnosis. Reconstruct only verifiable facts and prohibit autonomous integration on incomplete evidence.
- While offline, continue authorized work already underway where local inputs suffice. Defer new remote claims, pushes, remote validation claims, merges and closures until reconciliation. An unavailable agent runtime cannot execute local work.

## Waiting and control

Distinguish waiting for CI, approval, connectivity, provider capacity, budget and dependencies from functional failures. For transient failures, start with delays of 30 seconds, 2 minutes, 5 minutes, 15 minutes and 30 minutes, respecting provider instructions. Never retry a denial or reuse a single-use authorization. Save a handoff before exhaustion when possible.

Support start, status, pause, resume, stop, retry, explain, history, recover, doctor and report. Preserve work on stop. Prove manual recovery before enabling optional scheduled resumption. A scheduled check must honor active runs, pauses, stops, approvals and budgets.

## Acceptance evidence

Inject process termination, restart during implementation, connection loss during push, interruption after PR creation or merge, storage corruption, competing claims, manual edits, budget exhaustion and context loss. Verify preservation of recoverable work, detection of uncertainty and absence of duplicate effects.
