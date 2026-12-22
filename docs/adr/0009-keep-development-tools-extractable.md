# Keep development tools in Melian until a second project needs them

Melian is the only consumer today. Maintain one implementation under `tools/loop` and `tools/ci` with the project's existing package and lockfile once bootstrapped. Start with one supervised pass through [issue #3](https://github.com/Antazx/melian/issues/3), from selection through verified closure, before expanding automation.

## What to enforce

1. Reject direct and transitive imports from development tools into application or demo code.
2. Supply Melian-specific commands, branches and policy requirements from outside the reusable logic. Keep grants outside the checkout.
3. Check release contents for accidental inclusion of development tools.
4. Run each tool's own tests independently of product code and live services.
5. Keep one implementation of each capability. CI owns validation, impact selection and test evidence. The loop invokes those checks and verifies evidence before acting.

Add architecture checks as each relevant path becomes executable. Review ownership during code review. A passing test cannot establish absence of duplicated behavior by itself.

## First implementation

Use the first eligible ticket in a stable priority order, one active run per project, one waiting state with a reason, a SQLite transition table and manual recovery. Start with a CLI, time and attempt limits, and observable usage. Keep the approved review, isolation and authorization requirements. When a guarantee is unavailable, keep the corresponding privileged action supervised or disabled.

## Review triggers

Review these triggers at each delivery until the automated review in [issue #18](https://github.com/Antazx/melian/issues/18) takes over. Record the evidence, decision and next review under the deferred-capability policy.

| Trigger | Reevaluate |
| --- | --- |
| A second project requests a concrete workflow | Extract only the shared behavior, test it with that consumer and migrate Melian to a pinned version before retiring the internal copy. Keep state, grants and credentials separate. |
| A second agent, tracker or CI provider is required | Define only the interface needed by both implementations. |
| Independent ready tickets repeatedly wait on the serial runner | Compare one and two implementers with equivalent quality and cost evidence. |
| Manual recovery is proven and unattended runs are needed | Evaluate scheduled resumption before considering a persistent service. |
| A measured local capacity limit, distribution constraint or operator need appears | Reassess distributed execution, standalone binaries or a dashboard respectively. |

This decision sets implementation order. Existing issue acceptance criteria, dependencies and safety requirements remain in effect.
