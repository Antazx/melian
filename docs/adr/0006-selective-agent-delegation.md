# Start with one implementer and delegate selectively

Coordination can duplicate work and lose context, especially when tickets share configuration or depend on earlier changes. Start with one ticket at a time and one primary agent responsible for planning, implementation, tests, diagnosis, self-verification and delivery. A deterministic TypeScript engine manages dependency selection, state transitions, budgets, revision checks and evidence without requiring a dedicated coordinating agent.

## Execution and review

- Start each ticket with fresh context, its own branch and an isolated worktree based on updated develop. Pass the relevant specification, acceptance criteria, architecture decisions, integrated prerequisites, instructions and any recovery handoff.
- Parallelize independent commands within resource limits. Serialize integrations until a validated merge queue and measured benefit justify a change.
- Only the primary agent may delegate. Use bounded assignments for independent research, complex alternatives, review or diagnosis. Keep routine work with the implementer and avoid recursive delegation.
- Before review, check every acceptance criterion, inspect the entire diff, challenge assumptions with negative cases, verify regression tests can fail and check for weakened controls or unnecessary changes.
- Preserve independent standards and specification reviews for every ticket. One independent reviewer can cover both for simple documentation and ordinary changes. Use two independent reviewers for architecture, security, privacy, critical CI/CD and permissions. Honor all additional repository review requirements.
- Diagnose the first failure locally, revisit the hypothesis on the second equivalent failure and obtain fresh independent diagnosis on the third. Escalate critical security failures immediately. Preserve work and write a structured handoff before renewing context when repeated investigations, churn, regressions, contradictions or context pressure impede progress.
- Resolve conflicts automatically only when both intentions can be preserved and verified. Renew affected checks and reviews. Escalate ambiguous architecture, permissions and potential loss of work.

## Evaluate the policy

Record delegation reasons, assignments, time, available token and cost data, findings, duplicate effort and resulting fixes. Use loop:doctor to track acceptance, regressions, cost and time per verified integration, avoidable intervention, duplication, security violations and false greens. Keep missing data explicit.

Actively compare serial work with independent two-ticket trials, alternative planning strategies, selective exploration and review configurations that respect the minimums above. Adopt changes only with evidence of equivalent quality and acceptable cost. Research on [repository construction](https://arxiv.org/abs/2611.33893) and [selective delegation](https://arxiv.org/abs/2612.02273) motivates the experiments. Their results are not measurements of Melian.
