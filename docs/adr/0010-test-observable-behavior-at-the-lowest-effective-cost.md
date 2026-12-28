# Test observable behavior at the lowest effective cost

Repeated process launches and mission setup make feedback slow and can obscure failures. Choose the simplest existing interface that detects the regression, and exercise the full workflow when correctness depends on isolation, timing, permissions, recovery or external effects. Before removing a test, identify equivalent protection or an explicitly retired capability.

## Consequences

- Keep fast local feedback separate from proof of eligibility to publish. The supervised loop must enforce required checks even without Git hooks. Combine executions only when the exact candidate, scope, isolation and independent evidence requirements are all satisfied.
- Use affected validation for iteration and stacked pull requests. Uncertain scope requires full checks. Keep full validation for integration into develop or main and for merge groups. A descriptive edit may avoid new work only when it cannot affect authorization or invalidate evidence.
- Preserve mandatory safety cases, coverage thresholds, offline verification and independent checks of release and recovery. Keep the weekly comparison independent and never reuse test results across revisions.
- Demonstrate critical replacements with targeted failing controls. Investigate intermittent failures without automatic retries or unjustified deadline extensions. Judge improvements by comparable measurements and preserved behavior, without test count quotas.
- Require a present need, a simpler alternative considered and a measurable benefit before adding infrastructure. Keep the existing implementation and review process.

[Initiative #83](https://github.com/Antazx/melian/issues/83) tracks adoption. The [deferred review policy](0002-review-deferred-ci-capabilities.md) and [independent authorization policy](0008-protect-loop-authority.md) remain in force.
