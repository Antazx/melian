# Release dependent work only after verified integration

Starting work on a dependent ticket while its prerequisite is in review can spread a regression across several branches. Require verified integration into develop and confirmed issue closure before releasing dependents. Defer speculative execution on stacked pull requests for future evaluation.

## Evidence and transitions

| State | Required evidence |
| --- | --- |
| PENDING | Ticket belongs to the authorized scope |
| READY | Every prerequisite has verified completion |
| CLAIMED | Exclusive assignment |
| IMPLEMENTING | Correct branch, base and isolated worktree |
| VALIDATING | Candidate changes and relevant tests available |
| REVIEWING | Required local checks passed |
| PR_OPEN | Independent standards and specification reviews passed, and the pull request exists |
| CI_RUNNING | Remote run identified for the candidate |
| MERGE_READY | Applicable checks, approvals, permissions and exact candidate verified |
| MERGED | GitHub confirms integration into develop |
| VERIFYING | Integrated revision identified for post-merge checks |
| DONE | Acceptance criteria, tests, documentation and post-merge checks verified, evidence recorded, closure reason posted and issue closure confirmed |

During bootstrap, record unavailable checks explicitly. Never invent a run or a passing result. Require human merge approval and all applicable controls. A changed candidate invalidates affected evidence. Recheck the new revision and resolve blocking findings before proceeding. Internal reviews cannot replace approvals required by the repository.

Active work can enter PAUSED or BLOCKED with a recorded reason. If a regression is traced to an integration, preserve evidence, reopen the issue, suspend affected dependent work and prepare a corrective branch and pull request. Never rewrite history or blindly revert changes.

## Parent issue

After all children reach DONE, independently review the integrated result against the parent specification. Verify interoperability and end-to-end behavior in a clean environment and assess outstanding limitations before closing the parent.
