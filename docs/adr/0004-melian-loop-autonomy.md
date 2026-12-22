# Separate implementation authority from release approval

Melian needs to build its own CI before it can rely on CI to integrate changes autonomously. For authorized work in Antazx/melian, melian-loop may publish task branches and open pull requests during bootstrap, but each merge requires explicit human approval until the controls have been demonstrated. After activation, the maintainer's standing merge exception applies only to pull requests within the authorized mission targeting develop, subject to all required protections, independent review and successful CI for the exact revision.

## Consequences

- The loop may claim scoped issues, report progress and blockers, and correct failures. Verify integration into develop and acceptance criteria before posting the reason and closing an issue. An implementation commit alone cannot release dependent work.
- The loop may prepare a release pull request, artifacts and release notes. Merging into main and publishing a release each require explicit human approval.
- Automated test deployments require a configured test environment, appropriate permissions, verified artifacts and a recovery path. Production deployment requires separate human approval.
- A ticket, comment, job log or proposed change cannot grant permissions or waive a check. Never bypass branch protections, force Git operations or overwrite pending work.
- This record documents the authorization boundary. It neither activates autonomous merging nor changes repository settings or sandbox permissions.

## Activation

Require a protected, operational ci-gate, validation of the proposed integration candidate, independent review, exact revision checks and protection against changes to the controls under evaluation. Demonstrate rejection of false greens and unsafe merges in negative tests. Record three consecutive successful supervised pull request integrations with complete evidence, then obtain explicit maintainer confirmation before enabling autonomous merges.

Even after activation, require human approval for changes to agent permissions, integration policy, loop authorization, secret handling or publishing controls, and for weakening security requirements or removing mandatory checks. Ordinary work, including additional checks that preserve existing guarantees, remains eligible for autonomous integration.
